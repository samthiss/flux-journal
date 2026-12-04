/**
 * « VWAP Pullback » — la fiche que le trader a apportée le 04.12.2026.
 *
 *   npx tsx scripts/essai-vwap-pullback.ts
 *   DETAIL=5 npx tsx scripts/essai-vwap-pullback.ts 6E
 *
 * Il faut : npx tsx scripts/databento-volume.ts   (le volume par minute)
 *
 * LA FICHE, telle qu'elle est écrite. Entrée à l'achat si TOUT est réuni :
 *
 *   1. le prix est au-dessus du VWAP depuis au moins 30 minutes ;
 *   2. le VWAP monte — son niveau dépasse celui d'il y a 30 minutes ;
 *   3. le prix a fait un repli VERS le VWAP ;
 *   4. une bougie de 5 min clôture au-dessus du VWAP après ce repli ;
 *   5. cette bougie fait un plus bas supérieur au plus bas de la précédente ;
 *   6. son volume dépasse la moyenne des 20 bougies précédentes.
 *
 * Sorties : 2R, ou une clôture de 5 min sous le VWAP, ou le stop — placé sous
 * le plus bas du repli. Un trade par séance. Pas les 15 premières minutes de
 * la séance de jour, pas les 30 dernières de la fenêtre.
 *
 * CE QUI N'EST PAS DE MOI ET CE QUI L'EST. La fiche est entièrement
 * spécifiée : il n'y a aucun réglage à chercher, donc un seul passage et pas
 * de comparaisons multiples — c'est le test le plus propre possible. Trois
 * choses ont quand même demandé une décision :
 *
 *   - **Le « repli »**. La fiche dit « vers le VWAP, sans nécessairement le
 *     toucher », ce qui n'est pas une définition. Les deux lectures sont
 *     mesurées côte à côte : TOUCHE (le plus bas de la bougie passe sous le
 *     VWAP) et PROCHE (il s'en approche à moins d'un quart de l'amplitude
 *     médiane d'une bougie de 5 min de la paire). Aucune n'est cachée.
 *   - **L'horaire**. « Aucun signal avant 15h Berlin » vaut 8h Chicago, alors
 *     que SPY ouvre à 8h30 : la condition serait avant l'ouverture. Remplacée
 *     par ce que la fiche décrit ailleurs — pas les 15 premières minutes, pas
 *     les 30 dernières.
 *   - **Le marché**. La fiche est écrite pour SPY et QQQ, qu'on n'a pas. Elle
 *     tourne ici sur les 7 futures du carnet, et l'hypothèse économique d'une
 *     tendance intraday d'indice actions ne s'y transporte pas forcément.
 *
 * Les règles du compte s'appliquent : 500 $ de risque maximum par trade — donc
 * la taille suit le stop, et un trade dont le stop coûte plus de 500 $ à un
 * lot est REFUSÉ —, 5 contrats au plus, frais réels. Et la vente est mesurée
 * en miroir : la fiche est « long only », mais un future est symétrique, et
 * s'en priver sans l'avoir mesuré serait un choix déguisé.
 */
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { sessionDay } from "@/lib/databento/engine";
import { vwapSeance, volumes } from "@/lib/databento/vwap";
import { PAIRS } from "./pairs-table";

type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

const DETAIL = Number(process.env.DETAIL) || 0;
const RISQUE_MAX = 500;
const MAX_CONTRATS = 5;
const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };
/** L'ouverture de la séance de jour, en heure de Chicago. */
const OUVERTURE: Record<string, [number, number]> = { ZS: [8, 30], ZW: [8, 30], ZN: [7, 0] };
const ouvertureDe = (s: string): [number, number] => OUVERTURE[s] ?? [2, 0];
/** La fin de la fenêtre, celle du plan. */
const FIN_H = 14;

