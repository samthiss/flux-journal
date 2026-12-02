/**
 * Le caractère d'un marché, et la stratégie que ce caractère appelle.
 *
 *   npx tsx scripts/caractere-marche.ts            # les 7 paires
 *   npx tsx scripts/caractere-marche.ts ZS ZC
 *
 * Six mesures, aucune stratégie jouée, aucun réglage à choisir — donc rien à
 * sur-ajuster, et chacune se lit en une passe sur les bougies. C'est le crible
 * à passer AVANT de backtester un marché : chaque famille de stratégies a
 * besoin d'une propriété précise, et si le marché ne l'a pas, inutile de lui
 * faire traverser 476 cases pour s'en apercevoir.
 *
 * Toutes les mesures sont normalisées par la volatilité du marché lui-même —
 * un écart-type de son propre mouvement — et jamais en multiples du stop du
 * plan : avec des stops de 12 à 25 ticks selon la paire, les taux n'étaient
 * pas comparables d'un marché à l'autre.
 *
 *  1. SUITE — la continuation après un gros mouvement de nuit : sur les
 *     séances où le prix a bougé d'au moins 1 σ pendant les 10 h précédant 2h
 *     Chicago, la séance de jour (8h → 12h) part-elle dans le même sens ?
 *     → ce qu'il faut pour MOMENTUM, et pour toute règle de suite.
 *
 *  2. VARIANCE — variance du rendement de 10 h divisée par 10 × celle du
 *     rendement d'1 h. Au-dessus de 1 les mouvements s'additionnent (tendance),
 *     en dessous ils s'annulent (retour). Une marche au hasard donne 1.
 *     → le caractère général, et ce qu'il faut pour TENDANCE / CASSURE.
 *
 *  3. EXPANSION — le range de la séance divisé par celui de ses 30 premières
 *     minutes, en médiane. Grand = la séance sort de son ouverture et va
 *     chercher loin.
 *     → ce qu'il faut pour ORB.
 *
 *  4. GAPS — la part des séances qui ouvrent à plus de 0,5 σ de la clôture
 *     précédente, et parmi elles la part dont le gap est comblé dans la
 *     séance. Comblé souvent = le fade marche ; rarement = la suite marche.
 *     → ce qu'il faut pour GAP, et dans quel sens.
 *
 *  5. ROTATION — quand le prix est à 10h sur un bord du range de ses deux
 *     premières heures, combien de fois revient-il ensuite au milieu de ce
 *     range ? Le milieu est connu à 10h : rien n'est lu dans le futur.
 *     → ce qu'il faut pour FADE DE SÉANCE, et c'est la propriété que la
 *       stratégie des zones exploite.
 *
 *  6. REJET — quand le prix touche le plus haut (ou plus bas) de la veille,
 *     combien de fois la séance referme-t-elle de l'autre côté ? Souvent =
 *     le niveau rejette, donc on le fade ; rarement = il casse, donc on le
 *     suit.
 *     → ce qu'il faut pour PDH / PDL.
 */
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

function horloge(t: Float64Array) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  const heures = new Int8Array(t.length);
  const decalages = new Map<number, number>();
  for (let i = 0; i < t.length; i++) {
    const jour = Math.floor(t[i] / 86400000);
    let d = decalages.get(jour);
    if (d === undefined) {
      const p = Object.fromEntries(fmt.formatToParts(t[i]).map((x) => [x.type, x.value]));
      const mur = Number(p.hour) * 60 + Number(p.minute);
      const utc = Math.floor((t[i] % 86400000) / 60000);
      d = (((mur - utc) % 1440) + 1440) % 1440;
      decalages.set(jour, d);
    }
    heures[i] = Math.floor(((Math.floor(t[i] / 60000) + d) % 1440) / 60);
  }
  return heures;
}

const variance = (x: number[]) => {
  if (x.length < 2) return 0;
  const m = x.reduce((a, v) => a + v, 0) / x.length;
  return x.reduce((a, v) => a + (v - m) ** 2, 0) / (x.length - 1);
};
const mediane = (x: number[]) => {
  if (!x.length) return 0;
  const s = [...x].sort((a, b) => a - b);
  return s[s.length >> 1];
};
const pct = (a: number, b: number) => (b ? (100 * a) / b : 0);

type Mesures = {
  symbole: string;
  seances: number;
  suite: number;
  suiteTk: number;
  vr: number;
  expansion: number;
  gapPart: number;
  gapComble: number;
  rotation: number;
  rejet: number;
};

