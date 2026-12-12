/**
 * Une ligne candidate vaut-elle quelque chose, et à quel tick exactement ?
 *
 *   NIVEAU=1.096 npx tsx scripts/essai-ligne.ts
 *   NIVEAU=1.096 SYMBOL=6E BANDE=10 npx tsx scripts/essai-ligne.ts
 *   NIVEAU=1.096 COUPE=2025-01-01 npx tsx scripts/essai-ligne.ts
 *
 * Trois choses, et la troisième est la seule qui décide :
 *
 *   1. LA LIGNE AU PRIX DONNÉ : trades, gagnants, dollars, drawdown.
 *   2. LE BALAYAGE, la ligne déplacée tick par tick dans une bande autour du
 *      prix donné. Mesuré le 20.11.2026 sur les zones du trader, **environ
 *      deux tiers du résultat affiché vient du tick exact**, qui n'est pas
 *      défini par sa méthode — il trace une bande d'une vingtaine de ticks.
 *      Une ligne qui ne gagne qu'à son tick ne vaut donc rien : c'est du
 *      hasard qu'on ne saura pas reproduire à la main.
 *   3. LA COUPE EN DEUX. Une ligne se trace EN REGARDANT le passé, donc la
 *      mesurer sur ce même passé ne dit que « tu as bien repéré les
 *      retournements que tu regardais ». La période est coupée en deux : la
 *      première moitié est celle qu'il a pu regarder, la seconde est le seul
 *      chiffre auquel croire.
 *
 * « SKIP » n'est pas une opinion : la ligne est écartée si elle perd sur la
 * seconde moitié, ou si elle ne tient pas sur la bande — les deux cas où le
 * chiffre du prix donné est un accident.
 *
 * Mesure la ligne SEULE, et pas ajoutée aux autres : ce qu'on veut savoir est
 * ce qu'elle apporte, pas ce que le carnet devient. L'effet sur le carnet se
 * mesure après, quand la ligne a été retenue.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, trailingDrawdown, type Grid, type Settings } from "@/lib/databento/engine";
import type { Dataset } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { LOTS_BASE, LOTS_PAR_PAIRE } from "@/lib/planSize";
import { PAIRS, paire, fraisParDefaut } from "./pairs-table";

const FRAIS: Record<string, number> = { "6A": 3.22, "6S": 3.22, MES: 1.24, "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12, ZC: 4.12 };

const SYMBOL = (process.env.SYMBOL ?? "6E").toUpperCase();
const NIVEAU = Number(process.env.NIVEAU ?? 0);
/** La demi-largeur du balayage, en ticks. 10 de chaque côté = la bande tracée. */
/**
 * La bande de test autour de la ligne, en ticks. Par défaut, 10 % du range
 * médian d'une journée sur la période mesurée (règle du trader, 11.12.2026) :
 * une bande fixe de 10 ticks valait 3 % d'une journée de MES et 17 % d'une
 * journée de ZW, trop facile pour l'un, trop dure pour l'autre. 10 % est ce que
 * 10 ticks valent sur 6E, où la bande avait été réglée. BANDE=10 pour l'ancienne.
 */
const BANDE_ENV = process.env.BANDE;
const PART_BANDE = Number(process.env.PART_BANDE ?? 0.1);
/** La source des barres. Par défaut celle de la table des paires. */
const SRC = process.env.SRC ?? "";
/** Où couper entre « ce qu'il a pu regarder » et « le vrai chiffre ». */
const COUPE = process.env.COUPE ?? "";
/**
 * Inverse les deux moitiés : c'est la PREMIÈRE qui juge.
 *
 * Pour une ligne tracée sur les rebonds RÉCENTS, la période inconnue est le
 * passé lointain, pas le futur. Juger la seconde moitié reviendrait alors à
 * mesurer sur ce qu'il vient de regarder. Le test à l'envers dans le temps est
 * un vrai hors échantillon : ces passages-là, il ne les a pas vus en traçant.
 */
