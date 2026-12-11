/**
 * Le prix d'ouverture de la séance, et les zones qu'il écarte.
 *
 * Règle du plan, tenue à la main jusqu'ici : **une zone à moins de 15 ticks du
 * prix d'ouverture ne se trade pas ce jour-là**. La séance a commencé dessus,
 * il n'y a donc pas eu d'approche — et une entrée sans approche n'est pas ce
 * que le backtest a compté. C'était la case « Approche ≥ 15 ticks depuis 17h »
 * de la checklist, que l'appli disait ne pas savoir faire.
 *
 * Elle le sait maintenant : les bougies d'une minute de Yahoo remontent à cinq
 * jours, donc la première bougie après 17h Chicago est lisible pour chaque
 * paire. C'est la même source que les cotations — gratuite, sans contrat, et
 * qui peut changer sans prévenir. D'où la règle tenue partout : **pas
 * d'ouverture relevée, pas d'exclusion**. Rater une exclusion ne pose qu'un
 * ordre de plus, que le trader voit ; inventer une ouverture écarterait une
 * zone valable sans rien dire.
 */
import { prisma } from "@/lib/prisma";
import { chicagoInstant } from "@/lib/databento/clock";

/** Les symboles de Yahoo, les mêmes que pour les cotations. */
const YAHOO: Record<string, string> = {
  "6B": "6B=F",
  "6E": "6E=F",
  "6J": "6J=F",
  "6N": "6N=F",
  "6C": "6C=F",
  "6A": "6A=F",
  "6S": "6S=F",
  MES: "MES=F",
  MNQ: "MNQ=F",
  MYM: "MYM=F",
  M2K: "M2K=F",
  MGC: "MGC=F",
  MCL: "MCL=F",
  NG: "NG=F",
  ZC: "ZC=F",
  ZM: "ZM=F",
  ZL: "ZL=F",
  TN: "TN=F",
  // FDXM, FESX, FGBL : Yahoo ne cote pas ces contrats Eurex — pas de prix ici.
  ZN: "ZN=F",
  ZS: "ZS=F",
  ZW: "ZW=F",
};

/** Le début de la séance : 17h Chicago, la veille du jour de séance. */
export function debutDeSeance(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return chicagoInstant(y, m, d, 0, 0) - 7 * 3600000;
}

