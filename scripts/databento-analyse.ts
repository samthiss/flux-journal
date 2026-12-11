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
const FX_TP1 = [5, 10, 15, 20, 30];
const GRAIN_TP1 = [5, 10, 15, 20, 30, 40];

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
 * would not be the same account. 6A is the first pair whose only file is
 * longer than the year (2026-12-11).
 */
const PAIRS: Record<string, { source: string; levels: number[]; excludeHours: number[]; tp1s: number[]; pick?: { sl: number; tp1: number; tp2?: number; trail?: number }; offset?: number; window?: [string, string] }> = {
  // Set by the trader: 6B only in London's session, 2h–8h — after it, the
  // American session runs the pound through its levels and only 5-tick
  // targets held. On the morning alone a 25-tick stop and a TP1 of 20 make
  // five times as much a trade, on half as many, for a lower drawdown.
  // TP1 18 rather than 20 (2026-11-16): since July price often stopped at
  // 17–19 ticks; 18 gives up 18 a month on the year and does better since.
  // 1.3045 dropped 01.12 at the trader's word. One trade in the year, on
  // 21.11.25 — the first week of the data — for +300 $, and price never came
  // back near it until this week. Keeping it cost nothing and earned 25 a
  // month; it goes because he does not want to trade it, which is reason
  // enough for a line he draws himself.
  //
  // 1.3262 added the same day, and it is the best line found all year:
  // +120 $/month on twelve trades spread over December, March, April, June,
  // September and October, and the pair's drawdown FALLS, 588 → 463.
  // The profitable band is narrow — 1.3260 to 1.3276, sixteen ticks, with
  // losses on both sides: 1.3254 is already −15 a month and 1.3284 is −121
  // for 1106 of drawdown. 1.3274 earns more (+138) but costs 162 of drawdown
  // and sits four ticks from the cliff. 1.3262 has the best gain of the
  // low-drawdown group and four ticks of room beneath it.
  // The numbers jump tick to tick inside the band (+120, +94, +70, +107), so
  // part of the gap between 1.3262 and 1.3274 is luck. The band itself is
  // not: sixteen profitable ticks ringed by losses describes a real level.
  "6B": { source: "GLBX-20261113-578Q94WBNM/6b_front_1m.csv", levels: [1.3189, 1.3262, 1.3335, 1.343, 1.3478, 1.3652, 1.3862], excludeHours: [8, 9, 10, 11, 12, 13], tp1s: FX_TP1, pick: { sl: 25, tp1: 18, tp2: 75 } },
  // A 25-tick stop and a TP1 of 30 (2026-11-26), where a 12-tick stop and a
  // TP1 of 15 stood: 1,173 a month against 613, and the pair's drawdown down
  // from 1,350 to 1,075. The 12-tick stop was inside the euro's own noise —
  // thirty of its ninety-three trades were stopped, twenty-three of them
  // after going into profit first, and nothing moves behind the position
  // until TP1 pays, so a trade that reached +9 and turned round gave all of
  // it back. Not a fitted peak: the whole of sl 20–30 × TP1 20–30 makes 881
  // to 1,173 a month, both halves of the year improve, and the same widening
  // does nothing on 6B, 6N or 6C and hurts 6J — the euro alone was mis-set.
  // The older note, kept because it says what was true: a TP1 of 15 did win
  // three trades in five where 15's neighbours won under one in two. That
  // held the stop still; it is the pair the stop and the target make.
  //
  // 1.11985 → 1.1202 (2026-11-26), after the wider stop moved where the lines
  // belong: +606 on the year, a trade more, the drawdown unmoved, and the
  // year's second half carries all of it. The other seven measured better
  // where they are, two of them markedly so — moving 1.16595 or 1.1683 takes
  // the pair's drawdown to 1,300 and 1,138 for nothing. Read the sweep in the
  // book and not level by level: on its own 1.1597 promised 1,587 more and
  // costs 356 once the others are there, because the one-trade-a-day cap
  // makes a level that looks better steal sessions from a neighbour that did
  // better with them. 1.1202 sits on a plateau (1.1202 to 1.12035 all within
  // 75 of each other), unlike the old 1.11985, which was a one-tick peak
  // under the old stop. Not between 1.1200 and 1.1201: −270 there.
  // 1.097 and 1.0872 added 10.12.2026, from the trader's reading of the lower
  // range, and they are the FIRST lines measured on three years of data rather
  // than one (`scripts/databento-fetch.ts`). The eight lines above span only
  // 555 ticks, all of it 2025-2026 territory: in 2023-2024, when 6E lived
  // between 1.034 and 1.125, they produced six trades in a year.
  //
  // Over three years the two together add 68 trades and +73 $/month, and they
  // take the pair's drawdown DOWN from 6657 to 4806 — they trade precisely the
  // stretch where the eight had nothing, so they fill the long flat the old
  // book sat through. Over the plan's own year they add nothing at all: the
  // price never came back down there.
  //
  // They are NOT equally good, and only one of them was argued from data.
  // 1.0872 earns +69 $/month on 44 trades over three years, median trade
  // +137 $, still +51 without its best — but shows NO structural edge on the
  // touch test (+0.35 σ, no plateau). 1.097 is the mirror image: the strongest
  // touch result ever measured here (67.6 % against 52.7 % at its
  // neighbourhood, +2.96 σ, a 17-tick plateau) and yet +4 $/month, because
  // half its touches fall outside the plan's hours and a 63 % bounce rate is
  // arithmetically break-even against TP1 30 on one lot and a 25-tick stop on
  // two. It is in the plan on the trader's call, with that measured.
  //
  // CUT TO THREE LINES (2026-12-11), on four years the lines were not drawn on.
  // The ten above were judged one by one on 2022-01 → 2025-11, a stretch the
  // trader never looked at while drawing (scripts/essai-ligne.ts, COUPE=2025-11-13
  // INVERSE=1, on 6E-ohlcv-1m-2022-01-01). The book made −131 $/month there and
  // +1,068 in 2026: 2026 was the only winning year since 2022, and 2025 lost
  // −123 a month on 9 trades a month, so the lines were touched and failed.
  // Kept: 1.13015 → 1.1303 and 1.1757 → 1.1759 (win on that stretch and on
  // 19 to 21 of the 21 prices within ±10 ticks), and 1.08175, from the
  // trader's chart of 11.12, on trial — it wins (+42 $/month, 44 trades) but
  // only 13 of 21 neighbours do. 1.0872 missed by one neighbour (12/21).
  //
  // Runner parked at the entry, as ZW, and TP2 120: +168 $/month before the
  // plan year against +124 trailed, +364 against +326 in it — small, but on
  // both sides. 2022 → today: +211 $/month, 97 trades, 60 %, drawdown 213,
  // against +149 and a drawdown of 8,002 for the ten lines.
  "6E": { source: "GLBX-20261113-ULHBVEC84B/6e_front_1m.csv", levels: [1.08175, 1.1303, 1.1759], excludeHours: [], tp1s: FX_TP1, pick: { sl: 25, tp1: 30, tp2: 120, trail: 120 } },
  // 6J dropped (2026-11-26). It made 150 a month, 4 % of the book, for 481 of
  // drawdown — on its own more than half the portfolio's 790, which falls to
  // 465 without it. 45 a trade against the book's 106, and the only pair that
  // every widening of the stop makes worse (sl 25 takes it to 106 a month, sl
  // 35 to 75). Three levels, 13 trades each: the yen reacts to them, it just
  // does not pay for the risk of being there. Its source archive and its
  // contract stay, so putting it back is one line.
  // Set for the win rate: TP1 20 wins four trades in five, where 30 wins
  // two in three for 12 a month more.
  "6N": { source: "GLBX-20261113-6B8HPAQ9AC", levels: [0.59885, 0.593, 0.57795, 0.57165, 0.57, 0.56495, 0.55965, 0.55355, 0.54915], excludeHours: [2, 7, 8], tp1s: FX_TP1, pick: { sl: 25, tp1: 20, tp2: 130 } },
  // Added 2026-11-14: levels where the year turned, the ones broken or
  // untouched since May left out. Set for the win rate: TP1 20 wins four
  // trades in five, where 30 wins a little less for 30 a month more.
  // 6A added 2026-12-11. Twelve lines from the trader's chart, judged on
  // 2022-01 → 2025-11, the years he did not look at (essai-ligne, COUPE=2025-11-13
  // INVERSE=1, on 6A-ohlcv-1m-2022-01-01). Two hold: 0.6675 → 0.66725 (+24 $/month
  // on 54 trades, 21 of 21 neighbours winning) and 0.68375 → 0.6836 (+18 on 21,
  // 15/21). 0.7127 looked best measured from 2023-11 (+32, 21/21) and loses
  // −19 once 2022 is in: it only ever won in 2026. 0.66025 is the plain trap,
  // 6 trades at 100 % on the last year and −936 over three.
  // The two together, 2022 → today: +51 $/month, 85 trades, drawdown 191. Small,
  // and taken for what it is: one trade a month more, on a pair of its own.
  // SL 25 / TP1 30 / TP2 80 trailed, the FX standard: the grid's best cells
  // disagree with each other (SL 40/TP1 25, SL 30/TP1 40), which is noise.
  // No hour excluded: not measured, 85 trades are too few to cut by hour.
  "6A": { source: "6A-ohlcv-1m-2022-01-01", window: ["2025-11-13", "2026-11-12"], levels: [0.66725, 0.6836], excludeHours: [], tp1s: FX_TP1, pick: { sl: 25, tp1: 30, tp2: 80 } },
  "6C": { source: "GLBX-20261114-XT3UQKQJN8", levels: [0.70165, 0.7078, 0.70965, 0.71235, 0.71705, 0.7196, 0.7269, 0.72975], excludeHours: [], tp1s: FX_TP1, pick: { sl: 25, tp1: 20, tp2: 55 } },
  // Added 2026-11-14: the 10-year note, calm (5–10 ticks an hour) and tied to
  // none of the other pairs. Levels where the year turned, the three losing
  // ones left out; TP1 5 on a 12-tick stop wins nearly nine trades in ten.
  ZN: { source: "GLBX-20261114-5455U3L7DB", levels: [104.203125, 104.765625, 105.859375, 106.46875, 107.4375, 108.03125, 108.828125, 109.984375, 111.4375, 112.078125], excludeHours: [], tp1s: [3, 5, 8, 10, 15, 20], pick: { sl: 12, tp1: 5, tp2: 30 } },
  // ZS overshoots its levels before it turns: the order goes seven ticks
  // beyond the level (eight, one tick early as on every pair), and only in the grains' day session —
  // 8h–14h, the hours before it kept out. Under the 15-tick approach rule
  // every stop and TP1 tried there made money, on both parts of the year.
  //
  // 1238.75 added 01.12: +64 $/month on three trades (22.07, 21.10, 30.10)
  // and not a dollar of drawdown — 450 before and after. Thirty-seven ticks
  // clear of 1229.50, so beyond the 30-tick rearm and never in its shadow.
  // The trader read a November resistance and placed it at 1236.75, which
  // with the seven-tick overshoot waits at 1238.50: a price November only
  // reached at 19h26, outside the grains' hours. Every line from 1230 to
  // 1242 was tried one at a time; 1231.50 took more trades but only 42 of
  // them were the book's — eight ticks from 1229.50, it robs its neighbour —
  // and moving 1229.50 itself cost drawdown in every variant (450 → 750
  // or 1013).
  //
  // 1238.75 MOVED UP FOUR TICKS TO 1239.75 on 10.12.2026, on the trader's
  // chart reading, and the measurement does NOT decide it: −28 $/month over
  // the plan year (548 → 520), +1154 $/month over the three weeks that
  // followed. Both rest on a handful of passes — three in the year, two in
  // the three weeks — which is exactly the case already established as not
  // judgeable per level. What the numbers do say: on the two stops of
  // 24 and 25.11 the move turns −949 $ into −162 $, because the entry rises
  // with the zone and the short fills four ticks higher.
  ZS: { source: "GLBX-20261113-JL6JCCMRCH.zip", levels: [1154.25, 1199, 1229.5, 1239.75, 1294.75, 1329.75], excludeHours: [2, 3, 4, 5, 6, 7], tp1s: GRAIN_TP1, pick: { sl: 12, tp1: 10, tp2: 45 }, offset: -7 },
  // TP1 5, TP2 80, and the runner's stop PARKED at the entry (09.12.2026).
  //
  // The 40-tick TP1 it replaces was never a target: 0 of 39 trades reached
  // it, 28 of 39 came out on the four-hour clock, and the pair carried the
  // book's worst drawdown, 1436 of a 2000 account. What fixed that was
  // bringing the stop to the entry: 23 of 39 trades then end at zero, 12 of
  // them former losses at −391 against 11 winners cut, so the money barely
  // moves while the drawdown falls to 466–532.
  //
  // Measured against it and rejected: trailing the runner instead of parking
  // the stop (−53 $/month, and it cuts the long runs the pair lives on), a
  // TP2 under 60 (−63 at 40, −171 at 20), locking a small gain instead of the
  // entry (+2 or +4 ticks, −60 to −120), a tighter stop (8 to 12, the
  // drawdown barely moves), and a single lot (half the money for more
  // drawdown). The same parked stop on the six other pairs is worth −40 a
  // month on the book: their trail already sits at the entry, since it starts
  // one TP1 behind the best price.
  ZW: { source: "GLBX-20261113-P985XH3AXW.zip", levels: [505.25, 575, 606.5, 634.5, 680.25, 710.5], excludeHours: [8], tp1s: GRAIN_TP1, pick: { sl: 15, tp1: 5, tp2: 80, trail: 80 } },
};