const INVERSE = process.env.INVERSE === "1";
/**
 * La fenêtre regardée, si on ne veut pas tout le fichier.
 *
 * `DEPUIS=2025-12-10` limite la mesure aux douze derniers mois : c'est la
 * période que le trader a sous les yeux quand il trace, donc celle dont il veut
 * le chiffre — en sachant que la coupe interne reste alors le seul garde-fou
 * contre le cercle « tracé puis mesuré sur la même chose ».
 */
const DEPUIS = process.env.DEPUIS ?? "";
/** Le minimum de trades gagnants pour garder une ligne, en % (règle du trader, 11.12.2026). */
const MIN_GAGNANTS = Number(process.env.MIN_GAGNANTS ?? 70);
const JUSQUA = process.env.JUSQUA ?? "";

if (!(NIVEAU > 0)) {
  console.error(`Il faut un niveau.\n\n  NIVEAU=1.096 npx tsx scripts/essai-ligne.ts\n\nOptions : SYMBOL (6E), BANDE (ticks ; par défaut 10 % du range médian d'un jour), PART_BANDE (0.1), SRC (source des barres), COUPE (AAAA-MM-JJ).`);
  process.exit(1);
}

/** Une tranche de barres, pour mesurer une moitié de période. */
function tranche(d: Dataset, de: number, a: number): Dataset {
  let i0 = 0;
  let i1 = d.n - 1;
  while (i0 < d.n && d.t[i0] < de) i0++;
  while (i1 > 0 && d.t[i1] > a) i1--;
  const n = Math.max(0, i1 - i0 + 1);
  return { ...d, t: d.t.slice(i0, i1 + 1), o: d.o.slice(i0, i1 + 1), h: d.h.slice(i0, i1 + 1), l: d.l.slice(i0, i1 + 1), c: d.c.slice(i0, i1 + 1), n, from: d.t[i0], to: d.t[i1] };
}