/** La première bougie d'une minute après l'ouverture, ou la raison de l'échec. */
async function uneOuverture(symbol: string, depuis: number): Promise<{ price: number; at: Date } | string> {
  const y = YAHOO[symbol];
  if (!y) return `pas de symbole connu pour ${symbol}`;
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(y)}?interval=1m&range=5d`, {
      // Un nom de client générique : rien du journal ni de son propriétaire ne
      // part vers une adresse extérieure.
      headers: { "User-Agent": "Mozilla/5.0 (compatible; flux-journal)", Accept: "application/json" },
      signal: AbortSignal.timeout(20000),
      cache: "no-store",
    });
    if (!r.ok) return `HTTP ${r.status}`;
    const j = (await r.json()) as {
      chart?: { result?: { timestamp?: number[]; indicators?: { quote?: { close?: (number | null)[] }[] } }[] };
    };
    const res = j.chart?.result?.[0];
    const ts = res?.timestamp ?? [];
    const cl = res?.indicators?.quote?.[0]?.close ?? [];
    for (let i = 0; i < ts.length; i++) {
      const c = cl[i];
      if (typeof c === "number" && ts[i] * 1000 >= depuis) return { price: c, at: new Date(ts[i] * 1000) };
    }
    return "aucune bougie depuis l'ouverture";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return msg.includes("timeout") || msg.includes("abort") ? "pas de réponse en 20 s" : msg.slice(0, 120);
  }
}

/**
 * L'amplitude d'une séance typique, en ticks : la médiane des trois derniers
 * mois, lue sur des barres d'une heure.
 *
 * Trois mois en barres horaires passent là où trois mois en quarts d'heure
 * sont refusés par Yahoo (422). Soixante-dix à quatre-vingts séances : assez
 * pour une médiane, et elle ne bouge pas d'un jour à l'autre.
 *
 * Sert à séparer une zone qu'une journée peut atteindre d'une zone hors de
 * portée. Null si la mesure échoue ou si l'historique est trop court : sans
 * chiffre, aucun potentiel n'est promis.
 */
async function amplitudeTypique(symbol: string, tick: number): Promise<number | null> {
  const y = YAHOO[symbol];
  if (!y) return null;
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(y)}?interval=1h&range=3mo`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; flux-journal)", Accept: "application/json" },
      signal: AbortSignal.timeout(25000),
      cache: "no-store",
    });
    if (!r.ok) return null;
    const j = (await r.json()) as {
      chart?: { result?: { timestamp?: number[]; indicators?: { quote?: { high?: (number | null)[]; low?: (number | null)[] }[] } }[] };
    };
    const res = j.chart?.result?.[0];
    const ts = res?.timestamp ?? [];
    const q = res?.indicators?.quote?.[0];
    const par = new Map<string, [number, number]>();
    for (let i = 0; i < ts.length; i++) {
      const h = q?.high?.[i];
      const l = q?.low?.[i];
      if (typeof h !== "number" || typeof l !== "number") continue;
      // +7 h décale la coupure de minuit UTC sur 17h Chicago.
      const jour = new Date((ts[i] + 7 * 3600) * 1000).toISOString().slice(0, 10);
      const a = par.get(jour);
      if (!a) par.set(jour, [h, l]);
      else {
        a[0] = Math.max(a[0], h);
        a[1] = Math.min(a[1], l);
      }
    }
    const amplitudes = [...par.values()].filter(([h, l]) => h > l).map(([h, l]) => (h - l) / tick).sort((a, b) => a - b);
    if (amplitudes.length < 20) return null;
    return Math.round(amplitudes[Math.floor(amplitudes.length / 2)]);
  } catch {
    return null;
  }
}


/**
 * Relève les ouvertures manquantes de la séance, une paire à la fois.
 *
 * Ne redemande jamais ce qui est déjà en base : l'ouverture ne bouge plus une
 * fois la séance commencée. Séquentiel, comme les cotations — une rafale
 * d'appels sur un endpoint sans contrat est le genre de chose qui fait fermer
 * la porte.
 *
 * Rend ce qui a été relevé, pour le journal du serveur.
 */
export async function releverOuvertures(symbols: string[], day: string, maintenant: number, ticks: Record<string, number> = {}): Promise<string[]> {
  const depuis = debutDeSeance(day);
  if (maintenant < depuis) return [];
  const connues = new Set((await prisma.sessionOpen.findMany({ where: { day }, select: { symbol: true } })).map((o) => o.symbol));
  const faites: string[] = [];
  for (const symbol of symbols) {
    if (connues.has(symbol)) continue;
    const r = await uneOuverture(symbol, depuis);
    // Un échec n'est pas écrit : sans ouverture, aucune zone n'est écartée, et
    // le prochain passage réessaiera. Mieux vaut une exclusion manquée qu'une
    // exclusion inventée.
    if (typeof r === "string") continue;
    const amplitude = ticks[symbol] ? await amplitudeTypique(symbol, ticks[symbol]) : null;
    await prisma.sessionOpen.create({ data: { symbol, day, price: r.price, at: r.at, rangeTicks: amplitude } });
    faites.push(`${symbol} ${r.price}${amplitude ? ` (séance typique ${amplitude} ticks)` : ""}`);
  }
  return faites;
}

/** Les ouvertures de la séance, par paire. */
export async function ouvertures(day: string): Promise<Record<string, { price: number; at: Date; rangeTicks: number | null }>> {
  const rows = await prisma.sessionOpen.findMany({ where: { day } });
  const par: Record<string, { price: number; at: Date; rangeTicks: number | null }> = {};
  for (const r of rows) par[r.symbol] = { price: r.price, at: r.at, rangeTicks: r.rangeTicks };
  return par;
}

