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
import { priseApresTraversee } from "@/lib/databento/traversee";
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

  console.log("marché │ trades │ ceux pris après une traversée              │ ce qu'ils rapportent");
  console.log("───────┼────────┼───────────────────────────────────────────┼─────────────────────");

  let totApresG = 0;
  let totReste = 0;
  let totResteG = 0;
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
    // Les gagnants, de part et d'autre : un trade qui ne rapporte rien n'est
    // ni gagnant ni perdant, il ne compte pas dans le taux.
    let apresGagnants = 0;
    let resteGagnants = 0;
    let reste = 0;

    for (const tr of t.trades) {
      const fill = tr[0] * 60000;
      const ticks = tr[1];
      const zone = tr[6];
      const gain = ticks * p.result.tickValue * lots - FRAIS * lots;
      n++;
      dollars += gain;

      const borne = bornes.get(sessionDay(fill));
      if (!borne) continue;
      const dir = tr[7];
      const traversee = priseApresTraversee(b, borne.de, borne.a, fill, zone, dir, sl, tick);
      if (!traversee) {
        reste++;
        if (ticks > 0) resteGagnants++;
        continue;
      }
      apres++;
      apresDollars += gain;
      if (ticks > 0) apresGagnants++;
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
    totApresG += apresGagnants;
    totReste += reste;
    totResteG += resteGagnants;
    console.log(
      `${p.symbol.padEnd(6)} │ ${String(n).padStart(6)} │ ${String(apres).padStart(4)} tr · ` +
        `${((100 * apres) / Math.max(n, 1)).toFixed(0).padStart(2)} % du total · ` +
        `${((100 * apresGagnants) / Math.max(apres, 1)).toFixed(0).padStart(3)} % gagnants │ ` +
        `${apresDollars.toFixed(0).padStart(7)} $ · ${(apresDollars / Math.max(apres, 1)).toFixed(0).padStart(5)} $/tr`
    );
  }

  const resteDollars = totDollars - totApresDollars;
  console.log(
    `\n${"".padEnd(72, "─")}\n` +
      `APRÈS UNE TRAVERSÉE  ${String(totApres).padStart(4)} trades · ` +
      `${((100 * totApresG) / Math.max(totApres, 1)).toFixed(0).padStart(3)} % gagnants · ` +
      `${totApresDollars.toFixed(0).padStart(7)} $ · ${(totApresDollars / 12).toFixed(0).padStart(4)} $/mois · ` +
      `${(totApresDollars / Math.max(totApres, 1)).toFixed(0).padStart(4)} $/trade\n` +
      `TOUS LES AUTRES      ${String(totReste).padStart(4)} trades · ` +
      `${((100 * totResteG) / Math.max(totReste, 1)).toFixed(0).padStart(3)} % gagnants · ` +
      `${resteDollars.toFixed(0).padStart(7)} $ · ${(resteDollars / 12).toFixed(0).padStart(4)} $/mois · ` +
      `${(resteDollars / Math.max(totReste, 1)).toFixed(0).padStart(4)} $/trade\n` +
      `CARNET ENTIER        ${String(totN).padStart(4)} trades · ` +
      `${totDollars.toFixed(0).padStart(7)} $ · ${(totDollars / 12).toFixed(0).padStart(4)} $/mois · ` +
      `${(totDollars / Math.max(totN, 1)).toFixed(0).padStart(4)} $/trade`
  );
})();
