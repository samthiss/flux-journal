/**
 * La méthode des zones (doc, §3, « La méthode de l'outil »), d'un bout à
 * l'autre, pour UN marché :
 *
 *   SYMBOL=MNQ LOTS=5 npx tsx scripts/methode-marche.ts
 *
 * 1. Les 12 derniers mois (DEPUIS, un an avant le dernier jour du fichier).
 * 2. Un premier balayage en dollars, sans la règle des 70 %, pour avoir des
 *    zones candidates ; le réglage de départ est taillé sur le range médian
 *    d'une journée (SL 30 %, TP1 20 %, TP2 80 %).
 * 3. Le réglage du marché (essai-reglages VALIDES=1) sur ces candidates : SL,
 *    TP1, runner, en part du range d'une journée, jugé sur les zones qu'il rend
 *    valides. Les lots s'adaptent : au plus LOTS (le tableau des marchés), et
 *    jamais plus de 500 $ de risque ; à un lot, une seule sortie.
 * 4. Le balayage à 70 % avec ce réglage.
 * 5. Le test de ligne de chaque zone : prix à tracer, validité (5 trades, 70 %,
 *    un gain, la bande à 10 % d'une journée).
 * 6. Le tri (CHOISIR=1) : les zones proches comptent pour une, 7 au plus, et le
 *    résultat du marché.
 *
 * La lecture de la chart (étape 4 de la doc) reste au trader : ce programme
 * donne les zones à regarder, pas les niveaux à poser.
 *
 * CHOIX_SEUL=1 ne refait que le tri (étape 6) sur le résultat déjà écrit dans OUT.
 *
 * Options : LOTS (2), EXCLURE (heures exclues, Chicago ; grains : la séance de
 * jour), SRC (le dossier des barres), OUT (un dossier où écrire le résultat).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";

const SYMBOL = (process.env.SYMBOL ?? "").toUpperCase();
const LOTS = Number(process.env.LOTS ?? 2);
const GRAINS = new Set(["ZS", "ZC", "ZM", "ZL"]);
const EXCLURE = process.env.EXCLURE ?? (GRAINS.has(SYMBOL) ? "2,3,4,5,6,7" : SYMBOL === "ZW" ? "8" : "");
const OUT = process.env.OUT ?? "";

function source(): string {
  if (process.env.SRC) return process.env.SRC;
  for (const debut of ["2025-11-01", "2022-01-01", "2023-11-01"]) {
    const d = `${SYMBOL}-ohlcv-1m-${debut}`;
    if (existsSync(join(homedir(), "Downloads", d))) return d;
  }
  throw new Error(`pas de barres pour ${SYMBOL} : SYMBOL=${SYMBOL} START=2025-11-01 npx tsx scripts/databento-fetch.ts`);
}

/** Lance un outil et rend sa ligne `JSON …`. */
function outil(script: string, env: Record<string, string | number>): unknown {
  const r = spawnSync("npx", ["tsx", `scripts/${script}`], {
    env: { ...process.env, ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)])) },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const ligne = (r.stdout ?? "").split("\n").find((l) => l.startsWith("JSON "));
  if (!ligne) throw new Error(`${script} : pas de résultat\n${(r.stderr ?? "").slice(-800)}${(r.stdout ?? "").slice(-800)}`);
  return JSON.parse(ligne.slice(5));
}

type Zone = { de: number; a: number; milieu: number; largeur: number; mois: number; trades: number };
type Reglage = { k: string; a: number; b: number; all: number; n: number; win: number; dd: number; zones: number[]; sl: number; tp1: number; tp2: number; trail: number; lots: number };
type Ligne = { niveau: number; valide: boolean; prix: number; n: number; part: number; mois: number; dd: number; bande: string; lots: number; raisons: string[] };