function horloge(t: Float64Array) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  const h = new Int8Array(t.length);
  const m = new Int8Array(t.length);
  const dec = new Map<number, number>();
  for (let i = 0; i < t.length; i++) {
    const j = Math.floor(t[i] / 86400000);
    let d = dec.get(j);
    if (d === undefined) {
      const p = Object.fromEntries(fmt.formatToParts(t[i]).map((x) => [x.type, x.value]));
      d = (((Number(p.hour) * 60 + Number(p.minute) - Math.floor((t[i] % 86400000) / 60000)) % 1440) + 1440) % 1440;
      dec.set(j, d);
    }
    const mm = (Math.floor(t[i] / 60000) + d) % 1440;
    h[i] = Math.floor(mm / 60);
    m[i] = mm % 60;
  }
  return { h, m };
}

/** Une bougie de 5 minutes, et l'index de sa dernière minute. */
type B5 = { o: number; h: number; l: number; c: number; vol: number; fin: number; t: number };

type Trade = { t: number; dollars: number; gagne: boolean; sortie: string };

(async () => {
  const symboles = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PAIRS)).map((s) => s.toUpperCase());

  console.log("marché │ repli  │ sens  │ trades │ gagnants │   $/mois │ $/trade │ drawdown │ pire jour");
  console.log("───────┼────────┼───────┼────────┼──────────┼──────────┼─────────┼──────────┼──────────");

  for (const symbole of symboles) {
    const pair = PAIRS[symbole];
    const spec = CONTRACTS[symbole];
    const b = bars(symbole, pair.source) as unknown as Barres;
    const vwap = vwapSeance(symbole, b as never);
    const vol = volumes(symbole);
    if (!vwap || !vol) {
      console.log(`${symbole} : pas de volume lu — npx tsx scripts/databento-volume.ts ${symbole}`);
      continue;
    }
    const { h, m } = horloge(b.t);
    const tick = spec.tickSize;
    const vt = spec.tickValue;
    const frais = FRAIS[symbole] ?? 4.5;
    const [oh, om] = ouvertureDe(symbole);
    const exclues = new Set(pair.excludeHours);

    // Les séances, et dans chacune les bougies de 5 min de la partie de jour.
    const seances = new Map<number, number[]>();
    for (let i = 0; i < b.t.length; i++) {
      const d = sessionDay(b.t[i]);
      (seances.get(d) ?? seances.set(d, []).get(d)!).push(i);
    }

    /** L'amplitude médiane d'une bougie de 5 min, pour la lecture « proche ». */
    const amplis: number[] = [];

    const cinq = (idx: number[]): B5[] => {
      const out: B5[] = [];
      let cur: B5 | null = null;
      for (const i of idx) {
        const minuteDuJour = h[i] * 60 + m[i];
        // Groupes de 5 minutes alignés sur l'heure, comme un graphique le fait.
        if (!cur || Math.floor(minuteDuJour / 5) !== Math.floor((h[cur.fin] * 60 + m[cur.fin]) / 5)) {
          if (cur) out.push(cur);
          cur = { o: b.o[i], h: b.h[i], l: b.l[i], c: b.c[i], vol: vol.get(b.t[i]) ?? 0, fin: i, t: b.t[i] };
        } else {
          cur.h = Math.max(cur.h, b.h[i]);
          cur.l = Math.min(cur.l, b.l[i]);
          cur.c = b.c[i];
          cur.vol += vol.get(b.t[i]) ?? 0;
          cur.fin = i;
        }
      }
      if (cur) out.push(cur);
      for (const x of out) amplis.push(x.h - x.l);
      return out;
    };

    const parSeance = new Map<number, B5[]>();
    for (const [d, idx] of seances) parSeance.set(d, cinq(idx));
    const ampliMed = amplis.length ? [...amplis].sort((x, y) => x - y)[Math.floor(amplis.length / 2)] : 0;

    /**
     * Un passage de la fiche. `repli` dit comment lire la condition 3, `sens`
     * +1 pour la version longue de la fiche, −1 pour son miroir.
     */
    const jouer = (repli: "touche" | "proche", sens: 1 | -1, detail = 0): Trade[] => {
      const trades: Trade[] = [];
      let montres = 0;
      for (const [, b5] of [...parSeance.entries()].sort((x, y) => x[0] - y[0])) {
        let pris = false;
        for (let k = 21; k < b5.length && !pris; k++) {
          const c = b5[k];
          const i = c.fin;
          // La fenêtre : après les 15 premières minutes de la séance de jour,
          // et au moins 30 min avant la fin. Heures exclues de la paire aussi.
          const minuteDuJour = h[i] * 60 + m[i];
          if (minuteDuJour < oh * 60 + om + 15) continue;
          if (minuteDuJour > FIN_H * 60 - 30) continue;
          if (exclues.has(h[i])) continue;

          const v = vwap[i];
          const v30 = vwap[Math.max(0, i - 30)];
          if (!Number.isFinite(v) || !Number.isFinite(v30)) continue;

          // 2. le VWAP va dans le sens du trade.
          if ((v - v30) * sens <= 0) continue;
          // 1. le prix est du bon côté du VWAP depuis 30 minutes.
          let depuis30 = true;
          for (let j = Math.max(0, i - 30); j <= i; j++) {
            const vj = vwap[j];
            if (!Number.isFinite(vj) || (b.c[j] - vj) * sens <= 0) {
              depuis30 = false;
              break;
            }
          }
          if (!depuis30) continue;

          // 3. le repli vers le VWAP, sur l'une des trois bougies précédentes.
          const prochePrix = (x: B5) => (sens === 1 ? x.l - v : v - x.h);
          const seuil = repli === "touche" ? 0 : ampliMed / 4;
          if (!b5.slice(Math.max(0, k - 3), k).some((x) => prochePrix(x) <= seuil)) continue;

          // 4. la bougie clôture du bon côté du VWAP.
          if ((c.c - v) * sens <= 0) continue;
          // 5. son extrême est meilleur que celui de la précédente.
          const prec = b5[k - 1];
          if (sens === 1 ? c.l <= prec.l : c.h >= prec.h) continue;
          // 6. son volume dépasse la moyenne des 20 précédentes.
          const moy20 = b5.slice(k - 20, k).reduce((a, x) => a + x.vol, 0) / 20;
          if (!(moy20 > 0) || c.vol < moy20) continue;

          /*
            Le stop sous le plus bas du repli — le plus bas des trois bougies
            du repli et de la bougie de confirmation, un tick au-delà.
          */
          const extremes = b5.slice(Math.max(0, k - 3), k + 1);
          const stop = sens === 1
            ? Math.min(...extremes.map((x) => x.l)) - tick
            : Math.max(...extremes.map((x) => x.h)) + tick;
          const entree = c.c;
          const rTicks = Math.abs(entree - stop) / tick;
          if (rTicks < 2) continue;
          // La taille que le risque autorise, et le refus si même un lot coûte trop.
          const lots = Math.min(MAX_CONTRATS, Math.floor(RISQUE_MAX / (rTicks * vt)));
          if (lots < 1) continue;

          const cible = entree + sens * 2 * rTicks * tick;
          let sortie = entree;
          let quoi = "fin de fenêtre";
          let gagne = false;
          // On suit à la minute, mais la clôture sous le VWAP se juge en 5 min.
          for (let j = k; j < b5.length; j++) {
            const x = b5[j];
            const toucheSL = sens === 1 ? x.l <= stop : x.h >= stop;
            const toucheTP = sens === 1 ? x.h >= cible : x.l <= cible;
            // Le stop d'abord quand les deux tombent dans la même bougie.
            if (toucheSL) {
              sortie = stop;
              quoi = "stop";
              break;
            }
            if (toucheTP) {
              sortie = cible;
              quoi = "2R";
              gagne = true;
              break;
            }
            const vj = vwap[x.fin];
            if (j > k && Number.isFinite(vj) && (x.c - vj) * sens < 0) {
              sortie = x.c;
              quoi = "clôture sous le VWAP";
              gagne = (sortie - entree) * sens > 0;
              break;
            }
            const mj = h[x.fin] * 60 + m[x.fin];
            if (mj > FIN_H * 60 - 30) {
              sortie = x.c;
              gagne = (sortie - entree) * sens > 0;
              break;
            }
          }
          const ticks = ((sortie - entree) * sens) / tick;
          const dollars = ticks * vt * lots - frais * lots;
          trades.push({ t: c.t, dollars, gagne, sortie: quoi });
          pris = true;

          if (detail && montres < detail) {
            montres++;
            const dec = tick < 0.001 ? 5 : tick < 0.1 ? 4 : 2;
            const quand = new Intl.DateTimeFormat("fr-FR", {
              timeZone: "America/Chicago", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
            }).format(c.t);
            console.log(
              `  ${quand} CT · ${sens === 1 ? "ACHAT" : "VENTE"} à ${entree.toFixed(dec)} · VWAP ${v.toFixed(dec)} ` +
                `(il y a 30 min ${v30.toFixed(dec)})\n` +
                `      stop ${stop.toFixed(dec)} (${rTicks.toFixed(0)} tk, ${lots} lot(s), ${(rTicks * vt * lots).toFixed(0)} $)` +
                ` · cible 2R ${cible.toFixed(dec)}\n` +
                `      volume ${c.vol.toFixed(0)} contre ${(b5.slice(k - 20, k).reduce((a, x) => a + x.vol, 0) / 20).toFixed(0)} de moyenne` +
                ` → ${quoi} · ${dollars.toFixed(0)} $`
            );
          }
        }
      }
      return trades;
    };

    const bilan = (l: Trade[]) => {
      const parJour = new Map<number, number>();
      for (const x of l) {
        const j = sessionDay(x.t);
        parJour.set(j, (parJour.get(j) ?? 0) + x.dollars);
      }
      let eq = 0, haut = 0, dd = 0, pire = 0;
      for (const j of [...parJour.keys()].sort((x, y) => x - y)) {
        const p = parJour.get(j)!;
        if (p < pire) pire = p;
        eq += p;
        haut = Math.max(haut, eq);
        dd = Math.max(dd, haut - eq);
      }
      return { n: l.length, mois: eq / 12, dd, pire, taux: l.length ? (100 * l.filter((x) => x.gagne).length) / l.length : 0, parTrade: l.length ? eq / l.length : 0 };
    };

    if (DETAIL) {
      console.log(`\n=== ${symbole} · cinq premiers achats, repli = touche ===`);
      jouer("touche", 1, DETAIL);
      continue;
    }

    for (const repli of ["touche", "proche"] as const) {
      for (const sens of [1, -1] as const) {
        const r = bilan(jouer(repli, sens));
        console.log(
          `${symbole.padEnd(6)} │ ${repli.padEnd(6)} │ ${(sens === 1 ? "achat" : "vente").padEnd(5)} │ ` +
            `${String(r.n).padStart(6)} │ ${r.taux.toFixed(0).padStart(7)} % │ ${r.mois.toFixed(0).padStart(8)} │ ` +
            `${r.parTrade.toFixed(0).padStart(7)} │ ${r.dd.toFixed(0).padStart(7)} $ │ ${r.pire.toFixed(0).padStart(7)} $`
        );
      }
    }
  }

  console.log(`
La fiche est « long only » ; la vente est mesurée en miroir parce qu'un future
est symétrique et que s'en priver sans l'avoir mesuré serait un choix déguisé.

« repli » est la seule chose que la fiche ne définit pas — « vers le VWAP, sans
nécessairement le toucher ». TOUCHE exige que le plus bas passe sous le VWAP,
PROCHE qu'il s'en approche à un quart de l'amplitude médiane d'une bougie.

À comparer à ses propres lignes : 4 616 $/mois pour 1 029 $ de drawdown sur ces
mêmes sept marchés.`);
})();