(async () => {
  const pair = paire(SYMBOL);
  const spec = CONTRACTS[SYMBOL];
  if (!pair || !spec) throw new Error(`paire inconnue : ${SYMBOL}`);
  /* Les lots au plus (LOTS, ceux du tableau des marchés), réduits pour que le SL ne risque pas plus de 500 $. */
  const lots = Math.max(1, Math.min(Number(process.env.LOTS ?? 0) || (LOTS_PAR_PAIRE[SYMBOL] ?? LOTS_BASE), Math.floor(500 / (pair.pick.sl * spec.tickValue))));
  const frais = (FRAIS[SYMBOL] ?? fraisParDefaut(SYMBOL)) * 2 * lots;
  const brut = bars(SYMBOL, SRC || pair.source);
  const tout =
    DEPUIS || JUSQUA
      ? tranche(brut, DEPUIS ? Date.parse(`${DEPUIS}T00:00:00Z`) : brut.from, JUSQUA ? Date.parse(`${JUSQUA}T23:59:00Z`) : brut.to)
      : brut;
  if (tout.n < 100) throw new Error(`pas de barres dans la fenêtre (le fichier va du ${new Date(brut.from).toISOString().slice(0, 10)} au ${new Date(brut.to).toISOString().slice(0, 10)})`);
  const BANDE = BANDE_ENV ? Number(BANDE_ENV) : bandeVolatilite(tout, spec.tickSize, PART_BANDE);
  if (!BANDE_ENV) console.log(`Bande : ±${BANDE} ticks, ${Math.round(PART_BANDE * 100)} % du range médian d'une journée sur la période.`);
  const dev = newsCurrencies(SYMBOL);
  const events = await getHighImpactBetween(new Date(tout.from - 864e5), new Date(tout.to + 864e5), dev);
  if (!events) throw new Error("calendrier illisible");

  const settings: Settings = {
    lots, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
    rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
    flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
  };
  /* Un seul lot (tableau des marchés : SI, ZN, ZT, ZF, TN) : il ne se coupe pas en deux, une seule sortie au TP1. */
  const grille = (niveau: number): Grid => lots === 1 ? {
    offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1], tp2s: [], acts: [], dists: [],
    kinds: ["fixed"], singleExit: true, newsModes: ["all"],
  } : ({
    offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1],
    tp2s: pair.pick.tp2 ? [pair.pick.tp2] : [], acts: [], dists: [],
    kinds: ["tp1trail"], newsModes: ["all"],
    // Le runner comme le plan le gère : à la distance du TP1, ou posé à l'entrée (ZW, `pick.trail` plus large que le TP2).
    trailFromTp1: (pair.pick.trail ?? pair.pick.tp1) / pair.pick.tp1,
    ...(niveau ? {} : {}),
  });

  /**
   * Ce qu'une position de la ligne donne, éventuellement sur une moitié de ses
   * PASSAGES plutôt que sur une moitié du calendrier.
   *
   * POURQUOI CETTE SECONDE COUPE EXISTE. Couper par dates ne marche que si le
   * prix revient sur la ligne après la coupe. Pour une ligne basse tracée sur
   * 2023-2024, le prix est remonté et n'y est jamais retourné : la moitié
   * « jugée » est VIDE, et un script qui rend alors « 0 trade, 0 $ » laisse
   * croire à un résultat là où il n'y a pas de mesure.
   *
   * Couper par passages juge la ligne sur la seconde moitié de ses propres
   * visites. C'est plus faible qu'un vrai hors échantillon — le trader a vu
   * toutes ces visites en traçant — mais ça répond à une question réelle : la
   * ligne se tient-elle d'une occurrence à l'autre, ou tout vient-il d'une
   * poignée de passages ?
   */
  /** Les chiffres d'une liste de trades. `moitie` ne sert qu'au comptage des mois. */
  const chiffrer = (tr: number[][], d: Dataset, moitie: "tout" | "premiere" | "seconde") => {
    const net = tr.reduce((s, x) => s + (x[1] * spec.tickValue * lots - frais), 0);
    /*
      Les mois comptés sur la durée que les trades COUVRENT, et non sur celle
      du fichier, dès qu'on prend une moitié des passages : rapporter six mois
      de trades à trois ans de calendrier diviserait le résultat par six sans
      que rien ne le dise.
    */
    const de = moitie === "tout" ? d.from : (tr.length ? tr[0][0] * 60000 : d.from);
    const a2 = moitie === "tout" ? d.to : (tr.length ? tr[tr.length - 1][2] * 60000 : d.to);
    const ans = Math.max(1 / 12, (a2 - de) / (365 * 864e5));
    const dd = trailingDrawdown(
      tr.map((x) => ({ start: x[0], end: x[2], final: x[1] * spec.tickValue * lots - frais, mfe: x[3] * spec.tickValue * lots, mae: x[4] * spec.tickValue * lots, give: x[5] * spec.tickValue * lots })),
      2000,
      "eod"
    ).dd;
    return { n: tr.length, gagnants: tr.filter((x) => x[1] > 0).length, net, mois: net / (12 * ans), dd };
  };

  /**
   * Une simulation, et les trois lectures qu'on en tire.
   *
   * UNE SEULE simulation pour les trois : en mode passages, la moitié jugée se
   * découpe dans la même liste de trades. Les relancer séparément doublerait un
   * calcul qui porte sur un million de barres, pour le même résultat.
   */
  const mesurer = async (d: Dataset, niveau: number) => {
    const r = await analyse(SYMBOL, d, [niveau], spec.tickSize, spec.tickValue, grille(niveau), settings, () => {}, { events, currencies: dev });
    const ordre = [...(r.top[0]?.trades ?? [])].sort((x, y) => x[0] - y[0]);
    const m = Math.floor(ordre.length / 2);
    return {
      ordre,
      tout: chiffrer(ordre, d, "tout"),
      premiere: chiffrer(ordre.slice(0, m), d, "premiere"),
      seconde: chiffrer(ordre.slice(m), d, "seconde"),
    };
  };

  const parPassages = COUPE === "passages";
  const coupeMs = parPassages || !COUPE ? tout.from + (tout.to - tout.from) / 2 : Date.parse(`${COUPE}T00:00:00Z`);
  const h1 = tranche(tout, tout.from, coupeMs - 1);
  const h2 = tranche(tout, coupeMs, tout.to);
  const jj = (t: number) => new Date(t).toISOString().slice(0, 10);

  console.log(`\n=== ${SYMBOL} · ligne ${NIVEAU} · réglage du plan (SL ${pair.pick.sl} / TP1 ${pair.pick.tp1}${pair.pick.tp2 ? ` / TP2 ${pair.pick.tp2}` : ""}) · ${lots} lots ===`);
  console.log(`barres : ${jj(tout.from)} → ${jj(tout.to)}`);
  console.log(
    parPassages
      ? `coupe  : par PASSAGES de la ligne — la seconde moitié de ses visites est la moitié JUGÉE\n`
      : INVERSE
        ? `coupe  : par dates, À L'ENVERS — regardée ${jj(h2.from)} → ${jj(h2.to)} · JUGÉE ${jj(h1.from)} → ${jj(h1.to)}\n`
        : `coupe  : par dates — regardée ${jj(h1.from)} → ${jj(h1.to)} · JUGÉE ${jj(h2.from)} → ${jj(h2.to)}\n`
  );

  const plein = await mesurer(tout, NIVEAU);
  const total = plein.tout;
  /* `a` est la moitié regardée, `b` celle qui juge — INVERSE échange les deux. */
  const m1 = parPassages ? plein.premiere : (await mesurer(h1, NIVEAU)).tout;
  const m2 = parPassages ? plein.seconde : (await mesurer(h2, NIVEAU)).tout;
  const a = INVERSE ? m2 : m1;
  const b = INVERSE ? m1 : m2;
  console.log("période          │ trades │ gagnants │    total │  $/mois │ drawdown");
  console.log("─────────────────┼────────┼──────────┼──────────┼─────────┼─────────");
  const ligne = (nom: string, x: ReturnType<typeof chiffrer>) =>
    console.log(
      `${nom.padEnd(16)} │ ${String(x.n).padStart(6)} │ ${(x.n ? `${Math.round((100 * x.gagnants) / x.n)}` : "—").padStart(7)} % │ ${x.net.toFixed(0).padStart(7)} $ │ ${x.mois.toFixed(0).padStart(6)} │ ${x.dd.toFixed(0).padStart(6)} $`
    );
  ligne("tout", total);
  ligne("regardée", a);
  ligne("JUGÉE", b);

  /*
    La FORCE DU REBOND (idée du trader, 11.12.2026) : après le remplissage, jusqu'où
    le prix repart dans le sens du trade, quelle que soit la sortie. Une zone où
    le prix rebondit brutalement est plus sûre qu'une zone où il hésite. Mesuré
    à 15 et 60 minutes, en ticks et en part du range médian d'une journée, avec
    la part des trades qui atteignent la distance du TP1 en 15 minutes ou moins.
  */
  const rebond = forceRebond(tout, plein.ordre, spec.tickSize, pair.offset ?? 1);
  if (rebond.n) {
    const jour = rangeMedian(tout, spec.tickSize);
    const pc = (x: number) => `${Math.round((100 * x) / jour)} % du jour`;
    console.log(
      `\nRebond (médiane de ${rebond.n} trades) : ${rebond.m15.toFixed(0)} ticks en 15 min (${pc(rebond.m15)}), ${rebond.m60.toFixed(0)} en 60 min (${pc(rebond.m60)}) · ` +
        `TP1 (${pair.pick.tp1} ticks) atteint en 15 min : ${rebond.rapides(pair.pick.tp1)}/${rebond.n}`
    );
  }

  console.log(`\nBalayage : la ligne déplacée de −${BANDE} à +${BANDE} ticks (1 tick = ${spec.tickSize})\n`);
  console.log("  écart │     prix │ trades │  $/mois │ dont JUGÉE │ gagnants");
  console.log("  ──────┼──────────┼────────┼─────────┼────────────┼─────────");
  const bande: { ecart: number; prix: number; mois: number; moisJuge: number; n: number; part: number }[] = [];
  for (let k = -BANDE; k <= BANDE; k++) {
    const prix = Number((NIVEAU + k * spec.tickSize).toFixed(8));
    const p = await mesurer(tout, prix);
    const x = p.tout;
    const y = parPassages
      ? (INVERSE ? p.premiere : p.seconde)
      : (await mesurer(INVERSE ? h1 : h2, prix)).tout;
    bande.push({ ecart: k, prix, mois: x.mois, moisJuge: y.mois, n: x.n, part: x.n ? (100 * x.gagnants) / x.n : 0 });
    console.log(
      `  ${(k >= 0 ? `+${k}` : `${k}`).padStart(5)} │ ${prix.toFixed(5).padStart(8)} │ ${String(x.n).padStart(6)} │ ${x.mois.toFixed(0).padStart(6)} │ ${y.mois.toFixed(0).padStart(10)} │ ${(x.n ? `${Math.round((100 * x.gagnants) / x.n)}` : "—").padStart(6)} %${k === 0 ? "   ← ton prix" : ""}`
    );
  }

  /*
    L'optimum ROBUSTE : le centre des cinq ticks voisins qui gagnent le plus en
    MOYENNE, et pas le meilleur tick. Le meilleur tick d'une bande de 21 est à
    peu près ce que le hasard donne, et il ne se repose pas à la main.
  */
  let meilleur = { centre: NIVEAU, ecart: 0, moyenne: -Infinity };
  for (let i = 2; i < bande.length - 2; i++) {
    const m = (bande[i - 2].mois + bande[i - 1].mois + bande[i].mois + bande[i + 1].mois + bande[i + 2].mois) / 5;
    if (m > meilleur.moyenne) meilleur = { centre: bande[i].prix, ecart: bande[i].ecart, moyenne: m };
  }
  const moyenneBande = bande.reduce((s, x) => s + x.mois, 0) / bande.length;
  const positifs = bande.filter((x) => x.mois > 0).length;
  const positifsJuges = bande.filter((x) => x.moisJuge > 0).length;

  console.log(`\nLa bande entière : ${moyenneBande.toFixed(0)} $/mois en moyenne · ${positifs}/${bande.length} positions gagnantes · ${positifsJuges}/${bande.length} gagnantes sur la moitié JUGÉE`);
  console.log(`Optimum robuste : ${meilleur.centre.toFixed(5)} (${meilleur.ecart >= 0 ? "+" : ""}${meilleur.ecart} ticks), ${meilleur.moyenne.toFixed(0)} $/mois en moyenne sur ses 5 ticks`);

  /*
    Le verdict, selon la méthode du trader (doc, §3, « La méthode de l'outil »,
    11.12.2026). Sur une fenêtre de douze mois au plus (DEPUIS), ce sont ses
    règles : au moins 5 trades, la ligne gagne sur la période, la bande tient
    (60 % des positions à ±BANDE gagnantes), et AU MOINS 70 % DE GAGNANTS.
    Pas de moitié jugée : sur douze mois une ligne a 5 à 20 trades, et en
    exiger 8 sur une moitié écarte tout.

    Sur une période plus longue, l'ancien verdict : du volume et un gain sur la
    moitié jugée, une bande qui tient, et les 70 % en plus.
  */
  const douzeMois = !!DEPUIS && tout.to - tout.from <= 400 * 864e5;
  const part = total.n ? (100 * total.gagnants) / total.n : 0;
  const raisons: string[] = [];
  if (douzeMois) {
    if (total.n < Number(process.env.MIN_TRADES ?? 5)) raisons.push(`seulement ${total.n} trades sur la période : rien à conclure`);
    if (total.mois <= 0) raisons.push(`perd sur la période (${total.mois.toFixed(0)} $/mois)`);
    if (positifs < bande.length * 0.6) raisons.push(`ne tient pas sur la bande : ${positifs}/${bande.length} positions gagnantes`);
  } else {
    if (b.n < 8) raisons.push(`seulement ${b.n} trades sur la moitié jugée : rien à conclure`);
    if (b.mois <= 0) raisons.push(`perd sur la moitié jugée (${b.mois.toFixed(0)} $/mois)`);
    if (positifsJuges < bande.length * 0.6) raisons.push(`ne tient pas sur la bande : ${positifsJuges}/${bande.length} positions gagnantes sur la moitié jugée`);
  }
  if (moyenneBande <= 0) raisons.push(`la bande entière perd (${moyenneBande.toFixed(0)} $/mois) : le prix exact fait tout`);
  if (part < MIN_GAGNANTS) raisons.push(`${part.toFixed(0)} % de gagnants, sous les ${MIN_GAGNANTS} % de la règle`);

  console.log(
    raisons.length
      ? `\n✗ SKIP — ${raisons.join(" ; ")}.`
      : `\n✓ ZONE VALIDE — ${douzeMois ? `${total.mois.toFixed(0)} $/mois, ${part.toFixed(0)} % de gagnants, ${positifs}` : `${b.mois.toFixed(0)} $/mois sur la moitié jugée, ${positifsJuges}`}/${bande.length} positions de la bande gagnantes. Prix à tracer : ${meilleur.centre.toFixed(5)}.`
  );  // Pour `methode-marche.ts` : le verdict en une ligne lisible par programme.
  console.log(`JSON ${JSON.stringify({ niveau: NIVEAU, valide: !raisons.length, prix: meilleur.centre, n: total.n, part, mois: total.mois, dd: total.dd, bande: `${positifs}/${bande.length}`, lots, raisons })}`);

})();

