/**
 * La taille des positions : ce que le plafond de 5 contrats laisse vraiment.
 *
 *   npx tsx scripts/essai-taille.ts
 *
 * Aujourd'hui le plan met 2 lots partout, parce que la firme autorise 5
 * contrats et qu'il faut pouvoir tenir deux positions. Mais 77 % des trades
 * partent alors que rien d'autre n'est ouvert : les 5 contrats sont là et
 * trois ne servent pas.
 *
 * Trois façons de dimensionner, mesurées sur les trades du carnet. La taille
 * ne change pas quels trades ont lieu — seul le plafond de contrats peut en
 * refuser un — donc les ticks de chaque trade sont ceux du backtest, et il
 * n'y a rien à re-simuler.
 *
 *  A. AUJOURD'HUI : 2 lots partout. Et le plafond de 5 contrats appliqué,
 *     ce que `carnet()` dans databento-analyse.ts ne fait pas — d'où un
 *     carnet publié un peu trop beau.
 *
 *  B. AU REMPLISSAGE : la taille maximale que la règle des 500 $ par trade
 *     autorise, décidée d'après ce qui est ouvert à l'instant du
 *     remplissage. **C'est de la triche** : au moment de poser l'ordre on ne
 *     sait pas ce qui sera ouvert deux heures plus tard. Gardé comme borne
 *     supérieure, pour savoir ce que la version honnête laisse sur la table.
 *
 *  C. À LA POSE, la version applicable : on ne monte la taille que si, au
 *     moment où l'ordre est posé, aucune position n'est ouverte ET aucun
 *     autre ordre n'est en attente ailleurs. Sinon 2 lots. C'est la seule
 *     règle qui ne demande rien au bot et ne peut pas dépasser les 5
 *     contrats.
 *
 * L'ordre en attente est approché par « le prix est à moins de MARGE_TICKS
 * d'une zone de la paire, pendant une fenêtre de cette paire, et la paire n'a
 * pas encore tradé ce jour-là » — ce que fait `posesAutomatiques`. Le blackout
 * news n'est pas retiré des fenêtres : ça compte quelques attentes de trop,
 * donc ça sous-estime C. L'erreur va du bon côté.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { MARGE_TICKS } from "@/lib/tradingPlan";
import { PAIRS } from "./pairs-table";

const MAX_CONTRATS = 5;
const RISQUE_MAX = 500;
const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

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

const seanceDe = (ms: number) => Math.floor((ms + 2 * 3600000) / 86400000);

(async () => {
  const resultats = JSON.parse(readFileSync(path.join(process.cwd(), "prisma", "databento-results.json"), "utf8")) as {
    symbol: string;
    result: { tickValue: number; tickSize: number; top: { trades: number[][] }[] };
  }[];

  /** Les trades du carnet : [minute d'entrée, ticks, minute de sortie, …, niveau]. */
  type Trade = { sym: string; debut: number; fin: number; ticks: number; niveau: number; tv: number };
  const trades: Trade[] = [];
  for (const p of resultats)
    for (const tr of p.result.top[0].trades)
      trades.push({ sym: p.symbol, debut: tr[0] * 60000, fin: tr[2] * 60000, ticks: tr[1], niveau: tr[6], tv: p.result.tickValue });
  trades.sort((a, b) => a.debut - b.debut);

  /** Les barres et l'horloge de chaque paire, pour savoir où était le prix. */
  const marche = new Map<string, { b: Barres; heures: Int8Array; tick: number; sl: number; levels: number[]; exclues: Set<number> }>();
  for (const sym of Object.keys(PAIRS)) {
    const pair = PAIRS[sym];
    const b = bars(sym, pair.source) as unknown as Barres;
    marche.set(sym, {
      b, heures: horloge(b.t), tick: CONTRACTS[sym].tickSize, sl: pair.pick.sl,
      levels: pair.levels, exclues: new Set(pair.excludeHours),
    });
    process.stdout.write(`${sym} `);
  }
  console.log("");

  /** La barre d'une paire à un instant donné, ou -1. */
  const barreA = (sym: string, ms: number) => {
    const m = marche.get(sym)!;
    let lo = 0, hi = m.b.t.length - 1;
    if (ms < m.b.t[0] || ms > m.b.t[hi]) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (m.b.t[mid] <= ms) lo = mid;
      else hi = mid - 1;
    }
    return m.b.t[lo] > ms ? -1 : lo;
  };

  /** Le premier trade de cette paire dans cette séance, s'il y en a un. */
  const premierDuJour = new Map<string, number>();
  for (const t of trades) {
    const k = `${t.sym}|${seanceDe(t.debut)}`;
    if (!premierDuJour.has(k)) premierDuJour.set(k, t.debut);
  }

  /** Un ordre de cette paire est-il en attente à cet instant ? */
  const enAttente = (sym: string, ms: number) => {
    const m = marche.get(sym)!;
    const i = barreA(sym, ms);
    if (i < 0) return false;
    const h = m.heures[i];
    if (h < 2 || h >= 14 || m.exclues.has(h)) return false;
    // La paire a déjà tradé dans cette séance : plus d'ordre.
    const deja = premierDuJour.get(`${sym}|${seanceDe(ms)}`);
    if (deja !== undefined && deja <= ms) return false;
    const prix = m.b.c[i];
    return m.levels.some((L) => Math.abs(prix - L) / m.tick <= MARGE_TICKS);
  };

  /**
   * Quand l'ordre de ce trade a été posé : la première minute de la séance où
   * le prix est arrivé à MARGE_TICKS de son niveau, dans une fenêtre.
   */
  const posePour = (t: Trade) => {
    const m = marche.get(t.sym)!;
    const i = barreA(t.sym, t.debut);
    if (i < 0) return t.debut;
    const jour = seanceDe(t.debut);
    let pose = t.debut;
    for (let j = i; j >= 0 && seanceDe(m.b.t[j]) === jour; j--) {
      const h = m.heures[j];
      if (h < 2 || h >= 14 || m.exclues.has(h)) continue;
      if (Math.abs(m.b.c[j] - t.niveau) / m.tick <= MARGE_TICKS) pose = m.b.t[j];
      else break;
    }
    return pose;
  };

  /** Les lots qu'un trade peut prendre sous la règle des 500 $ par trade. */
  const lotsMax = (sym: string) => {
    const m = marche.get(sym)!;
    const parLot = m.sl * CONTRACTS[sym].tickValue;
    return Math.max(1, Math.min(MAX_CONTRATS, Math.floor(RISQUE_MAX / parLot)));
  };

  /** Le carnet, avec une règle de taille. `null` = trade refusé. */
  const jouer = (taille: (t: Trade, ouvertes: Trade[], libres: number) => number) => {
    const parJour = new Map<number, number>();
    const tailles: number[] = [];
    let refuses = 0;
    // Les positions encore ouvertes à l'instant d'un trade, et leurs lots.
    const ouvertes: { t: Trade; lots: number }[] = [];
    for (const t of trades) {
      while (ouvertes.length && ouvertes[0].t.fin <= t.debut) ouvertes.shift();
      const pris = ouvertes.reduce((a, x) => a + x.lots, 0);
      const libres = MAX_CONTRATS - pris;
      if (libres <= 0) {
        refuses++;
        continue;
      }
      const lots = Math.min(taille(t, ouvertes.map((x) => x.t), libres), libres);
      if (lots <= 0) {
        refuses++;
        continue;
      }
      ouvertes.push({ t, lots });
      ouvertes.sort((a, b) => a.t.fin - b.t.fin);
      tailles.push(lots);
      const j = seanceDe(t.debut);
      parJour.set(j, (parJour.get(j) ?? 0) + (t.ticks * t.tv * lots - FRAIS[t.sym] * lots));
    }
    let eq = 0, haut = 0, dd = 0, pire = 0, sous500 = 0;
    for (const [, v] of [...parJour.entries()].sort((a, b) => a[0] - b[0])) {
      eq += v;
      if (eq > haut) haut = eq;
      if (haut - eq > dd) dd = haut - eq;
      if (v < pire) pire = v;
      if (v < -500) sous500++;
    }
    return {
      mois: eq / 12, dd, pire, sous500, refuses,
      lots: tailles.reduce((a, v) => a + v, 0) / tailles.length,
      n: tailles.length,
    };
  };

  // Les instants de pose, calculés une fois.
  const poses = new Map<Trade, number>();
  for (const t of trades) poses.set(t, posePour(t));

  const A = jouer(() => 2);
  const B = jouer((t, ouvertes) => (ouvertes.length === 0 ? lotsMax(t.sym) : 2));
  const C = jouer((t, ouvertes) => {
    // À la pose : rien d'ouvert, et aucun autre ordre en attente ailleurs.
    const pose = poses.get(t)!;
    if (ouvertes.length) return 2;
    const encore = [...marche.keys()].some((s) => s !== t.sym && enAttente(s, pose));
    return encore ? 2 : lotsMax(t.sym);
  });

  /*
    D : plafonner la grosse taille à 3 lots, et la prendre dès qu'on est à
    plat à la pose — sans regarder les autres ordres en attente.
    Pourquoi c'est sûr : 3 + 2 = 5. Même si un deuxième ordre se remplit
    ensuite, il tient dans le plafond, puisqu'il voit une position ouverte et
    prend 2 lots. Un troisième serait refusé, ce qui arrive déjà aujourd'hui.
    Donc aucune mécanique de bot, aucun risque de dépasser les 5 contrats, et
    on n'a plus besoin de savoir ce qui est en attente ailleurs.
  */
  const D = jouer((t, ouvertes) => (ouvertes.length === 0 ? Math.min(lotsMax(t.sym), 3) : 2));

  const ligne = (nom: string, r: ReturnType<typeof jouer>) =>
    `${nom.padEnd(34)} ${r.mois.toFixed(0).padStart(5)} $/mois · DD ${r.dd.toFixed(0).padStart(4)} · pire jour ${r.pire.toFixed(0).padStart(5)} · ` +
    `${r.sous500} jours sous −500 · ${r.lots.toFixed(2)} lots en moyenne · ${r.n} trades${r.refuses ? ` (${r.refuses} refusés)` : ""}`;

  console.log("");
  console.log(ligne("A · 2 lots partout (aujourd'hui)", A));
  console.log(ligne("C · gros si seul À LA POSE", C));
  console.log(ligne("D · 3 lots si à plat à la pose", D));
  console.log(ligne("B · gros si seul au remplissage", B));
  console.log(`
A est la référence, plafond de 5 contrats appliqué.
C est la règle applicable demain, sans rien changer au bot : la taille est
  décidée quand l'ordre est posé, donc elle ne peut pas dépasser les 5
  contrats quoi qu'il arrive ensuite.
B suppose qu'on sait à la pose ce qui sera ouvert deux heures plus tard : ce
  n'est pas une règle, c'est la borne supérieure.

Lots maximum par paire sous la règle des 500 $ par trade :
  ${[...marche.keys()].map((s) => `${s} ${lotsMax(s)}`).join(" · ")}`);
})();
