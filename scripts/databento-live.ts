/**
 * La sonde du flux Databento en direct : est-ce qu'il parle, et comment ?
 *
 *   npx tsx scripts/databento-live.ts
 *   SYMBOLS=6E.c.0 STYPE=continuous npx tsx scripts/databento-live.ts
 *   ENCODING=dbn npx tsx scripts/databento-live.ts
 *
 * La clé se pose dans `.env`, sur une ligne `DATABENTO_API_KEY=db-…`, et nulle
 * part ailleurs : `.env` est ignoré par git, et c'est aussi là que Next ira la
 * chercher quand le flux sera branché.
 *
 * POURQUOI UNE SONDE ET PAS DIRECTEMENT LE BRANCHEMENT. Deux choses du
 * protocole ne se lisent pas dans la documentation et décident de tout le reste :
 *
 *   1. L'ENCODAGE. Le gateway accepte `encoding`, et `pretty_px`/`pretty_ts`
 *      y sont notés « JSON only », donc le JSON existe en live. Si c'est vrai,
 *      le journal lit des lignes de JSON et n'a aucun décodeur binaire à
 *      écrire ; sinon il faut décoder le DBN, ce qui est un autre chantier.
 *      La sonde demande JSON et DIT ce qui revient.
 *   2. LA SYMBOLOGIE. Le journal pense en « 6E », pas en « 6EH7 ». Databento a
 *      des symboles continus (`6E.c.0` avec `stype_in=continuous`) qui
 *      désignent le contrat de tête sans qu'on ait à suivre les rolls. Si le
 *      live les accepte, il n'y a pas de table de contrats à tenir.
 *
 * Écrire le branchement en supposant les deux, ce serait mettre du code
 * invérifiable sur le chemin qui pose des ordres réels. La sonde répond
 * d'abord, le branchement suit.
 *
 * Ce qu'elle fait : ouvre le socket, répond au défi CRAM, s'abonne, démarre la
 * session, et imprime les cinq premiers messages de chaque genre avant de
 * raccrocher. Elle n'écrit RIEN en base.
 *
 * CE QUE LA SONDE A DÉJÀ ÉTABLI, le 10.12.2026 : l'hôte, le port, le format des
 * messages de contrôle et le calcul CRAM sont bons — le gateway répond
 * `lsg_version=0.9.4` puis lit l'empreinte sans broncher. Il refuse ensuite sur
 * `success=0|error=A live data license is required to access GLBX.MDP3`, et
 * c'est une LICENCE, pas la clé ni la facturation : la licence de données live
 * se demande au CME, séparément du plan Databento, par « Activate live data »
 * dans le portail. Cette erreur-là arrive à la poignée de main, avant tout
 * abonnement — donc la voir ne dit rien sur l'encodage ni sur la symbologie,
 * qui restent les deux inconnues.
 *
 * Protocole : https://databento.com/docs/api-live/message-flows/authentication
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";

/*
  `.env` est lu ici, parce que `tsx` ne le lit pas tout seul — contrairement à
  Next, qui le charge pour l'application. Sans ça, la clé posée dans `.env`
  marcherait dans le journal et pas dans cette sonde, ce qui est exactement le
  genre d'écart qui fait perdre une demi-heure. `.env` est ignoré par git.
*/
if (existsSync(".env")) process.loadEnvFile(".env");

/** Le jeu de données des 7 paires du carnet, et celui de leurs contrats. */
const DATASET = process.env.DATASET ?? "GLBX.MDP3";

/**
 * L'hôte se déduit du jeu de données : en minuscules, les points en tirets.
 * GLBX.MDP3 → glbx-mdp3.lsg.databento.com, port 13000 pour tous.
 */
const HOST = `${DATASET.toLowerCase().replace(/\./g, "-")}.lsg.databento.com`;
const PORT = 13000;

/**
 * `mbp-1` par défaut : le haut du carnet, donc un prix à chaque changement de
 * meilleure offre. `trades` dirait le dernier prix traité, ce qui est plus
 * parlant mais muet quand personne ne trade — et le journal veut savoir où est
 * le marché, pas quand quelqu'un a cliqué.
 */
const SCHEMA = process.env.SCHEMA ?? "mbp-1";

/** Les symboles continus : le contrat de tête, sans table de rolls à tenir. */
const SYMBOLS = process.env.SYMBOLS ?? "6E.c.0,6B.c.0,ZN.c.0,ZS.c.0,ZW.c.0,6N.c.0,6C.c.0";
const STYPE = process.env.STYPE ?? "continuous";
const ENCODING = process.env.ENCODING ?? "json";

/** Combien de messages de données on regarde avant de raccrocher. */
const COMBIEN = Number(process.env.COMBIEN ?? 20);

const cle = process.env.DATABENTO_API_KEY;
if (!cle) {
  console.error(`Il manque DATABENTO_API_KEY.

Pose-la toi-même dans .env, qui est ignoré par git :

  DATABENTO_API_KEY=db-...

puis relance. Ne la colle pas dans une conversation ni dans un commit.`);
  process.exit(1);
}
if (!cle.startsWith("db-")) console.warn("⚠ la clé ne commence pas par « db- » : vérifie que c'est bien une clé Databento.\n");

/**
 * La réponse au défi : sha256("$cram|$clé"), puis « -bucket », où le bucket
 * est les cinq derniers caractères de la clé. La clé elle-même ne part jamais
 * sur le réseau, et c'est tout l'intérêt du mécanisme.
 */