(async () => {
  if (!SYMBOL) throw new Error("SYMBOL=MNQ LOTS=5 npx tsx scripts/methode-marche.ts");
  const spec = CONTRACTS[SYMBOL];
  if (!spec) throw new Error(`contrat inconnu : ${SYMBOL}`);
  const SRC = source();
  const d = bars(SYMBOL, SRC);
  const fin = d.t[d.n - 1];
  const DEPUIS = process.env.DEPUIS ?? new Date(fin - 365 * 864e5).toISOString().slice(0, 10);
  const t0 = Date.parse(`${DEPUIS}T00:00:00Z`);
  // JUSQUA : la méthode jouée sur une partie de l'année seulement (passé aux outils par l'environnement).
  const t1 = process.env.JUSQUA ? Date.parse(`${process.env.JUSQUA}T23:59:00Z`) : Infinity;

  // Le range médian d'une journée, et la plage des prix, sur les 12 mois.
  const jours = new Map<string, [number, number]>();
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < d.n; i++) {
    if (d.t[i] < t0 || d.t[i] > t1) continue;
    if (d.l[i] < lo) lo = d.l[i];
    if (d.h[i] > hi) hi = d.h[i];
    const j = new Date(d.t[i]).toISOString().slice(0, 10);
    const r = jours.get(j);
    if (!r) jours.set(j, [d.h[i], d.l[i]]);
    else { if (d.h[i] > r[0]) r[0] = d.h[i]; if (d.l[i] < r[1]) r[1] = d.l[i]; }
  }
  const ranges = [...jours.values()].map(([h, l]) => (h - l) / spec.tickSize).sort((a, b) => a - b);
  const jour = ranges[Math.floor(ranges.length / 2)];
  const part = (p: number) => Math.max(1, Math.round(p * jour));
  const slMax = Math.floor(500 / spec.tickValue);
  const PAS = Math.max(1, Math.round(jour / 25));
  const base: Record<string, string | number> = { SYMBOL, SRC, DEPUIS, LOTS, EXCLURE };
  const log = (s: string) => console.log(s);
  log(`\n=== ${SYMBOL} · ${DEPUIS} → ${new Date(fin).toISOString().slice(0, 10)} · ${LOTS} lots au plus · range médian ${jour.toFixed(0)} ticks · plage ${lo} → ${hi} ===`);

  const resultat: Record<string, unknown> = { symbol: SYMBOL, depuis: DEPUIS, lotsMax: LOTS, jour, plage: [lo, hi] };
  const ecrire = () => { if (OUT) { mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, `${SYMBOL}.json`), JSON.stringify(resultat, null, 2)); } };

  // 6. Le tri et le résultat.
  const trier = (reg: Reglage, lignes: Ligne[]) => {
    /*
      Le prix à tracer (le centre des 5 meilleurs ticks, en dollars) n'est pas
      toujours valide lui-même : sur ZW, 606.25 passe à 75 % de gagnants, son
      « prix à tracer » 606.75 tombe à 61 %. Le tri reçoit donc les deux et
      revérifie chacun : il garde le meilleur prix qui passe la règle, les deux
      étant trop proches pour rester ensemble.
    */
    const valides = [...new Set(lignes.filter((l) => l.valide).flatMap((l) => [l.prix, l.niveau]))];
    if (!valides.length) { resultat.verdict = "aucune zone valide"; log(String(resultat.verdict)); ecrire(); return; }
    const choix = (outil("essai-reglages.ts", {
      ...base, CHOISIR: 1, LEVELS: valides.join(","), SLS: reg.sl, TP1S: reg.tp1, TP2S: reg.tp2 || 0, TOP: 0,
    }) as Reglage[]).find((r) => r.trail === reg.trail && r.zones.length);
    resultat.choix = choix;
    resultat.verdict = choix
      ? `${choix.zones.length} zones : ${choix.zones.join(" · ")} · ${choix.all.toFixed(0)} $/mois · ${choix.n} trades · ${(100 * choix.win).toFixed(0)} % · DD ${choix.dd.toFixed(0)} · 1re ${choix.a.toFixed(0)} / 2e ${choix.b.toFixed(0)}`
      : "le tri ne garde aucune zone";
    log(`→ ${reg.k}\n→ ${resultat.verdict}`);
    ecrire();
  };

  if (slMax < part(0.15)) {
    resultat.verdict = `trop gros pour le compte : un seul lot à ${spec.tickValue} $ le tick ne laisse que ${slMax} ticks de stop pour 500 $, moins de 15 % d'une journée (${part(0.15)} ticks)`;
    log(String(resultat.verdict)); ecrire(); return;
  }

  // CHOIX_SEUL=1 : ne refaire que le tri, sur un résultat déjà écrit dans OUT.
  if (process.env.CHOIX_SEUL === "1") {
    const vieux = JSON.parse(readFileSync(join(OUT, `${SYMBOL}.json`), "utf8"));
    if (!vieux.lignes || !vieux.reglage) { log("rien à trier"); return; }
    Object.assign(resultat, vieux);
    const reg: Reglage = vieux.reglage;
    trier(reg, vieux.lignes as Ligne[]);
    return;
  }

  // 2. Les candidates.
  const sl0 = Math.min(part(0.3), slMax);
  const pick0 = `${sl0},${part(0.2)},${part(0.8)}`;
  const cand = (outil("balayer-dollars.ts", { ...base, PICK: pick0, MIN_GAGNANTS: 0, PAS, DE: lo, A: hi }) as Zone[]).slice(0, 25);
  log(`candidates (réglage de départ ${pick0}) : ${cand.length}`);
  resultat.candidates = cand;
  if (!cand.length) { resultat.verdict = "aucune zone candidate"; log(String(resultat.verdict)); ecrire(); return; }

  // 3. Le réglage.
  const sls = [0.15, 0.2, 0.3, 0.4].map(part).filter((x) => x <= slMax);
  const regs = outil("essai-reglages.ts", {
    ...base, VALIDES: 1, LEVELS: cand.map((z) => z.milieu).join(","),
    SLS: [...new Set(sls)].join(","), TP1S: [...new Set([0.08, 0.12, 0.16, 0.22, 0.3].map(part))].join(","), TP2S: part(0.8), TOP: 0,
  }) as Reglage[];
  /*
    CRITERE=r (11.12.2026, décidé avec le trader) : le réglage se juge en R,
    le gain par mois divisé par la perte d'un stop, pour qu'un petit SL ne
    gagne plus en prenant plus de lots. Les lots suivent un risque fixe par
    trade (RISQUE, 250 $). Filtres : 70 % de gagnants, gagnant sur les deux
    moitiés, la seconde au moins la moitié de la première, assez de trades
    (MIN_TRADES_MARCHE, 15 sur un an). Le plus de R par mois, puis le plus
    petit drawdown en R. Sans CRITERE : l'ancien choix, le plus de dollars.
  */
  const enR = process.env.CRITERE === "r";
  const risque = (r: Reglage) => r.lots * r.sl * spec.tickValue;
  const minN = Number(process.env.MIN_TRADES_MARCHE ?? 15);
  const reg = enR
    ? regs
        .filter((r) => r.zones.length && r.lots >= 1 && r.win >= 0.7 && r.a > 0 && r.b > 0 && r.b >= 0.5 * r.a && r.n >= minN)
        .sort((x, y) => y.all / risque(y) - x.all / risque(x) || x.dd / risque(x) - y.dd / risque(y))[0]
    : regs.find((r) => r.zones.length);
  if (reg && enR) { base.LOTS = reg.lots; log(`critère R : ${(reg.all / risque(reg)).toFixed(2)} R/mois, ${reg.lots} lots, risque ${risque(reg).toFixed(0)} $`); }
  if (!reg) { resultat.verdict = "aucun réglage ne rend une zone valide"; log(String(resultat.verdict)); ecrire(); return; }
  const pick = `${reg.sl},${reg.tp1},${reg.tp2},${reg.trail}`;
  log(`réglage : ${reg.k} · ${reg.zones.length} candidates valides · ${reg.all.toFixed(0)} $/mois`);
  resultat.reglage = reg;
  resultat.reglages = regs;

  // 4. Le balayage à 70 %.
  const zones = (outil("balayer-dollars.ts", { ...base, PICK: pick, PAS, DE: lo, A: hi }) as Zone[]).slice(0, 15);
  log(`zones à 70 % : ${zones.length}`);
  resultat.zones = zones;

  // 5. Le test de ligne.
  const lignes: Ligne[] = [];
  for (const z of zones) {
    const l = outil("essai-ligne.ts", { ...base, PICK: pick, NIVEAU: z.milieu }) as Ligne;
    lignes.push(l);
    log(`  ${z.milieu} → ${l.valide ? `VALIDE, à tracer ${l.prix} · ${l.n} trades · ${l.part.toFixed(0)} % · ${l.mois.toFixed(0)} $/mois · bande ${l.bande}` : `non (${l.raisons.join(" ; ")})`}`);
  }
  resultat.lignes = lignes;
  trier(reg, lignes);
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
