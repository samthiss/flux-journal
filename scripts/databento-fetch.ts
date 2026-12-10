/**
 * Télécharger des barres depuis l'API historique de Databento.
 *
 *   SYMBOL=6E START=2023-11-01 npx tsx scripts/databento-fetch.ts
 *   SYMBOL=ES START=2023-11-01 SCHEMA=ohlcv-1m npx tsx scripts/databento-fetch.ts
 *   SYMBOL=6E START=2023-11-01 MAX_COUT=2 npx tsx scripts/databento-fetch.ts
 *
 * Remplace le téléchargement à la main dans le portail. Les fichiers vont dans
 * `~/Downloads`, à l'endroit et sous le nom que `src/lib/databento/load.ts`
 * sait lire, pour que les scripts d'essai y accèdent comme aux autres.
 *
 * LE COÛT EST DEMANDÉ AVANT, et le script refuse tout seul au-delà de
 * `MAX_COUT` (0 par défaut, c'est-à-dire « seulement ce qui est inclus dans
 * l'abonnement »). L'historique Databento est facturé au gigaoctet : une plage
 * trop large tapée de travers ne doit pas se payer en silence. Mesuré le
 * 10.12.2026, trois ans de `ohlcv-1m` sur 6E font 60 Mo facturables et
 * coûtent 0 $ — inclus dans le plan CME Standard.
 *
 * LE CACHE EST EFFACÉ à la fin, et c'est indispensable : `bars()` garde une
 * copie binaire par SYMBOLE dans le dossier temporaire. Sans cet effacement,
 * télécharger trois ans et relancer un essai rendrait l'ancien fichier d'un an
 * sans que rien ne le signale — le pire des défauts, celui qui donne des
 * chiffres plausibles sur les mauvaises données.
 *
 * `.v.0` : le contrat de tête AU VOLUME, comme le flux en direct. Voir
 * `src/lib/databento/live.ts` pour pourquoi surtout pas `.c.0`.
 */
import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { cheminCache, DOWNLOADS } from "@/lib/databento/load";

if (existsSync(".env")) process.loadEnvFile(".env");

const SYMBOL = (process.env.SYMBOL ?? "").toUpperCase();
const SCHEMA = process.env.SCHEMA ?? "ohlcv-1m";
const START = process.env.START ?? "";
const END = process.env.END ?? new Date().toISOString().slice(0, 10);
const DATASET = process.env.DATASET ?? "GLBX.MDP3";
/** Le coût accepté sans rien demander, en dollars. 0 = seulement l'inclus. */
const MAX_COUT = Number(process.env.MAX_COUT ?? 0);

const cle = process.env.DATABENTO_API_KEY;

if (!SYMBOL || !START) {
  console.error(`Il faut au moins SYMBOL et START.

  SYMBOL=6E START=2023-11-01 npx tsx scripts/databento-fetch.ts

Options : END (aujourd'hui par défaut), SCHEMA (ohlcv-1m), DATASET (GLBX.MDP3),
MAX_COUT (0 $ — le script refuse au-delà de ce qui est inclus dans l'abonnement).`);
  process.exit(1);
}
if (!cle) {
  console.error("Il manque DATABENTO_API_KEY. Pose-la dans .env, qui est ignoré par git.");
  process.exit(1);
}

const auth = "Basic " + Buffer.from(`${cle}:`).toString("base64");
const commun = {
  dataset: DATASET,
  symbols: `${SYMBOL}.v.0`,
  stype_in: "continuous",
  schema: SCHEMA,
  start: START,
  end: END,
};

/** Un nombre d'octets en quelque chose de lisible. */
const taille = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(2)} Go` : n > 1e6 ? `${(n / 1e6).toFixed(1)} Mo` : `${(n / 1e3).toFixed(0)} ko`);

const demander = async (quoi: string, extra: Record<string, string> = {}) => {
  const r = await fetch(`https://hist.databento.com/v0/${quoi}?${new URLSearchParams({ ...commun, ...extra })}`, {
    // Un nom de client générique : rien du journal ni de son propriétaire ne
    // part vers une adresse extérieure.
    headers: { Authorization: auth, "User-Agent": "flux-journal" },
  });
  if (!r.ok) throw new Error(`${quoi} → HTTP ${r.status} · ${(await r.text()).slice(0, 300)}`);
  return r;
};

(async () => {
  console.log(`${SYMBOL}.v.0 · ${SCHEMA} · du ${START} au ${END} · ${DATASET}\n`);

  const octets = Number(await (await demander("metadata.get_billable_size", { mode: "historical" })).text());
  const cout = Number(await (await demander("metadata.get_cost", { mode: "historical" })).text());
  console.log(`facturable : ${taille(octets)} · coût : ${cout.toFixed(4)} $`);

  if (cout > MAX_COUT) {
    console.error(
      `\n✗ Rien n'a été téléchargé : ${cout.toFixed(2)} $ dépasse la limite de ${MAX_COUT.toFixed(2)} $.\n` +
        `  Relance avec MAX_COUT=${Math.ceil(cout * 100) / 100} si ce prix te va.`
    );
    process.exit(1);
  }

  /*
    Un dossier par téléchargement, nommé par ce qu'il contient et non par un
    identifiant opaque comme ceux du portail : dans un an, « 6E-ohlcv-1m-2023-11-01 »
    se relit, « GLBX-20261113-ULHBVEC84B » non.
  */
  const dossier = `${SYMBOL}-${SCHEMA}-${START}`;
  const dest = path.join(DOWNLOADS, dossier);
  mkdirSync(dest, { recursive: true });
  // Le nom DOIT finir par `.ohlcv-1m.csv` ou `.trades.csv` : c'est à ça que
  // `load.ts` reconnaît un fichier lisible dans un dossier.
  const fichier = path.join(dest, `${SYMBOL.toLowerCase()}.${SCHEMA}.csv`);

  console.log(`\ntéléchargement vers ${fichier} …`);
  /*
    `map_symbols` est OBLIGATOIRE ici : sans lui le CSV ne porte qu'un
    `instrument_id` numérique, et le parseur du journal a besoin d'une colonne
    `symbol` pour savoir à quelle racine une barre appartient. `pretty_px` et
    `pretty_ts` donnent des prix décimaux et des horodatages ISO, c'est-à-dire
    le format exact des fichiers déjà en place.
  */
  const r = await demander("timeseries.get_range", {
    encoding: "csv",
    pretty_px: "true",
    pretty_ts: "true",
    map_symbols: "true",
  });
  if (!r.body) throw new Error("réponse sans corps");
  await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(fichier));
  console.log(`écrit : ${taille(statSync(fichier).size)}`);

  /*
    Le cache d'un téléchargement qu'on remplace. Il n'y a plus rien à craindre
    d'un cache resté d'une AUTRE source — `bars()` indexe désormais par
    symbole ET source (voir load.ts, et la mésaventure du 10.12.2026 qui l'a
    imposé) — mais retélécharger la même plage doit bien relire le fichier neuf.
  */
  const vieux = cheminCache(SYMBOL, dossier);
  if (existsSync(vieux)) {
    rmSync(vieux);
    console.log(`cache de cette source effacé : ${vieux}`);
  }

  console.log(`\nÀ FAIRE pour s'en servir : pointer la paire sur ce dossier.
  scripts/databento-analyse.ts  →  source: "${dossier}"
  scripts/pairs-table.ts        →  source: "${dossier}"

Les deux, ou les mesures ne porteront pas sur les mêmes barres.`);
})().catch((e) => {
  console.error(`\n✗ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
