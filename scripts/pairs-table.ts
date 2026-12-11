/**
 * Les paires du plan : leur fichier Databento, leurs niveaux tracés à la main
 * et le réglage retenu pour chacune.
 *
 * Sortie du script d'analyse pour que les essais — zones supply/demand,
 * concepts S&D — portent sur exactement les mêmes lignes. Des copies qui
 * dérivent, ce sont des mesures qui ne se comparent plus. Les niveaux qui font
 * foi restent ceux de `databento-analyse.ts` ; si l'un change là-bas, il
 * change ici.
 *
 * `tp1s` est vidé : les essais tournent sur le seul réglage retenu (`pick`),
 * pas sur la grille entière.
 */
export const PAIRS: Record<
  string,
  {
    source: string;
    levels: number[];
    excludeHours: number[];
    tp1s: number[];
    /**
     * `tp2` est OPTIONNEL, et `trail` dit à combien de ticks derrière le
     * meilleur prix le stop du runner suit. Absent, c'est le TP1 lui-même,
     * ce que font six paires sur sept. Plus large que le TP2, le stop ne se
     * relève jamais : il va à l'entrée quand le TP1 est pris et il y reste —
     * le réglage de ZW depuis le 09.12.2026.
     */
    pick: { sl: number; tp1: number; tp2?: number; trail?: number };
    offset?: number;
  }
> = {
  "6E": { source: "6E-ohlcv-1m-2022-01-01", levels: [1.1256, 1.1475, 1.16075, 1.17055, 1.17585, 1.1819, 1.18775], excludeHours: [], tp1s: [], pick: { sl: 20, tp1: 16, tp2: 81, trail: 81 } },
  "6B": { source: "6B-ohlcv-1m-2025-11-01", levels: [1.319, 1.3655], excludeHours: [], tp1s: [], pick: { sl: 20, tp1: 15, tp2: 54, trail: 8 } },
  "6J": { source: "6J-ohlcv-1m-2025-11-01", levels: [0.006358, 0.0064505, 0.006542], excludeHours: [], tp1s: [], pick: { sl: 18, tp1: 18, tp2: 48, trail: 48 } },
  "6A": { source: "6A-ohlcv-1m-2022-01-01", levels: [0.66025, 0.6658, 0.68975, 0.6992, 0.714], excludeHours: [], tp1s: [], pick: { sl: 17, tp1: 14, tp2: 68, trail: 68 } },
  "6C": { source: "6C-ohlcv-1m-2025-11-01", levels: [0.7035, 0.70715, 0.7119, 0.71895, 0.7229, 0.72995], excludeHours: [], tp1s: [], pick: { sl: 20, tp1: 15, tp2: 40, trail: 8 } },
  "6S": { source: "6S-ohlcv-1m-2022-01-01", levels: [1.1966, 1.2208, 1.2492, 1.28535, 1.2924, 1.3107], excludeHours: [], tp1s: [], pick: { sl: 28, tp1: 22, tp2: 110, trail: 11 } },
  "6N": { source: "6N-ohlcv-1m-2025-11-01", levels: [0.565, 0.57, 0.57765, 0.59425, 0.60285], excludeHours: [], tp1s: [], pick: { sl: 25, tp1: 18, tp2: 66, trail: 9 } },
  MES: { source: "MES-ohlcv-1m-2025-11-01", levels: [6643.5, 6747.5, 6847.5, 7308.5, 7427.5, 7585.5, 7721.5], excludeHours: [], tp1s: [], pick: { sl: 59, tp1: 36, tp2: 238, trail: 238 } },
  MNQ: { source: "MNQ-ohlcv-1m-2025-11-01", levels: [24357.75, 25999.5, 27518, 31188.75], excludeHours: [], tp1s: [], pick: { sl: 260, tp1: 277, tp2: 1387, trail: 1387 } },
  MYM: { source: "MYM-ohlcv-1m-2025-11-01", levels: [46578, 47984, 50279, 52179, 53238], excludeHours: [], tp1s: [], pick: { sl: 166, tp1: 88, tp2: 442 } },
  M2K: { source: "M2K-ohlcv-1m-2025-11-01", levels: [2482.4, 2552.3, 2614.6, 2711.5, 2807.6, 2994.8, 3057.7], excludeHours: [], tp1s: [], pick: { sl: 169, tp1: 93, tp2: 338, trail: 338 } },
  MGC: { source: "MGC-ohlcv-1m-2025-11-01", levels: [3682.3, 3980.4, 4130.7, 4297.4, 4724.2, 4820.4, 5094.7], excludeHours: [], tp1s: [], pick: { sl: 131, tp1: 104, tp2: 696, trail: 696 } },
  MCL: { source: "MCL-ohlcv-1m-2025-11-01", levels: [62.2, 69.66, 74.93, 79.81, 94.68, 101.07, 104.93], excludeHours: [], tp1s: [], pick: { sl: 96, tp1: 51, tp2: 256, trail: 256 } },
  NG: { source: "NG-ohlcv-1m-2025-11-01", levels: [2.686, 2.836, 2.979, 3.41, 3.731, 3.918, 4.037], excludeHours: [], tp1s: [], pick: { sl: 23, tp1: 14, tp2: 92, trail: 7 } },
  ZS: { source: "ZS-ohlcv-1m-2025-11-01", levels: [1126.25, 1166.25, 1199, 1238.25, 1309.5], excludeHours: [2, 3, 4, 5, 6, 7], tp1s: [], pick: { sl: 20, tp1: 11, tp2: 53, trail: 6 }, offset: -7 },
  ZW: { source: "ZW-ohlcv-1m-2022-01-01", levels: [585.5, 606.25, 624.5, 641.75, 667.75, 699.5], excludeHours: [8], tp1s: [], pick: { sl: 18, tp1: 13, tp2: 48, trail: 7 } },
  ZC: { source: "ZC-ohlcv-1m-2025-11-01", levels: [454.5, 464.25], excludeHours: [2, 3, 4, 5, 6, 7], tp1s: [], pick: { sl: 9, tp1: 5, tp2: 25, trail: 25 } },
  ZM: { source: "ZM-ohlcv-1m-2025-11-01", levels: [305, 339.5, 351.1, 364.8], excludeHours: [2, 3, 4, 5, 6, 7], tp1s: [], pick: { sl: 25, tp1: 14, tp2: 50, trail: 50 } },
  ZL: { source: "ZL-ohlcv-1m-2025-11-01", levels: [63.06, 65.64], excludeHours: [2, 3, 4, 5, 6, 7], tp1s: [], pick: { sl: 21, tp1: 17, tp2: 111 } },
  ZN: { source: "ZN-ohlcv-1m-2025-11-01", levels: [105.90625, 106.421875, 108.828125, 110.328125, 111.03125, 112.640625], excludeHours: [], tp1s: [], pick: { sl: 11, tp1: 6 } },
  TN: { source: "TN-ohlcv-1m-2025-11-01", levels: [107.1875, 108.09375, 111.453125, 113.53125, 114.28125], excludeHours: [], tp1s: [], pick: { sl: 10, tp1: 7 } },
  FDXM: { source: "FDXM-ohlcv-1m-2025-11-01", levels: [23353, 23917, 24431, 25032, 25787, 26568], excludeHours: [], tp1s: [], pick: { sl: 100, tp1: 40 } },
  FESX: { source: "FESX-ohlcv-1m-2025-11-01", levels: [5797, 5906, 6001, 6100, 6296], excludeHours: [], tp1s: [], pick: { sl: 18, tp1: 14, tp2: 71, trail: 7 } },
  FGBL: { source: "FGBL-ohlcv-1m-2025-11-01", levels: [120.73, 121.83, 122.84, 124.26, 125.22, 126.11, 127.16], excludeHours: [], tp1s: [], pick: { sl: 22, tp1: 12, tp2: 44, trail: 6 } },
};