(async () => {
  const symboles = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PAIRS)).map((s) => s.toUpperCase());
  const out: Mesures[] = [];

  for (const symbole of symboles) {
    const pair = PAIRS[symbole];
    const spec = CONTRACTS[symbole];
    if (!pair || !spec) {
      console.log(`${symbole} : inconnu de PAIRS ou de CONTRACTS`);
      continue;
    }
    const b = bars(symbole, pair.source) as unknown as Barres;
    const heures = horloge(b.t);
    const tk = spec.tickSize;

    // Les séances du moteur : 17h Chicago à 17h.
    const seances: { de: number; a: number }[] = [];
    let jour = NaN;
    for (let i = 0; i < b.t.length; i++) {
      const j = Math.floor((b.t[i] + 2 * 3600000) / 86400000);
      if (j !== jour) {
        if (seances.length) seances[seances.length - 1].a = i;
        seances.push({ de: i, a: b.t.length });
        jour = j;
      }
    }
    const barreA = (s: { de: number; a: number }, h: number) => {
      for (let i = s.de; i < s.a; i++) if (heures[i] === h) return i;
      return -1;
    };
    /** Le plus haut, le plus bas, et quand l'extrême est tombé. */
    const bornes = (de: number, a: number) => {
      let hi = -Infinity, lo = Infinity, iHi = de, iLo = de;
      for (let i = de; i < a; i++) {
        if (b.h[i] > hi) { hi = b.h[i]; iHi = i; }
        if (b.l[i] < lo) { lo = b.l[i]; iLo = i; }
      }
      return { hi, lo, iHi, iLo };
    };

    // ---- 1. Suite ----
    const nuits: { nuit: number; jour: number }[] = [];
    for (const s of seances) {
      const i2 = barreA(s, 2), i8 = barreA(s, 8), i12 = barreA(s, 12);
      if (i2 < 0 || i8 < 0 || i12 < 0) continue;
      let de = i2;
      while (de > 0 && b.t[i2] - b.t[de] < 10 * 3600000) de--;
      nuits.push({ nuit: (b.c[i2] - b.c[de]) / tk, jour: (b.c[i12] - b.o[i8]) / tk });
    }
    const sigmaNuit = Math.sqrt(variance(nuits.map((x) => x.nuit)));
    const gros = nuits.filter((x) => Math.abs(x.nuit) >= sigmaNuit);
    const suites = gros.filter((x) => x.jour * Math.sign(x.nuit) > 0).length;
    const suiteTk = gros.length ? gros.reduce((a, x) => a + x.jour * Math.sign(x.nuit), 0) / gros.length : 0;

    // ---- 2. Ratio de variance ----
    const closes: number[] = [];
    let derniereH = -1;
    for (let i = 0; i < b.t.length; i++) {
      if (heures[i] !== derniereH) { closes.push(b.c[i]); derniereH = heures[i]; }
    }
    const r1: number[] = [], r10: number[] = [];
    for (let i = 1; i < closes.length; i++) r1.push(Math.log(closes[i] / closes[i - 1]));
    for (let i = 10; i < closes.length; i += 10) r10.push(Math.log(closes[i] / closes[i - 10]));
    const vr = variance(r10) / (10 * variance(r1));

    // ---- 3, 4, 5, 6 : une passe par séance ----
    const expansions: number[] = [];
    let gapsGros = 0, gapsComble = 0, gapsTotal = 0;
    let rotOcc = 0, rotRevient = 0;
    let rejOcc = 0, rejRejette = 0;
    const clotures: number[] = [];
    for (const s of seances) {
      const i8 = barreA(s, 8);
      const i16 = barreA(s, 16);
      if (i8 < 0) continue;
      const fin = i16 < 0 ? s.a : i16;
      if (fin - i8 < 60) continue;
      clotures.push(b.c[fin - 1]);
    }
    const sigmaGap = Math.sqrt(variance(clotures.map((c, i) => (i ? (c - clotures[i - 1]) / tk : 0)).slice(1)));

    for (let k = 1; k < seances.length; k++) {
      const s = seances[k];
      const veille = seances[k - 1];
      const i8 = barreA(s, 8);
      const i10 = barreA(s, 10);
      const i16 = barreA(s, 16);
      if (i8 < 0 || i10 < 0) continue;
      const fin = i16 < 0 ? s.a : i16;
      if (fin - i8 < 60) continue;

      // 3. Expansion : range de la séance de jour / range de ses 30 premières min.
      let j30 = i8;
      while (j30 < fin && b.t[j30] - b.t[i8] < 30 * 60000) j30++;
      const ouvre = bornes(i8, j30);
      const jourB = bornes(i8, fin);
      const rOuvre = (ouvre.hi - ouvre.lo) / tk;
      const rJour = (jourB.hi - jourB.lo) / tk;
      if (rOuvre > 0) expansions.push(rJour / rOuvre);

      // 4. Gaps : l'ouverture de 8h contre la clôture de la veille.
      const iv = barreA(veille, 16);
      const cloture = b.c[(iv < 0 ? veille.a : iv) - 1];
      const gap = (b.o[i8] - cloture) / tk;
      gapsTotal++;
      if (Math.abs(gap) >= 0.5 * sigmaGap && sigmaGap > 0) {
        gapsGros++;
        // Comblé = le prix revient toucher la clôture de la veille.
        let comble = false;
        for (let i = i8; i < fin; i++)
          if (b.l[i] <= cloture && b.h[i] >= cloture) { comble = true; break; }
        if (comble) gapsComble++;
      }

      /*
        5. Rotation : le prix revient-il au milieu de ce qu'il a fait ?
        Le milieu est celui des DEUX PREMIERES HEURES, donc connu a 10h, et la
        question ne porte que sur la suite. Mesure sur le range final de la
        seance, ce serait une tautologie : un prix passe forcement par le
        milieu de son propre range. On ne compte que les seances arrivees a
        10h sur un bord de leur range d'ouverture, la ou un fade se poserait.
      */
      const deuxH = bornes(i8, i10);
      const rDeuxH = deuxH.hi - deuxH.lo;
      if (rDeuxH > 0) {
        const milieu = (deuxH.hi + deuxH.lo) / 2;
        const place = (b.c[i10] - deuxH.lo) / rDeuxH;
        if (place > 2 / 3 || place < 1 / 3) {
          rotOcc++;
          let revient = false;
          for (let i = i10; i < fin; i++)
            if (b.l[i] <= milieu && b.h[i] >= milieu) { revient = true; break; }
          if (revient) rotRevient++;
        }
      }

      // 6. Rejet du plus haut / plus bas de la veille.
      const vb = bornes(veille.de, veille.a);
      for (const [niveau, sens] of [[vb.hi, 1], [vb.lo, -1]] as [number, number][]) {
        let touche = -1;
        for (let i = i8; i < fin; i++)
          if (sens === 1 ? b.h[i] >= niveau : b.l[i] <= niveau) { touche = i; break; }
        if (touche < 0) continue;
        rejOcc++;
        // Rejeté = la séance referme de l'autre côté du niveau.
        const c = b.c[fin - 1];
        if (sens === 1 ? c < niveau : c > niveau) rejRejette++;
      }
    }

    out.push({
      symbole,
      seances: nuits.length,
      suite: pct(suites, gros.length),
      suiteTk,
      vr,
      expansion: mediane(expansions),
      gapPart: pct(gapsGros, gapsTotal),
      gapComble: pct(gapsComble, gapsGros),
      rotation: pct(rotRevient, rotOcc),
      rejet: pct(rejRejette, rejOcc),
    });
    process.stdout.write(`${symbole} `);
  }
  console.log("\n");

  const col = (s: string, n: number) => s.padStart(n);
  console.log("        │ SUITE          │ VARIANCE │ EXPANSION │ GAPS                 │ ROTATION │ REJET");
  console.log("marché  │ taux     ticks │  ratio   │  médiane  │  part    comblés     │   taux   │ taux");
  console.log("────────┼────────────────┼──────────┼───────────┼──────────────────────┼──────────┼──────");
  for (const m of out)
    console.log(
      `${m.symbole.padEnd(7)} │ ${col(m.suite.toFixed(0) + " %", 5)} ${col(m.suiteTk.toFixed(1) + " tk", 8)} │ ` +
        `${col(m.vr.toFixed(2), 8)} │ ${col(m.expansion.toFixed(1) + " ×", 9)} │ ` +
        `${col(m.gapPart.toFixed(0) + " %", 6)} ${col(m.gapComble.toFixed(0) + " % comblés", 14)} │ ` +
        `${col(m.rotation.toFixed(0) + " %", 8)} │ ${col(m.rejet.toFixed(0) + " %", 5)}`
    );

  console.log(`
Comment lire, et vers quelle stratégie ça envoie :

  SUITE > 55 % ET ticks positifs  → MOMENTUM / suite de nuit a une chance.
  VARIANCE > 1                    → le marché a de la tendance : ORB, cassure.
  VARIANCE < 1                    → il revient : zones, fade, gap-fade.
  EXPANSION haute                 → la séance sort de son ouverture : ORB.
  GAPS comblés > 60 %             → fade du gap. Comblés < 40 % → suite du gap.
  ROTATION > 60 %                 → fade de l'extrême de séance, et c'est la
                                    propriété dont vivent tes zones.
  REJET > 55 %                    → fade du plus haut/bas de la veille.
  REJET < 45 %                    → cassure du plus haut/bas de la veille.

Un marché dont rien ne dépasse n'a pas de caractère exploitable : on ne le
backteste pas.`);
})();
