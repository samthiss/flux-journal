/**
 * The Databento backtest, run on this machine rather than in the browser.
 *
 * Reads the Databento downloads (bars, or trade files built into one-minute
 * bars, straight out of their zips), reads the year's releases, runs every
 * configuration on each pair under the trader's rules and writes the reports
 * to prisma/databento-results.json — which scripts/seed-databento.ts loads
 * into the journal when the server starts.
 *
 *   npx tsx scripts/databento-analyse.ts
 *
 * The pairs, their levels and the files they come from are the PAIRS table
 * below; the account and session rules are the ones the trader runs.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { bars } from "@/lib/databento/load";
import type { Dataset } from "@/lib/databento/parse";
import { analyse, DEFAULT_RULES, sessionDay, type Grid, type Settings } from "@/lib/databento/engine";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { feeRoundTrip, type AccountRules } from "@/lib/databento/account";
// Le plafond de contrats du compte, celui que l'app applique déjà à la pose.
import { LOTS_PAR_PAIRE, MAX_CONTRATS } from "@/lib/planSize";


/**
 * The plan, the same for every pair: the order on the level, the stop and
 * TP1 found pair by pair, one lot out at TP1 with the stop to the entry, the
 * other trailed from TP1 at TP1's distance; nothing traded outside 2h–14h
 * Chicago, nothing held more than four hours.
 */

/**
 * Where each pair's history is, its levels, the hours (Chicago) it is not
 * traded in, its TP1s to try. The hours kept out are market openings only:
 * 2h, London, for the currencies that move on it; 7h–9h, the American open
 * with its 7:30 figures; 8h, the grains' day session reopening at 8:30.
 */
// Levels moved where the year's turns were (2026-11-14, checked by the
// trader on the chart): 6B 1.3469 → 1.3477, 6N 0.59245 → 0.5930, ZS
// 1227.75 → 1229.75 (then 1229.50, the trader's 1229'4, 2026-11-17), ZW 608.50 → 606.50; 6B 1.3552 and ZW 685, losing
// wherever they were put, are dropped.
// Added (2026-11-14): 6E 1.16595 and 6N 0.59635, 0.58855, 0.58515, 0.56795 —
// found on the turns of November to May, and as good as the others on the
// six months after.
// TP2 (2026-11-15): the platform's bracket wants one even with a trail. Set
// for each pair just under its runners' biggest runs of the year — about one
// runner in ten gets there — so the trail is left to work: on the year it
// costs nothing or a little gains (6N: further out, its long runs pay).
// Levels as zones (2026-11-20, the trader's chart): each line tried from ten
// ticks under to ten over and set in the middle of the ticks that win, so a
// line a tick or two off still works. Dropped, losing almost wherever they
// were put: 6E 1.18435 and 1.1591, 6N 0.58515, 6J 0.006555, ZN 109'275,
// 109'125 and 106'125. ZS 1329.75 and 6N 0.56635 added, too few trades yet
// to judge. 6E redrawn by the trader the same day, the year's supports and
// resistances: 1.185, 1.14175 and 1.11895 dropped, 1.1687 → 1.1683,
// 1.15935 → 1.1597, 1.1406 → 1.1398, 1.16595 kept; 1.213, 1.0921 and
// 1.07455 never reached in the year tested.
// 6B redrawn by the trader (2026-11-21), each line tried thirty ticks either
// way: 1.3405 → 1.3430, 1.3363 and 1.3307 → 1.3335 (one zone, in place of
// 1.3316), 1.3569 dropped; 1.3862 and 1.3045 barely reached. 1.3273 dropped
// too: mid-range, crossed without a bounce on six of fifteen touches (two on
// UK news days), the whole of the pair's worst drawdown, nothing in three months.
// ZS redrawn by the trader (2026-11-21), thirty ticks either way: 1199 in
// place of 1174.75 (losing; a narrow zone, keep it exact), 1294.75 rather
// than 1294.25; 1254.25 and 1184.50, losing almost wherever put, dropped.
// ZW redrawn by the trader (2026-11-21): 677.75 → 680.25 (losing below),
// 577.50 → 575.00; 505.25 added, 790.75 dropped (two trades, losing).
// 6E (2026-11-21): 1.213, 1.19325, 1.0921 and 1.07455 dropped, off the
// trader's chart. 6N redrawn by the trader (2026-11-21), ten ticks either
// way: 0.5931 → 0.5930, 0.5696 → 0.5700; 0.5858, 0.58085 and 0.5823 dropped
// (crossed without a bounce, losing wherever put), 0.57585 not added (weak).
// ZN (2026-11-21), the trader's new zones, ten ticks either way: 111'14,
// 109'315, 108'01, 107'115 and 106'15 added (109'315 and 108'01 narrow: keep
// them exact); 112'245 not added (losing almost wherever put).
// 6E 1.11985 added (2026-11-25), the trader's line, moved up six ticks from
// the 1.11955 he drew: 5 trades rather than 3, for the same drawdown. Two
// caveats to read with it. Its whole history is one visit, 4 October to 10
// November, and price has since left 264 ticks below; and the +550 is the
// best of thirty-three lines tried on five trades, so the extra traffic is
// what the move buys, not the dollars. It sits at the bottom of the year's
// range, where lines get one or two visits against the seven to nine of
// 1.16595 or 1.1683 — expect it to sleep, as 1.13015, which worked only in
// October, does. Near the 1.11895 dropped on 2026-11-20, which measured
// worse wherever it was put.
// ZN 107'115 → 107'14 (2026-11-25), the trader's choice after a sweep. Five
// ticks apart, so this is the same zone moved, not a line added: at a 12-tick
// stop and a 30-bar rearm the two would have competed for the same sessions
// under the one-trade-a-day cap. It trades 2 of 3 reactions rather than 3 of
// 3, but wins both instead of one, and the drawdown does not move: 83 % and
// +3 641 against 80 % and +3 547 on the pair. Ninety-three dollars over the
// year — noise on two trades, kept because the trader drew it there and the
// neighbourhood says nothing against it. The four ticks below the old line,
// 107'065 to 107'08, are the one place not to put it: −378 there.
/**
 * `pick.trail` is where the runner's stop sits behind the best price, in
 * ticks. Left out, it is the TP1 itself, which is what every pair but ZW
 * does. Set WIDER than the TP2, it never lifts: the stop goes to the entry
 * when TP1 fills and STAYS there, which is the rule ZW measured best on
 * (09.12.2026) — the trail cost 53 $/month there for nothing.
 */
