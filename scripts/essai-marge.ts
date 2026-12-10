/**
 * À quelle distance d'une ligne faut-il poser l'ordre, sur un prix exact ?
 *
 *   npx tsx scripts/essai-marge.ts
 *
 * `MARGE_TICKS` valait 20 parce que la cotation de Yahoo avait dix minutes de
 * retard : les 20 ticks couvraient le chemin que le prix avait pu faire depuis
 * le relevé. Avec le flux Databento en direct, ce chemin-là disparaît — mais
 * PAS la marge, et c'est le piège.
 *
 * CE QUE LA MARGE COUVRE VRAIMENT, retard ou pas : le journal ne regarde le
 * prix QU'UNE FOIS PAR MINUTE (`remindersTick`, `src/instrumentation.ts`).
 * Entre deux regards, le prix bouge sans que personne ne pose. Si la marge est
 * plus petite que ce que le prix franchit en une minute, l'ordre est posé après
 * que la ligne a été touchée — c'est-à-dire jamais, puisque la zone est alors
 * consommée.
 *
 * La question se mesure donc exactement comme celle des dix minutes, sur une
 * minute : partant du dernier prix vu, jusqu'où le prix va-t-il avant le regard
 * suivant ? On prend l'EXTRÊME de la minute suivante et non sa clôture — ce qui
 * compte est le point le plus loin atteint, puisque c'est lui qui touche la
 * ligne.
 *
 * Ce que le script NE prétend pas : il ne mesure pas l'argent. Une marge trop
 * grande ne coûte pas un ordre manqué, elle coûte des contrats réservés pour
 * rien (le plafond de 5) et des ordres retirés puis reposés. Ces deux coûts
 * sont réels mais petits ; le coût d'une marge trop PETITE, lui, est un trade
 * qui n'existe pas. D'où le choix du centile élevé, comme pour les 20 ticks.
 */
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

/** Les centiles regardés. 98 et 99 sont ceux qui ont décidé les 20 ticks. */
const CENTILES = [50, 90, 95, 98, 99, 99.9];

/** Les marges candidates, pour la couverture qu'elles donnent. */
const MARGES = [2, 3, 5, 8, 10, 15, 20];

const centile = (tri: number[], p: number) => tri[Math.min(tri.length - 1, Math.floor((p / 100) * tri.length))];

(async () => {
  const symboles = Object.keys(PAIRS);
  /** paire → les distances franchies en une minute, en ticks, triées. */
  const parPaire = new Map<string, number[]>();

  for (const symbol of symboles) {
    const pair = PAIRS[symbol];
    const spec = CONTRACTS[symbol];
    const d = bars(symbol, pair.source);
    const sauts: number[] = [];
    for (let i = 1; i < d.n; i++) {
      /*
        Deux barres consécutives seulement : un trou dans les données (nuit,
        week-end, séance fermée) n'est pas une minute, et le prix qui « saute »
        d'une clôture à la réouverture n'a jamais été regardé par personne.
      */
      if (d.t[i] - d.t[i - 1] !== 60000) continue;
      const depuis = d.c[i - 1];
      const loin = Math.max(Math.abs(d.h[i] - depuis), Math.abs(d.l[i] - depuis));
      sauts.push(loin / spec.tickSize);
    }
    sauts.sort((a, b) => a - b);
    parPaire.set(symbol, sauts);
    process.stdout.write(`${symbol} `);
  }
  console.log("\n");

  console.log("Jusqu'où le prix va en UNE MINUTE, depuis le dernier prix vu (en ticks) :\n");
  console.log(`  paire │ minutes │ ${CENTILES.map((c) => `${c}e`.padStart(6)).join(" │ ")}`);
  console.log(`  ──────┼─────────┼${CENTILES.map(() => "───────").join("┼")}`);
  for (const symbol of symboles) {
    const s = parPaire.get(symbol)!;
    console.log(
      `  ${symbol.padEnd(5)} │ ${String(s.length).padStart(7)} │ ` +
        CENTILES.map((c) => centile(s, c).toFixed(1).padStart(6)).join(" │ ")
    );
  }

  console.log("\nCe que chaque marge couvre, par paire (part des minutes où le prix reste dedans) :\n");
  console.log(`  paire │ ${MARGES.map((m) => `${m} tk`.padStart(6)).join(" │ ")}`);
  console.log(`  ──────┼${MARGES.map(() => "───────").join("┼")}`);
  const pire = new Map<number, { symbol: string; part: number }>();
  for (const symbol of symboles) {
    const s = parPaire.get(symbol)!;
    const parts = MARGES.map((m) => {
      // `<= m` : un ordre posé à m ticks est dans le carnet avant que le prix
      // ne franchisse m ticks. L'égalité passe.
      const part = s.filter((x) => x <= m).length / s.length;
      const p = pire.get(m);
      if (!p || part < p.part) pire.set(m, { symbol, part });
      return part;
    });
    console.log(`  ${symbol.padEnd(5)} │ ${parts.map((p) => `${(100 * p).toFixed(2)}%`.padStart(6)).join(" │ ")}`);
  }

  console.log("\n  La paire la moins bien couverte, marge par marge — c'est elle qui décide :");
  for (const m of MARGES) {
    const p = pire.get(m)!;
    console.log(`  ${String(m).padStart(2)} ticks → ${(100 * p.part).toFixed(2)} % sur ${p.symbol}`);
  }

  /*
    Le même calcul sur DIX minutes, pour vérifier que la méthode retrouve bien
    les 20 ticks du plan. Un chiffre nouveau obtenu par une méthode qui ne
    reproduit pas l'ancien ne vaut rien.
  */
  console.log("\nContrôle : la même mesure sur DIX minutes, qui avait donné 20 ticks.\n");
  console.log(`  paire │ ${CENTILES.map((c) => `${c}e`.padStart(6)).join(" │ ")}`);
  for (const symbol of symboles) {
    const pair = PAIRS[symbol];
    const spec = CONTRACTS[symbol];
    const d = bars(symbol, pair.source);
    const sauts: number[] = [];
    for (let i = 10; i < d.n; i++) {
      if (d.t[i] - d.t[i - 10] !== 600000) continue;
      const depuis = d.c[i - 10];
      let h = -Infinity;
      let l = Infinity;
      for (let k = i - 9; k <= i; k++) {
        h = Math.max(h, d.h[k]);
        l = Math.min(l, d.l[k]);
      }
      sauts.push(Math.max(Math.abs(h - depuis), Math.abs(l - depuis)) / spec.tickSize);
    }
    sauts.sort((a, b) => a - b);
    console.log(`  ${symbol.padEnd(5)} │ ${CENTILES.map((c) => centile(sauts, c).toFixed(1).padStart(6)).join(" │ ")}`);
  }

  console.log(`
Comment lire : la marge doit couvrir ce que le prix franchit entre deux regards
du journal, et il regarde une fois par minute. Trop petite, l'ordre arrive après
la ligne et le trade n'existe pas ; trop grande, elle réserve des contrats pour
rien. C'est donc le centile élevé de la paire la MOINS bien couverte qui décide,
comme pour les 20 ticks d'origine.`);
})();
