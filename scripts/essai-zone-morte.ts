/**
 * « Une zone traversée jusqu'au SL est morte pour la journée » — ce que ça
 * coûte ou rapporte.
 *
 *   npx tsx scripts/essai-zone-morte.ts
 *
 * La règle que le trader énonce le 03.12.2026, en regardant 6C : « si elle
 * passe sur le SL ou proche du SL elle est morte, ou si elle ne remonte pas
 * quelques heures après avoir touché la zone ». Ce jour-là 6C a touché
 * 0,70165 à 00:20 CT, l'a traversée, et est restée sous la zone toute la
 * journée — et l'app annonçait quand même un réarmement.
 *
 * Ce que le plan mesuré fait aujourd'hui : une touche consomme l'armement, et
 * la ligne se rejoue dans l'AUTRE sens dès que le prix s'en éloigne de 30
 * ticks. Rien ne dit qu'une ligne traversée est morte.
 *
 * Pourquoi la règle ne peut toucher qu'une petite part du carnet : si le trade
 * avait été pris à la touche, la paire serait finie pour la journée — un trade
 * par jour et par paire. Les trades concernés sont donc ceux dont la ligne
 * avait DÉJÀ été traversée plus tôt dans la même séance sans que le plan
 * puisse entrer : la nuit, hors fenêtre, pendant une news.
 *
 * Ce script ne rejoue rien. Il lit les trades du carnet
 * (`prisma/databento-results.json`), et pour chacun regarde les bougies de sa
 * séance AVANT son remplissage : la ligne avait-elle été traversée, et de
 * combien ? Puis il compte ce que pèsent ces trades-là.
 */
import { readFileSync } from "node:fs";
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { sessionDay } from "@/lib/databento/engine";
import { PAIRS } from "./pairs-table";

type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

/** Les frais aller-retour par contrat, comme le carnet les compte. */
const FRAIS = 4.5;
/** DETAIL=5 imprime cinq cas en clair. */
const DETAIL = Number(process.env.DETAIL) || 0;