/**
 * `window` cuts a longer download to the plan's year. The book adds the pairs
 * up in time, so a pair measured on five years next to six measured on one
 * would not be the same account. 6A, 6S and MES are the first pairs whose
 * only file is longer than the year (2026-12-11).
 */
const PAIRS: Record<string, { source: string; levels: number[]; excludeHours: number[]; tp1s: number[]; pick?: { sl: number; tp1: number; tp2?: number; trail?: number }; offset?: number; window?: [string, string] }> = {
  // THE ZONE METHOD ON EVERY MARKET, 2026-12-11 (doc, §3, « La méthode de
  // l'outil »; scripts/methode-marche.ts). Each market on its last twelve
  // months: its own setting, searched in parts of a median day and judged on
  // the zones it makes valid; the sweep at 70 % winners; each zone's line
  // test, with a band of 10 % of a day; the sort, seven zones at most. Lots:
  // the trader's table of markets as a ceiling, cut so that the stop never
  // risks more than 500; at one lot, a single exit. 24 markets of 27: SI is
  // too big for the account, ZF and ZT gave no zone. FDXM, FESX and FGBL are
  // in euros, counted as dollars. The levels the trader drew by hand before,
  // and their history, are in git and in the doc's §5.
  //
  // Found and measured on the same twelve months: the figures flatter them.
  // SL 20 / TP1 16 / TP2 81 / runner BE posé · 4 lots · 2006 $/mois, 79 trades, 84 %, DD 125 (1re 2598 / 2e 1413)
  "6E": { source: "6E-ohlcv-1m-2022-01-01", window: ["2025-12-10", "2026-12-10"], levels: [1.1256, 1.1475, 1.16075, 1.17055, 1.17585, 1.1819, 1.18775], excludeHours: [], tp1s: [16], pick: { sl: 20, tp1: 16, tp2: 81, trail: 81 } },
  // SL 20 / TP1 15 / TP2 54 / runner trail 0.5×TP1 · 4 lots · 349 $/mois, 17 trades, 82 %, DD 876 (1re 350 / 2e 348)
  "6B": { source: "6B-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [1.319, 1.3655], excludeHours: [], tp1s: [15], pick: { sl: 20, tp1: 15, tp2: 54, trail: 8 } },
  // SL 18 / TP1 18 / TP2 48 / runner BE posé · 4 lots · 624 $/mois, 33 trades, 82 %, DD 275 (1re 785 / 2e 462)
  "6J": { source: "6J-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [0.006358, 0.0064505, 0.006542], excludeHours: [], tp1s: [18], pick: { sl: 18, tp1: 18, tp2: 48, trail: 48 } },
  // SL 17 / TP1 14 / TP2 68 / runner BE posé · 5 lots · 1167 $/mois, 55 trades, 76 %, DD 100 (1re 1181 / 2e 1152)
  "6A": { source: "6A-ohlcv-1m-2022-01-01", window: ["2025-12-10", "2026-12-10"], levels: [0.66025, 0.6658, 0.68975, 0.6992, 0.714], excludeHours: [], tp1s: [14], pick: { sl: 17, tp1: 14, tp2: 68, trail: 68 } },
  // SL 20 / TP1 15 / TP2 40 / runner trail 0.5×TP1 · 5 lots · 829 $/mois, 52 trades, 83 %, DD 364 (1re 859 / 2e 798)
  "6C": { source: "6C-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [0.7035, 0.70715, 0.7119, 0.71895, 0.7229, 0.72995], excludeHours: [], tp1s: [15], pick: { sl: 20, tp1: 15, tp2: 40, trail: 8 } },
  // SL 28 / TP1 22 / TP2 110 / runner trail 0.5×TP1 · 2 lots · 834 $/mois, 63 trades, 83 %, DD 112 (1re 867 / 2e 801)
  "6S": { source: "6S-ohlcv-1m-2022-01-01", window: ["2025-12-10", "2026-12-10"], levels: [1.1966, 1.2208, 1.2492, 1.28535, 1.2924, 1.3107], excludeHours: [], tp1s: [22], pick: { sl: 28, tp1: 22, tp2: 110, trail: 11 } },
  // SL 25 / TP1 18 / TP2 66 / runner trail 0.5×TP1 · 4 lots · 811 $/mois, 37 trades, 86 %, DD 222 (1re 528 / 2e 1093)
  "6N": { source: "6N-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [0.565, 0.57, 0.57765, 0.59425, 0.60285], excludeHours: [], tp1s: [18], pick: { sl: 25, tp1: 18, tp2: 66, trail: 9 } },
  // SL 59 / TP1 36 / TP2 238 / runner BE posé · 5 lots · 1392 $/mois, 110 trades, 85 %, DD 244 (1re 1506 / 2e 1278)
  MES: { source: "MES-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [6643.5, 6747.5, 6847.5, 7308.5, 7427.5, 7585.5, 7721.5], excludeHours: [], tp1s: [36], pick: { sl: 59, tp1: 36, tp2: 238, trail: 238 } },
  // SL 260 / TP1 277 / TP2 1387 / runner BE posé · 3 lots · 1021 $/mois, 36 trades, 81 %, DD 128 (1re 886 / 2e 1157)
  MNQ: { source: "MNQ-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [24357.75, 25999.5, 27518, 31188.75], excludeHours: [], tp1s: [277], pick: { sl: 260, tp1: 277, tp2: 1387, trail: 1387 } },
  // SL 166 / TP1 88 / TP2 442 / runner trail 1×TP1 · 5 lots · 823 $/mois, 78 trades, 82 %, DD 255 (1re 1005 / 2e 642)
  MYM: { source: "MYM-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [46578, 47984, 50279, 52179, 53238], excludeHours: [], tp1s: [88], pick: { sl: 166, tp1: 88, tp2: 442 } },
  // SL 169 / TP1 93 / TP2 338 / runner BE posé · 5 lots · 1242 $/mois, 104 trades, 84 %, DD 328 (1re 1343 / 2e 1141)
  M2K: { source: "M2K-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [2482.4, 2552.3, 2614.6, 2711.5, 2807.6, 2994.8, 3057.7], excludeHours: [], tp1s: [93], pick: { sl: 169, tp1: 93, tp2: 338, trail: 338 } },
  // SL 131 / TP1 104 / TP2 696 / runner BE posé · 3 lots · 1813 $/mois, 79 trades, 87 %, DD 736 (1re 1902 / 2e 1724)
  MGC: { source: "MGC-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [3682.3, 3980.4, 4130.7, 4297.4, 4724.2, 4820.4, 5094.7], excludeHours: [], tp1s: [104], pick: { sl: 131, tp1: 104, tp2: 696, trail: 696 } },
  // SL 96 / TP1 51 / TP2 256 / runner BE posé · 5 lots · 1068 $/mois, 93 trades, 81 %, DD 85 (1re 1067 / 2e 1070)
  MCL: { source: "MCL-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [62.2, 69.66, 74.93, 79.81, 94.68, 101.07, 104.93], excludeHours: [], tp1s: [51], pick: { sl: 96, tp1: 51, tp2: 256, trail: 256 } },
  // SL 23 / TP1 14 / TP2 92 / runner trail 0.5×TP1 · 2 lots · 1261 $/mois, 95 trades, 84 %, DD 100 (1re 1143 / 2e 1380)
  NG: { source: "NG-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [2.686, 2.836, 2.979, 3.41, 3.731, 3.918, 4.037], excludeHours: [], tp1s: [14], pick: { sl: 23, tp1: 14, tp2: 92, trail: 7 } },
  // SL 20 / TP1 11 / TP2 53 / runner trail 0.5×TP1 · 2 lots · 587 $/mois, 37 trades, 92 %, DD 300 (1re 632 / 2e 543)
  ZS: { source: "ZS-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [1126.25, 1166.25, 1199, 1238.25, 1309.5], excludeHours: [2, 3, 4, 5, 6, 7], tp1s: [11], pick: { sl: 20, tp1: 11, tp2: 53, trail: 6 }, offset: -7 },
  // SL 18 / TP1 13 / TP2 48 / runner trail 0.5×TP1 · 2 lots · 624 $/mois, 50 trades, 82 %, DD 816 (1re 582 / 2e 667)
  ZW: { source: "ZW-ohlcv-1m-2022-01-01", window: ["2025-12-10", "2026-12-10"], levels: [585.5, 606.25, 624.5, 641.75, 667.75, 699.5], excludeHours: [8], tp1s: [13], pick: { sl: 18, tp1: 13, tp2: 48, trail: 7 } },
  // SL 9 / TP1 5 / TP2 25 / runner BE posé · 2 lots · 91 $/mois, 14 trades, 86 %, DD 25 (1re 45 / 2e 138)
  ZC: { source: "ZC-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [454.5, 464.25], excludeHours: [2, 3, 4, 5, 6, 7], tp1s: [5], pick: { sl: 9, tp1: 5, tp2: 25, trail: 25 } },
  // SL 25 / TP1 14 / TP2 50 / runner BE posé · 2 lots · 455 $/mois, 29 trades, 83 %, DD 320 (1re 308 / 2e 603)
  ZM: { source: "ZM-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [305, 339.5, 351.1, 364.8], excludeHours: [2, 3, 4, 5, 6, 7], tp1s: [14], pick: { sl: 25, tp1: 14, tp2: 50, trail: 50 } },
  // SL 21 / TP1 17 / TP2 111 / runner trail 1×TP1 · 3 lots · 364 $/mois, 16 trades, 88 %, DD 216 (1re 414 / 2e 314)
  ZL: { source: "ZL-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [63.06, 65.64], excludeHours: [2, 3, 4, 5, 6, 7], tp1s: [17], pick: { sl: 21, tp1: 17, tp2: 111 } },
  // SL 11 / TP 6 (1 lot, sortie unique) · 144 $/mois, 31 trades, 84 %, DD 181 (1re 130 / 2e 158)
  ZN: { source: "ZN-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [105.90625, 106.421875, 108.828125, 110.328125, 111.03125, 112.640625], excludeHours: [], tp1s: [6], pick: { sl: 11, tp1: 6 } },
  // SL 10 / TP 7 (1 lot, sortie unique) · 144 $/mois, 31 trades, 77 %, DD 31 (1re 130 / 2e 141)
  TN: { source: "TN-ohlcv-1m-2025-11-01", window: ["2025-12-10", "2026-12-10"], levels: [107.1875, 108.09375, 111.453125, 113.53125, 114.28125], excludeHours: [], tp1s: [7], pick: { sl: 10, tp1: 7 } },
  // SL 100 / TP 40 (1 lot, sortie unique) · 1273 $/mois, 116 trades, 90 %, DD 295 (1re 1310 / 2e 1237)
  FDXM: { source: "FDXM-ohlcv-1m-2025-11-01", window: ["2025-12-09", "2026-12-10"], levels: [23353, 23917, 24431, 25032, 25787, 26568], excludeHours: [], tp1s: [40], pick: { sl: 100, tp1: 40 } },
  // SL 18 / TP1 14 / TP2 71 / runner trail 0.5×TP1 · 2 lots · 2424 $/mois, 102 trades, 88 %, DD 80 (1re 2600 / 2e 2249)
  FESX: { source: "FESX-ohlcv-1m-2025-11-01", window: ["2025-12-09", "2026-12-10"], levels: [5797, 5906, 6001, 6100, 6296], excludeHours: [], tp1s: [14], pick: { sl: 18, tp1: 14, tp2: 71, trail: 7 } },
  // SL 22 / TP1 12 / TP2 44 / runner trail 0.5×TP1 · 2 lots · 1514 $/mois, 75 trades, 93 %, DD 220 (1re 1341 / 2e 1688)
  FGBL: { source: "FGBL-ohlcv-1m-2025-11-01", window: ["2025-12-09", "2026-12-10"], levels: [120.73, 121.83, 122.84, 124.26, 125.22, 126.11, 127.16], excludeHours: [], tp1s: [12], pick: { sl: 22, tp1: 12, tp2: 44, trail: 6 } },
};

/** The prop firm's account, MEDIUM: 2,000 trailed at the session's close, five contracts; 500 a day, the trader's own limit (the firm's is 1,000). */
const ACCOUNT: AccountRules = {
  tiers: null, dailyStop: 500, ddLimit: 2000, ddMode: "eod", pairs: 5, safety: 30, maxContracts: 5, maxLossPerTrade: 500,
  // The round trip on one contract, by market.
  fees: { perSide: false, bySymbol: { "6A": 3.22, "6B": 3.22, "6E": 3.22, "6J": 3.22, "6N": 3.22, "6C": 3.22, "6S": 3.22, MES: 1.24, MNQ: 1.24, MYM: 1.24, M2K: 1.24, MGC: 1.24, MCL: 1.24, NG: 4.12, ZN: 1.52, TN: 1.52, ZS: 4.12, ZW: 4.12, ZC: 4.12, ZM: 4.12, ZL: 4.12, FDXM: 4.12, FESX: 4.12, FGBL: 4.12 } },
};

/**
 * A ceiling on one pair's drawdown, off by default.
 *
 * It used to be 850 and it was the wrong instrument. A per-pair cap holds
 * each pair as though their worst stretches fell on the same days, and they
 * do not: the seven pairs draw 3,905 between them and the book draws 638, a
 * sixth of it. So the cap refused configurations the account could carry
 * easily — on 6E it hid the one worth twice the rest — while the only limits
 * that can fail the account, the 2,000 on the whole book and the trader's
 * 500 a day, went unchecked. Those are measured at the end of the run now.
 * PAIR_DD_CAP=850 puts the old ceiling back for a comparison.
 */
const PAIR_DD_CAP = Number(process.env.PAIR_DD_CAP ?? 0) || null;

/** How many other configurations each report shows beside the one it is read with. */
const ALTERNATIVES = 3;


(async () => {
  const out: { symbol: string; zones: number[]; result: unknown }[] = [];
  // ONLY=ZS (or ONLY=ZS,6B) runs those pairs alone and keeps the others' results from the file.
  const only = process.env.ONLY ? process.env.ONLY.split(",").map((x) => x.trim()) : null;
  for (const [symbol, pair] of Object.entries(PAIRS)) {
    if (only && !only.includes(symbol)) continue;
    // ADD=ZS:1242.25,1250 tries extra lines on a pair without touching the
    // list above: what a level spotted on the chart would have been worth,
    // answered before it is adopted.
    const extra = (process.env.ADD ?? "")
      .split(";")
      .map((s) => s.split(":"))
      .filter(([s]) => s === symbol)
      .flatMap(([, v]) => (v ?? "").split(",").map(Number).filter((x) => x > 0));
    if (extra.length) pair.levels = [...pair.levels, ...extra].sort((a, b) => a - b);

    // SET=ZS:1199,1229.5,... replaces the list outright, where ADD only grows
    // it. Comparing a whole chart's worth of lines against the current ones
    // needs the two runs to differ by the list and nothing else; adding them
    // one at a time answers a different question, since the one-trade-a-day
    // cap makes levels compete for the same sessions.
    const remplace = (process.env.SET ?? "")
      .split(";")
      .map((s) => s.split(":"))
      .filter(([s]) => s === symbol)
      .flatMap(([, v]) => (v ?? "").split(",").map(Number).filter((x) => x > 0));
    if (remplace.length) pair.levels = [...remplace].sort((a, b) => a - b);
    const brut = bars(symbol, pair.source);
    const d = pair.window ? fenetre(brut, Date.parse(`${pair.window[0]}T00:00:00Z`), Date.parse(`${pair.window[1]}T23:59:00Z`)) : brut;
    const spec = CONTRACTS[symbol];
    const currencies = newsCurrencies(symbol);
    const events = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), currencies);
    if (!events) throw new Error(`${symbol} : le calendrier des news n'a pas pu être lu.`);
    const settings: Settings = {
      /*
        La taille du plan sur cette paire : 6N 4, 6C 4, ZS 3, le reste 2
        (`src/lib/planSize.ts`). Elle était à 2 partout, ce qui ne décrivait
        plus ce qui est tradé depuis le 04.12.2026.

        Les lots du moteur ne connaissent pas le plafond de 5 contrats, qui est
        une limite de CARNET : c'est `carnet()`, en bas, qui l'applique en
        remettant les sept paires dans l'ordre du temps.
      */
      lots: LOTS_PAR_PAIRE[symbol] ?? 2,
      rearm: 30,
      // MAX_HOURS=24 holds to the 16h Chicago flat instead of the plan's four
      // hours — what an order left to its bracket does when nobody is there
      // to close it.
      maxHours: Number(process.env.MAX_HOURS ?? 4),
      // Enough trades that a configuration cannot rank on trading little.
      minTrades: 20,
      newsWindow: 30,
      // Ten minutes either side of every three-star release of the pair's
      // currencies: as safe as two hours after, and the trades just past
      // them are kept.
      // Price must have come 15 ticks toward the level since the 17:00 open:
      // a session that opened by the level, or beyond it, is passed — a
      // quarter fewer trades, for a lower drawdown and nearly the same profit.
      rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
      // FLAT_NEWS=1 solde la position au début du blackout et rend le niveau
      // à la paire après la publication — la règle que l'app applique depuis
      // le 29.11.2026. Le plan, lui, traverse les news : c'est l'écart à
      // mesurer, et il est éteint par défaut pour que les chiffres publiés
      // restent ceux du plan.
      // FLAT_NEWS=big ne le fait que devant les grosses publications.
      flatBeforeNews: process.env.FLAT_NEWS === "big" ? "big" : process.env.FLAT_NEWS === "1",
      // Two lots, always. No ceiling on the pair alone: the book's drawdown
      // is what the account lives on, and it is checked once every pair is in.
      ddLimit: PAIR_DD_CAP,
      ddMode: ACCOUNT.ddMode,
      objective: "pnl",
      maxLossPerTrade: ACCOUNT.maxLossPerTrade,
      // Counted the careful way: an order is filled only once price trades a
      // tick past it, as from the back of the queue.
      fill: { through: 1 },
      // REARM_SEANCE=0 : l'ancien comptage, l'armement d'une zone gardé d'une séance à l'autre.
      rearmSeance: process.env.REARM_SEANCE !== "0",
    };
    const grid: Grid = {
      // One tick before the level, unless the pair is known to do better off
      // it (2026-11-15): filled whenever price touches the level, wherever
      // the order is in the queue. On the level, the year made 2,340 to 3,040
      // a month depending on the queue; one tick before, 2,510 to 2,600.
      offsets: [pair.offset ?? 1],
      // 500 at most on a stop at the pair's lots.
      sls: [6, 8, 10, 12, 15, 20, 25, 30].filter((sl) => sl * spec.tickValue * settings.lots <= 500),
      tp1s: pair.tp1s,
      tp2s: [],
      acts: [],
      dists: [],
      kinds: ["tp1trail"],
      // TRAIL=0.5 trails the runner at half the TP1 instead of a full one.
      // The distance has never been searched: it has always been the TP1
      // itself, which on a winner reaching 1.35 × TP1 — the median — stops the
      // runner out at 0.35 × TP1, under the target the first lot took.
      trailFromTp1: Number(process.env.TRAIL ?? 1),
      newsModes: ["all"],
    };
    const full = await analyse(symbol, d, pair.levels, spec.tickSize, spec.tickValue, grid, settings, () => {}, { events, currencies });
    let r = { ...full, top: full.top.slice(0, ALTERNATIVES + 1) };
    // PICK=12:10:60 runs the pair on that stop, TP1 and TP2 instead of the
    // trader's own, so a single setting can be moved and the rest held still.
    const [ps, pt1, pt2] = (process.env.PICK ?? "").split(":").map(Number);
    const pick: { sl: number; tp1: number; tp2?: number; trail?: number } | undefined =
      ps > 0 && pt1 > 0 ? { sl: ps, tp1: pt1, tp2: pt2 || undefined } : pair.pick;
    if (pick) {
      // The trader's own setting comes first and is the one the report reads;
      // the search's best three follow, to compare or pick another.
      //
      // `trail` is expressed as a multiple of the TP1 because that is the one
      // knob the grid has for the runner's stop. The acts/dists branch would
      // say it more plainly, but it drops the TP2 — and a parked stop with no
      // second target is a different rule from the one measured.
      // At one lot (ZN, TN, FDXM since 2026-12-11) nothing can come off at
      // TP1: a single exit, at the TP1. And the pair's own setting is read
      // whatever its count: the 20-trade floor is for ranking a search, and a
      // pair with 14 trades in its year (ZC) would otherwise have no result.
      const un = settings.lots === 1;
      const mine = await analyse(
        symbol, d, pair.levels, spec.tickSize, spec.tickValue,
        un
          ? { ...grid, sls: [pick.sl], tp1s: [pick.tp1], tp2s: [], kinds: ["fixed"], singleExit: true, trailFromTp1: undefined }
          : { ...grid, sls: [pick.sl], tp1s: [pick.tp1], tp2s: pick.tp2 ? [pick.tp2] : [], ...(pick.trail ? { trailFromTp1: pick.trail / pick.tp1 } : {}) },
        { ...settings, minTrades: 1 }, () => {}, { events, currencies }
      );
      // `unconstrained` has to come from the search, not from this one-config
      // run. The per-pair drawdown cap drops every configuration above it,
      // but a run holding a single configuration finds none left and falls
      // back to the unfiltered list — so the trader's own setting is reported
      // whatever its drawdown, while the alternatives beside it are only the
      // best under the cap. Taking `unconstrained` from `mine` then echoed
      // that same setting, and the one field meant to show what the cap hides
      // showed nothing: on 6E it hid a configuration worth twice as much.
      r = { ...mine, byOffset: full.byOffset, bySl: full.bySl, byTp: full.byTp, byExit: full.byExit, byTrail: full.byTrail, tested: full.tested,
        unconstrained: full.unconstrained,
        top: [mine.top[0], ...full.top.filter((x) => x.key !== mine.top[0].key).slice(0, ALTERNATIVES)] };
    }
    const c = r.top[0];
    console.log(
      `${symbol} ${new Date(d.from).toISOString().slice(0, 10)} → ${new Date(d.to).toISOString().slice(0, 10)} · ${c.n} trades · ${(c.pnl / 12).toFixed(0)} $/mois · DD ${(c.propDD ?? 0).toFixed(0)}`
    );
    out.push({ symbol, zones: pair.levels, result: r });
  }
  // OUT=/chemin/essai.json writes the run elsewhere, to compare a variant
  // without losing the results the journal reads.
  const journal = path.join(process.cwd(), "prisma", "databento-results.json");
  const file = process.env.OUT ?? journal;
  if (only) {
    // The other pairs as they were, in the file's order. A variant run on one
    // pair takes them from the journal's own results, so that OUT= need not
    // point at a file that already exists.
    const from = existsSync(file) ? file : journal;
    const kept = JSON.parse(readFileSync(from, "utf8")) as { symbol: string }[];
    const merged = kept.map((e) => out.find((x) => x.symbol === e.symbol) ?? e);
    for (const x of out) if (!merged.some((e) => e.symbol === x.symbol)) merged.push(x);
    writeFileSync(file, JSON.stringify(merged));
  } else writeFileSync(file, JSON.stringify(out));
  console.log(`${file} : ${(readFileSync(file).length / 1024).toFixed(0)} Ko`);
  carnet(file);
})();

/**
 * What the account would have lived, all the pairs together.
 *
 * Each pair is measured on its own by the search, and a pair's drawdown says
 * nothing about the account's: they draw on different days, so the sum is
 * three to six times what the book actually loses. The two limits that can
 * fail the account are the 2,000 trailed at the close and the trader's 500 a
 * day, and both are properties of the book — so they are read here, off the
 * pairs the file ends up holding, and not pair by pair.
 *
 * Read on the retained configuration of each pair (`top[0]`), at the lots the
 * run used, net of the round trip. A day's profit is credited to the session
 * the trade opened in, as `sessionDay` counts them.
 */
function carnet(file: string) {
  const pairs = JSON.parse(readFileSync(file, "utf8")) as {
    symbol: string;
    result: { tickValue: number; settings?: { lots?: number }; top: { trades: number[][] }[] };
  }[];
  /*
    Les trades des sept paires, remis dans l'ordre du temps.

    Ce calcul comptait 2 lots sur chaque paire sans jamais regarder combien de
    contrats étaient ouverts EN MÊME TEMPS : sept paires à 2 lots font jusqu'à
    quatorze contrats, là où le compte en autorise MAX_CONTRATS. Les jours où
    plusieurs paires tradaient ensemble, le carnet publié comptait donc des
    contrats que le trader n'aurait pas pu prendre.

    La règle existait déjà dans l'app (`src/lib/planSize.ts`) ; elle n'était
    pas appliquée ici.
  */
  type Ligne = { de: number; a: number; ticks: number; vt: number; frais: number; lots: number };
  const lignes: Ligne[] = [];
  for (const p of pairs) {
    const t = p.result.top[0];
    if (!t?.trades?.length) continue;
    const lots = p.result.settings?.lots ?? 2;
    for (const tr of t.trades) {
      lignes.push({
        de: tr[0] * 60000,
        // La sortie, pour savoir jusqu'à quand les contrats sont pris. Un
        // trade sans sortie lisible occupe au moins sa minute d'entrée.
        a: Math.max(tr[2] ?? tr[0], tr[0]) * 60000,
        ticks: tr[1],
        vt: p.result.tickValue,
        frais: feeRoundTrip(ACCOUNT.fees, p.symbol),
        lots,
      });
    }
  }
  lignes.sort((a, b) => a.de - b.de);

  const parJour = new Map<number, number>();
  let trades = 0;
  let refuses = 0;
  let reduits = 0;
  /** Les positions encore ouvertes à l'instant courant : leur fin et leurs lots. */
  const ouvertes: { a: number; lots: number }[] = [];
  for (const l of lignes) {
    // On libère ce qui est sorti avant ce remplissage.
    for (let i = ouvertes.length - 1; i >= 0; i--) if (ouvertes[i].a <= l.de) ouvertes.splice(i, 1);
    const pris = ouvertes.reduce((a, x) => a + x.lots, 0);
    const libres = MAX_CONTRATS - pris;
    if (libres <= 0) {
      refuses++;
      continue;
    }
    const lots = Math.min(l.lots, libres);
    if (lots < l.lots) reduits++;
    ouvertes.push({ a: l.a, lots });
    const jour = sessionDay(l.de);
    parJour.set(jour, (parJour.get(jour) ?? 0) + (l.ticks * l.vt * lots - l.frais * lots));
    trades++;
  }
  if (refuses || reduits) {
    console.log(
      `\nPlafond de ${MAX_CONTRATS} contrats : ${refuses} trade(s) refusé(s), ${reduits} réduit(s) — ` +
        `le carnet comptait jusqu'à ${pairs.length * 2} contrats simultanés.`
    );
  }
  if (!parJour.size) return;
  // The drawdown as the firm reads it: on the balance at each session's close,
  // never inside the day.
  let eq = 0;
  let haut = 0;
  let dd = 0;
  let pire = 0;
  let depasses = 0;
  for (const jour of [...parJour.keys()].sort((a, b) => a - b)) {
    const p = parJour.get(jour)!;
    if (p < pire) pire = p;
    if (ACCOUNT.dailyStop !== null && p < -ACCOUNT.dailyStop) depasses++;
    eq += p;
    haut = Math.max(haut, eq);
    dd = Math.max(dd, haut - eq);
  }
  // Over the calendar the run covers, not the days it traded: a book that
  // trades 190 days out of a year still earns over twelve months.
  const jours = [...parJour.keys()];
  const mois = Math.max(1, (Math.max(...jours) - Math.min(...jours) + 1) / 30.44);
  const limite = ACCOUNT.ddLimit ?? 0;
  const jourMax = ACCOUNT.dailyStop ?? 0;
  const marque = (v: number, max: number) => (max && v > max ? " ✗ DÉPASSÉ" : max ? ` (sur ${max})` : "");
  console.log(
    `\nCarnet · ${pairs.length} paires · ${trades} trades · ${(eq / mois).toFixed(0)} $/mois net\n` +
      `  drawdown EOD ${dd.toFixed(0)} $${marque(dd, limite)}\n` +
      `  pire journée ${pire.toFixed(0)} $${marque(-pire, jourMax)}` +
      (depasses ? `, ${depasses} journée${depasses > 1 ? "s" : ""} sous la limite du jour` : "")
  );
}

/** A slice of bars, from one instant to another. */
function fenetre(d: Dataset, de: number, a: number): Dataset {
  let i0 = 0;
  let i1 = d.n - 1;
  while (i0 < d.n && d.t[i0] < de) i0++;
  while (i1 > 0 && d.t[i1] > a) i1--;
  return { ...d, t: d.t.slice(i0, i1 + 1), o: d.o.slice(i0, i1 + 1), h: d.h.slice(i0, i1 + 1), l: d.l.slice(i0, i1 + 1), c: d.c.slice(i0, i1 + 1), n: Math.max(0, i1 - i0 + 1), from: d.t[i0], to: d.t[i1] };
}
