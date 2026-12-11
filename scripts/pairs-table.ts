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
  "6B": { source: "GLBX-20261113-578Q94WBNM/6b_front_1m.csv", levels: [1.3189, 1.3262, 1.3335, 1.343, 1.3478, 1.3652, 1.3862], excludeHours: [8, 9, 10, 11, 12, 13], tp1s: [], pick: { sl: 25, tp1: 18, tp2: 75 } },
  "6E": { source: "GLBX-20261113-ULHBVEC84B/6e_front_1m.csv", levels: [1.08175, 1.1303, 1.1759], excludeHours: [], tp1s: [], pick: { sl: 25, tp1: 30, tp2: 120, trail: 120 } },
  "6N": { source: "GLBX-20261113-6B8HPAQ9AC", levels: [0.59885, 0.593, 0.57795, 0.57165, 0.57, 0.56495, 0.55965, 0.55355, 0.54915], excludeHours: [2, 7, 8], tp1s: [], pick: { sl: 25, tp1: 20, tp2: 130 } },
  "6A": { source: "6A-ohlcv-1m-2022-01-01", levels: [0.66725, 0.6836], excludeHours: [], tp1s: [], pick: { sl: 25, tp1: 30, tp2: 80 } },
  "6C": { source: "GLBX-20261114-XT3UQKQJN8", levels: [0.70165, 0.7078, 0.70965, 0.71235, 0.71705, 0.7196, 0.7269, 0.72975], excludeHours: [], tp1s: [], pick: { sl: 25, tp1: 20, tp2: 55 } },
  ZN: { source: "GLBX-20261114-5455U3L7DB", levels: [104.203125, 104.765625, 105.859375, 106.46875, 107.4375, 108.03125, 108.828125, 109.984375, 111.4375, 112.078125], excludeHours: [], tp1s: [3, 5, 8, 10, 15, 20], pick: { sl: 12, tp1: 5, tp2: 30 } },
  ZS: { source: "GLBX-20261113-JL6JCCMRCH.zip", levels: [1154.25, 1199, 1229.5, 1239.75, 1294.75, 1329.75], excludeHours: [2, 3, 4, 5, 6, 7], tp1s: [], pick: { sl: 12, tp1: 10, tp2: 45 }, offset: -7 },
  ZW: { source: "GLBX-20261113-P985XH3AXW.zip", levels: [505.25, 575, 606.5, 634.5, 680.25, 710.5], excludeHours: [8], tp1s: [], pick: { sl: 15, tp1: 5, tp2: 80, trail: 80 } },
};