type Paire = (typeof PAIRS)[string];

/**
 * La paire telle que les outils la mesurent : celle de la table, ou une paire
 * vide pour un marché hors du plan, avec ce que l'environnement remplace —
 * PICK=sl,tp1,tp2[,trail] (tp2 0 = sans), EXCLURE=heures (vide = aucune).
 * C'est ce qui permet à `methode-marche.ts` de passer n'importe quel marché
 * par la méthode sans toucher à la table.
 */
export function paire(symbol: string): Paire {
  const base: Paire = PAIRS[symbol] ?? { source: "", levels: [], excludeHours: [], tp1s: [], pick: { sl: 25, tp1: 30, tp2: 80 } };
  const p = process.env.PICK ? process.env.PICK.split(",").map(Number) : null;
  const ex = process.env.EXCLURE;
  return {
    ...base,
    ...(p ? { pick: { sl: p[0], tp1: p[1], ...(p[2] ? { tp2: p[2] } : {}), ...(p[3] ? { trail: p[3] } : {}) } } : {}),
    ...(ex !== undefined ? { excludeHours: ex ? ex.split(",").map(Number) : [] } : {}),
  };
}

/**
 * Les frais par contrat et par côté, quand un outil ne connaît pas le marché :
 * les micros 1,24, les taux 1,52, les devises 3,22, le reste 4,12 (le tarif des
 * grains). À confirmer chez LMI pour chaque marché ajouté au plan.
 */
export function fraisParDefaut(symbol: string): number {
  if (/^M(ES|NQ|YM|2K|GC|CL)$/.test(symbol)) return 1.24;
  if (/^(ZN|ZB|ZT|ZF|TN)$/.test(symbol)) return 1.52;
  if (/^6[A-Z]$/.test(symbol)) return 3.22;
  return 4.12;
}