(async () => {
  const livre = JSON.parse(readFileSync("prisma/databento-results.json", "utf8")) as {
    symbol: string;
    result: { tickValue: number; settings?: { lots?: number }; top: { trades: number[][] }[] };
  }[];

  console.log("marché │ trades │ dont la ligne avait été traversée avant │ ce qu'ils rapportent");
  console.log("───────┼────────┼────────────────────────────────────────┼─────────────────────");

  let totN = 0;
  let totApres = 0;
  let totDollars = 0;
  let totApresDollars = 0;

  for (const p of livre) {
    const pair = PAIRS[p.symbol];
    const spec = CONTRACTS[p.symbol];
    const t = p.result.top[0];
    if (!pair || !spec || !t?.trades?.length) continue;
    const b = bars(p.symbol, pair.source) as unknown as Barres;
    const tick = spec.tickSize;
    const lots = p.result.settings?.lots ?? 2;
    const sl = pair.pick.sl;

    // Les bornes de chaque séance, pour ne regarder que la séance du trade.
    const bornes = new Map<number, { de: number; a: number }>();
    for (let i = 0; i < b.t.length; i++) {
      const d = sessionDay(b.t[i]);
      const e = bornes.get(d);
      if (e) e.a = i;
      else bornes.set(d, { de: i, a: i });
    }

    let montres = 0;
    let n = 0;
    let apres = 0;
    let dollars = 0;
    let apresDollars = 0;

    for (const tr of t.trades) {
      const fill = tr[0] * 60000;
      const ticks = tr[1];
      const zone = tr[6];
      const gain = ticks * p.result.tickValue * lots - FRAIS * lots;
      n++;
      dollars += gain;

      const borne = bornes.get(sessionDay(fill));
      if (!borne) continue;
      /*
        Avant le remplissage, dans la même séance : la ligne a-t-elle été
        traversée d'au moins `sl` ticks d'un côté ou de l'autre ?

        « Traversée » et non « touchée » : il faut que le prix soit allé
        au-delà de la distance du stop, ce qui est la condition que le trader
        énonce — « sur le SL ou proche du SL ». Une touche qui rebondit ne tue
        rien.
      */
      /*
        Et du BON côté. Le sens du trade dit d'où le prix arrive : une vente
        est armée par le prix venu d'en dessous, donc la traversée qui l'a
        précédée est descendante, et « le SL » dont parle le trader est celui
        du long qu'on n'a pas pris — sous la ligne. Pour un achat, l'inverse.

        La première version testait les deux côtés, ce qui comptait aussi les
        lignes dépassées par le haut avant un achat : ce n'est pas la règle
        qu'il énonce, et ça gonflait l'échantillon.
      */
      const dir = tr[7];
      let traversee = false;
      for (let i = borne.de; i < borne.a && b.t[i] < fill; i++) {
        if (dir === -1 ? b.l[i] <= zone - sl * tick : b.h[i] >= zone + sl * tick) {
          // Encore faut-il que la ligne ait été TOUCHÉE avant de la dépasser :
          // un prix qui passe loin au-dessus sans jamais venir dessus n'a rien
          // traversé.
          for (let j = borne.de; j <= i; j++) {
            if (b.l[j] <= zone && zone <= b.h[j]) {
              traversee = true;
              break;
            }
          }
          if (traversee) break;
        }
      }
      if (!traversee) continue;
      apres++;
      apresDollars += gain;
      /*
        DETAIL=5 montre les cas en clair. C'est la seule façon de vérifier la
        mesure : si le trade listé n'est pas vraiment précédé d'une traversée,
        le compte est faux.
      */
      if (DETAIL && montres < DETAIL) {
        montres++;
        const h = (ms: number) =>
          new Intl.DateTimeFormat("fr-FR", {
            timeZone: "America/Chicago", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
          }).format(ms);
        const dec = tick < 0.001 ? 5 : tick < 0.1 ? 4 : 2;
        console.log(
          `  ${p.symbol} · ligne ${zone.toFixed(dec)} · traversée vers ` +
            `${dir === -1 ? "le BAS" : "le HAUT"} avant ${h(fill)} ` +
            `(le stop du ${dir === -1 ? "long" : "short"} était à ${(dir === -1 ? zone - sl * tick : zone + sl * tick).toFixed(dec)})\n` +
            `      puis ${dir === -1 ? "VENTE" : "ACHAT"} prise à ${h(fill)} CT · ${ticks} ticks · ${gain.toFixed(0)} $`
        );
      }
    }

    totN += n;
    totApres += apres;
    totDollars += dollars;
    totApresDollars += apresDollars;
    console.log(
      `${p.symbol.padEnd(6)} │ ${String(n).padStart(6)} │ ` +
        `${String(apres).padStart(4)} trades (${((100 * apres) / Math.max(n, 1)).toFixed(0).padStart(2)} %)` +
        `${" ".repeat(20)}│ ${apresDollars.toFixed(0).padStart(8)} $ sur ${dollars.toFixed(0)} $`
    );
  }

  console.log(
    `\nTOTAL · ${totApres} trades sur ${totN} (${((100 * totApres) / Math.max(totN, 1)).toFixed(0)} %) viennent d'une ligne\n` +
      `déjà traversée plus tôt dans la séance, et ils pèsent ${totApresDollars.toFixed(0)} $ sur ${totDollars.toFixed(0)} $,\n` +
      `soit ${(totApresDollars / 12).toFixed(0)} $/mois sur ${(totDollars / 12).toFixed(0)} $/mois.\n\n` +
      `Interdire ces trades, c'est la règle qu'il demande. Si le chiffre est positif,\n` +
      `sa prudence coûte de l'argent ; s'il est négatif, elle en rapporte.`
  );
})();
