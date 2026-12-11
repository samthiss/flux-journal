/**
 * Tick size and tick value of the futures the journal backtests.
 *
 * CME and Eurex specifications at the time of writing, for one contract. The
 * tick size is what a price moves by; the value is what that move is worth.
 *
 * LES CONTRATS EUREX SONT EN EUROS, et rien dans ce fichier ne le dit au
 * moteur : il multiplie des ticks par `tickValue` et appelle le résultat des
 * dollars. Sur un contrat Eurex, tout chiffre de risque et de résultat est donc
 * sous-estimé du taux EUR/USD — environ 8 % à 1,08. C'est supportable pour
 * comparer des niveaux entre eux sur la même paire, et faux dès qu'on compare
 * un contrat Eurex à un contrat CME ou qu'on vérifie la règle des 500 $ par
 * trade. À convertir avant d'en tirer une décision de taille.
 *
 * ET LEURS TICKS N'ONT PAS ÉTÉ VÉRIFIÉS CONTRE LA SOURCE. Ce sont les
 * spécifications publiques d'Eurex, pas des valeurs lues dans le schéma
 * `definition` de Databento comme on pourrait le faire. Avant de se fier à une
 * mesure sur l'un d'eux, confirmer son `min_price_increment` — un tick faux ne
 * se voit pas dans un résultat, il le décale silencieusement.
 */
export type ContractSpec = { tickSize: number; tickValue: number };

export const CONTRACTS: Record<string, ContractSpec> = {
  // Currencies
  "6E": { tickSize: 0.00005, tickValue: 6.25 },
  "6B": { tickSize: 0.0001, tickValue: 6.25 },
  "6J": { tickSize: 0.0000005, tickValue: 6.25 },
  "6A": { tickSize: 0.00005, tickValue: 5 },
  "6C": { tickSize: 0.00005, tickValue: 5 },
  "6S": { tickSize: 0.00005, tickValue: 6.25 },
  "6N": { tickSize: 0.00005, tickValue: 5 },
  // Indices
  ES: { tickSize: 0.25, tickValue: 12.5 },
  MES: { tickSize: 0.25, tickValue: 1.25 },
  NQ: { tickSize: 0.25, tickValue: 5 },
  MNQ: { tickSize: 0.25, tickValue: 0.5 },
  YM: { tickSize: 1, tickValue: 5 },
  MYM: { tickSize: 1, tickValue: 0.5 },
  RTY: { tickSize: 0.1, tickValue: 5 },
  M2K: { tickSize: 0.1, tickValue: 0.5 },
  // Metals and energy
  GC: { tickSize: 0.1, tickValue: 10 },
  MGC: { tickSize: 0.1, tickValue: 1 },
  SI: { tickSize: 0.005, tickValue: 25 },
  CL: { tickSize: 0.01, tickValue: 10 },
  MCL: { tickSize: 0.01, tickValue: 1 },
  NG: { tickSize: 0.001, tickValue: 10 },
  // Grains and rates
  ZS: { tickSize: 0.25, tickValue: 12.5 },
  ZW: { tickSize: 0.25, tickValue: 12.5 },
  ZC: { tickSize: 0.25, tickValue: 12.5 },
  ZM: { tickSize: 0.1, tickValue: 10 },
  ZL: { tickSize: 0.01, tickValue: 6 },
  ZB: { tickSize: 1 / 32, tickValue: 31.25 },
  ZN: { tickSize: 1 / 64, tickValue: 15.625 },
  // The rest of the Treasury curve, same tick value as ZN. ZT's tick is half
  // the size but quoted on a note twice as short, so a tick is worth the same.
  ZT: { tickSize: 1 / 128, tickValue: 15.625 },
  ZF: { tickSize: 1 / 64, tickValue: 15.625 },
  TN: { tickSize: 1 / 64, tickValue: 15.625 },
  // Eurex — in EUROS, see the header. Tick values unverified against the
  // source; confirm min_price_increment before trusting a measurement.
  FGBS: { tickSize: 0.005, tickValue: 5 },
  FGBM: { tickSize: 0.01, tickValue: 10 },
  FGBL: { tickSize: 0.01, tickValue: 10 },
  FGBX: { tickSize: 0.02, tickValue: 20 },
  FBTP: { tickSize: 0.01, tickValue: 10 },
  FOAT: { tickSize: 0.01, tickValue: 10 },
  FESX: { tickSize: 1, tickValue: 10 },
  FDAX: { tickSize: 1, tickValue: 25 },
  FDXM: { tickSize: 1, tickValue: 5 },
};

/** Dollars per tick, for the symbols that have a spec. */
export const TICK_VALUES: Record<string, number> = Object.fromEntries(
  Object.entries(CONTRACTS).map(([s, c]) => [s, c.tickValue])
);

/** The grains also follow the USDA's reports (see usdaReports). */
const GRAINS = new Set(["ZS", "ZW", "ZC", "ZM", "ZL"]);
/**
 * The currencies whose releases move a contract: its own and the dollar it is
 * quoted against. Indices, metals, energy and grains move on the dollar's,
 * and the grains on the USDA's reports too.
 */
const FX_CURRENCY: Record<string, string> = { "6E": "EUR", "6B": "GBP", "6J": "JPY", "6A": "AUD", "6C": "CAD", "6S": "CHF", "6N": "NZD", FGBL: "EUR", FESX: "EUR", FDXM: "EUR" };
export function newsCurrencies(symbol: string): string[] {
  const own = FX_CURRENCY[symbol];
  if (GRAINS.has(symbol)) return ["USD", "USDA"];
  return own ? (own === "EUR" && symbol === "FGBL" ? ["EUR"] : [own, "USD"]) : ["USD"];
}