const reponseCram = (cram: string) => `${createHash("sha256").update(`${cram}|${cle}`).digest("hex")}-${cle!.slice(-5)}`;

/** Les champs `a=b|c=d` d'un message de contrôle, en objet. */
const champs = (ligne: string) =>
  Object.fromEntries(
    ligne
      .split("|")
      .map((p) => p.split("="))
      .filter((p) => p.length === 2)
      .map(([k, v]) => [k.trim(), v.trim()])
  ) as Record<string, string>;

console.log(`→ ${HOST}:${PORT}  dataset ${DATASET}  schema ${SCHEMA}  encodage ${ENCODING}`);
console.log(`→ symboles ${SYMBOLS}  (stype_in=${STYPE})\n`);

const sock = createConnection({ host: HOST, port: PORT, timeout: 20000 });

/** Là où on en est de la poignée de main. */
let etape: "greeting" | "cram" | "auth" | "donnees" = "greeting";
let vus = 0;
/** Le tampon des lignes de contrôle, qui arrivent en ASCII terminées par \n. */
let reste = "";
/** Vrai dès qu'un octet non imprimable arrive : c'est du binaire, donc du DBN. */
let binaire = false;

const fini = (pourquoi: string, code = 0) => {
  console.log(`\n${pourquoi}`);
  sock.end();
  process.exit(code);
};

sock.on("connect", () => console.log("socket ouvert, j'attends le greeting…\n"));
sock.on("timeout", () => fini("✗ rien reçu en 20 s : le gateway ne répond pas.", 1));
sock.on("error", (e) => fini(`✗ socket : ${e.message}`, 1));
sock.on("close", () => {
  if (etape !== "donnees") fini(`✗ le gateway a raccroché à l'étape « ${etape} ».`, 1);
});

sock.on("data", (buf: Buffer) => {
  /*
    Tant qu'on est dans la poignée de main, tout est de l'ASCII terminé par un
    saut de ligne. Une fois la session démarrée, ce qui arrive dépend de
    l'encodage demandé — et c'est exactement la question à laquelle cette sonde
    répond, donc on regarde les octets avant de supposer.
  */
  if (etape === "donnees") {
    if (!binaire && buf.some((b) => b !== 10 && b !== 13 && (b < 32 || b > 126))) {
      binaire = true;
      console.log("⚠ des octets non imprimables arrivent : le gateway envoie du DBN, pas du JSON.");
      console.log(`  Premiers octets : ${buf.subarray(0, 16).toString("hex")}`);
      console.log("  → il faudra un décodeur DBN ; relance avec ENCODING=dbn pour en voir la métadonnée.\n");
    }
    if (!binaire) {
      reste += buf.toString("utf8");
      let i: number;
      while ((i = reste.indexOf("\n")) >= 0) {
        const ligne = reste.slice(0, i);
        reste = reste.slice(i + 1);
        if (!ligne.trim()) continue;
        vus++;
        if (vus <= COMBIEN) console.log(`[${String(vus).padStart(2)}] ${ligne.slice(0, 300)}`);
      }
    } else {
      vus++;
    }
    if (vus >= COMBIEN)
      fini(
        binaire
          ? `✓ ${vus} messages binaires reçus. Encodage = DBN ; le JSON n'est pas servi en live.`
          : `✓ ${vus} messages JSON reçus. Encodage JSON confirmé : aucun décodeur binaire à écrire.`
      );
    return;
  }

  reste += buf.toString("utf8");
  let i: number;
  while ((i = reste.indexOf("\n")) >= 0) {
    const ligne = reste.slice(0, i);
    reste = reste.slice(i + 1);
    if (!ligne.trim()) continue;
    const f = champs(ligne);

    if (etape === "greeting") {
      console.log(`greeting : ${ligne}`);
      etape = "cram";
      continue;
    }

    if (etape === "cram") {
      if (!f.cram) {
        console.log(`(message inattendu avant le défi : ${ligne})`);
        continue;
      }
      console.log(`défi reçu, je réponds (la clé ne part pas, seulement son empreinte).`);
      // L'encodage et le format des prix se demandent ICI, dans l'authentification.
      const auth =
        `auth=${reponseCram(f.cram)}|dataset=${DATASET}|encoding=${ENCODING}` +
        (ENCODING === "json" ? "|pretty_px=1|pretty_ts=1" : "") +
        "|ts_out=0\n";
      sock.write(auth);
      etape = "auth";
      continue;
    }

    if (etape === "auth") {
      console.log(`réponse d'authentification : ${ligne}`);
      if (f.success !== "1") fini(`✗ authentification refusée (${f.error ?? ligne}).`, 1);
      console.log(`\nje m'abonne : ${SCHEMA} · ${SYMBOLS} · stype_in=${STYPE}`);
      sock.write(`schema=${SCHEMA}|stype_in=${STYPE}|symbols=${SYMBOLS}|is_last=1\n`);
      sock.write("start_session=0\n");
      console.log("session démarrée, j'écoute…\n");
      etape = "donnees";
      continue;
    }
  }
});

setTimeout(() => {
  if (vus === 0) fini(`✗ la session a démarré mais rien n'arrive en 60 s. Marché fermé, ou symbologie refusée — essaie STYPE=raw_symbol avec le code exact du contrat.`, 1);
}, 60000);