/** The prop firm's account, MEDIUM: 2,000 trailed at the session's close, five contracts; 500 a day, the trader's own limit (the firm's is 1,000). */
const ACCOUNT: AccountRules = {
  tiers: null, dailyStop: 500, ddLimit: 2000, ddMode: "eod", pairs: 5, safety: 30, maxContracts: 5, maxLossPerTrade: 500,
  // The round trip on one contract, by market.
  fees: { perSide: false, bySymbol: { "6A": 3.22, "6B": 3.22, "6E": 3.22, "6J": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 } },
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
    };
    const grid: Grid = {
      // One tick before the level, unless the pair is known to do better off
      // it (2026-11-15): filled whenever price touches the level, wherever
      // the order is in the queue. On the level, the year made 2,340 to 3,040
      // a month depending on the queue; one tick before, 2,510 to 2,600.
      offsets: [pair.offset ?? 1],
      // 500 at most on a stop at two lots.
      sls: [6, 8, 10, 12, 15, 20, 25, 30].filter((sl) => sl * spec.tickValue * 2 <= 500),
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
      const mine = await analyse(
        symbol, d, pair.levels, spec.tickSize, spec.tickValue,
        { ...grid, sls: [pick.sl], tp1s: [pick.tp1], tp2s: pick.tp2 ? [pick.tp2] : [], ...(pick.trail ? { trailFromTp1: pick.trail / pick.tp1 } : {}) },
        settings, () => {}, { events, currencies }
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