/** 10 % (PART_BANDE) du range médian d'une journée (jour UTC), en ticks, 3 au moins. */
function bandeVolatilite(d: Dataset, tick: number, part: number): number {
  return Math.max(3, Math.round(part * rangeMedian(d, tick)));
}

/** Le range médian d'une journée (jour UTC), en ticks. */
function rangeMedian(d: Dataset, tick: number): number {
  const jours = new Map<string, [number, number]>();
  for (let i = 0; i < d.n; i++) {
    const j = new Date(d.t[i]).toISOString().slice(0, 10);
    const r = jours.get(j);
    if (!r) jours.set(j, [d.h[i], d.l[i]]);
    else { if (d.h[i] > r[0]) r[0] = d.h[i]; if (d.l[i] < r[1]) r[1] = d.l[i]; }
  }
  const ranges = [...jours.values()].map(([h, l]) => (h - l) / tick).sort((a, b) => a - b);
  return ranges[Math.floor(ranges.length / 2)];
}

/**
 * Après chaque remplissage (trade = [minute, ticks, fin, mfe, mae, give, zone,
 * sens, …]), le meilleur mouvement dans le sens du trade à 15 et 60 minutes,
 * depuis l'entrée (la zone ± offset tick), en ticks. Médianes.
 */
function forceRebond(d: Dataset, trades: number[][], tick: number, offset: number) {
  const a15: number[] = [];
  const a60: number[] = [];
  const t15: number[] = [];
  for (const x of trades) {
    const t0 = x[0] * 60000;
    const dir = x[7];
    const entree = x[6] + dir * offset * tick;
    let lo = 0, hi = d.n;
    while (lo < hi) { const m = (lo + hi) >> 1; if (d.t[m] < t0) lo = m + 1; else hi = m; }
    let b15 = 0, b60 = 0;
    for (let i = lo; i < d.n && d.t[i] < t0 + 60 * 60000; i++) {
      const v = dir === 1 ? (d.h[i] - entree) / tick : (entree - d.l[i]) / tick;
      if (v > b60) b60 = v;
      if (d.t[i] < t0 + 15 * 60000 && v > b15) b15 = v;
    }
    a15.push(b15); a60.push(b60); t15.push(b15);
  }
  const med = (v: number[]) => { const s = [...v].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  return { n: trades.length, m15: med(a15), m60: med(a60), rapides: (tp1: number) => t15.filter((v) => v >= tp1).length };
}
