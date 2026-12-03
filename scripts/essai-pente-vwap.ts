/**
 * La pente de la VWAP au moment de l'entrée : plate, montante, descendante ?
 *
 *   npx tsx scripts/essai-pente-vwap.ts
 *   FENETRE=60 npx tsx scripts/essai-pente-vwap.ts
 *
 * Il faut le volume par minute : npx tsx scripts/databento-volume.ts
 *
 * La question du trader, le 03.12.2026 : sait-on mesurer le degré de la VWAP,
 * si elle est droite ou si elle monte. Oui — c'est la variation de la série
 * sur une fenêtre, ramenée en ticks par heure.
 *
 * Ce script ne filtre RIEN et ne propose aucune règle. Il prend les 366 trades
 * du carnet tels qu'ils ont été joués, mesure la pente de la VWAP à l'instant
 * de chaque remplissage, et regarde si elle sépare les gagnants des perdants.
 * C'est l'ordre qui compte : imposer un filtre avant de savoir s'il y a un
 * lien, c'est se condamner à trouver un réglage par hasard.
 *
 * La pente est comptée **dans le sens du trade** : positive, la VWAP va là où
 * le trade veut aller. Sinon un achat et une vente ne se compareraient pas.
 *
 * Attention à ce que ce n'est pas : la pente est mesurée sur les trades DÉJÀ
 * pris. Elle ne dit rien des trades qu'un filtre aurait fait manquer par
 * ailleurs, ni des journées entières qu'il aurait écartées.
 */
import { readFileSync } from "node:fs";
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { vwapSeance } from "@/lib/databento/vwap";
import { PAIRS } from "./pairs-table";

/** La fenêtre de mesure de la pente, en minutes. */
const FENETRE = Number(process.env.FENETRE) || 30;
/** Les frais aller-retour par contrat, par paire, comme le carnet les compte. */
const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

type Cas = { pente: number; ampli: number; dollars: number; gagne: boolean; symbol: string };

(async () => {
  const livre = JSON.parse(readFileSync("prisma/databento-results.json", "utf8")) as {
    symbol: string;
    result: { tickValue: number; settings?: { lots?: number }; top: { trades: number[][] }[] };
  }[];

  const cas: Cas[] = [];
  let sansVwap = 0;

  for (const p of livre) {
    const pair = PAIRS[p.symbol];
    const spec = CONTRACTS[p.symbol];
    const t = p.result.top[0];
    if (!pair || !spec || !t?.trades?.length) continue;
    const b = bars(p.symbol, pair.source);
    const vwap = vwapSeance(p.symbol, b);
    if (!vwap) {
      console.log(`${p.symbol} : pas de volume lu — npx tsx scripts/databento-volume.ts ${p.symbol}`);
      continue;
    }
    const lots = p.result.settings?.lots ?? 2;
    const frais = (FRAIS[p.symbol] ?? 4.5) * lots;
    // L'index de bougie d'un horodatage, par recherche binaire.
    const indexDe = (ms: number) => {
      let lo = 0;
      let hi = b.t.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (b.t[mid] < ms) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };

    for (const tr of t.trades) {
      const fill = tr[0] * 60000;
      const dir = tr[7];
      const i = indexDe(fill);
      const j = i - FENETRE;
      if (j < 0) continue;
      const a = vwap[i];
      const c = vwap[j];
      /*
        La séance n'a peut-être pas encore de VWAP sur toute la fenêtre — la
        série vaut NaN avant le premier échange. Un trade sans mesure n'est pas
        compté comme « plat », il est écarté : inventer une pente serait pire
        que de ne pas en avoir.
      */
      if (!Number.isFinite(a) || !Number.isFinite(c)) {
        sansVwap++;
        continue;
      }
      // En ticks par heure, et dans le sens du trade.
      const pente = (((a - c) / spec.tickSize) * (60 / FENETRE)) * dir;
      /*
        L'AMPLITUDE : max − min de la VWAP sur la fenêtre, en ticks. Autre
        chose que la pente, et c'est le point — une VWAP qui monte puis
        redescend a une pente nulle et une grande amplitude. C'est l'amplitude
        qui dit si la VWAP part en range, donc si le marché perd sa force.
        Pas de sens à lui donner : elle est positive par construction.
      */
      let hi = -Infinity;
      let lo = Infinity;
      let trou = false;
      for (let k = j; k <= i; k++) {
        const v = vwap[k];
        if (!Number.isFinite(v)) {
          trou = true;
          break;
        }
        if (v > hi) hi = v;
        if (v < lo) lo = v;
      }
      if (trou) {
        sansVwap++;
        continue;
      }
      const ampli = (hi - lo) / spec.tickSize;
      cas.push({ pente, ampli, dollars: tr[1] * p.result.tickValue * lots - frais, gagne: tr[1] > 0, symbol: p.symbol });
    }
  }

  if (!cas.length) {
    console.log("aucun trade mesurable.");
    return;
  }

  const tri = [...cas].map((x) => Math.abs(x.pente)).sort((x, y) => x - y);
  const q = (part: number) => tri[Math.floor(part * (tri.length - 1))];
  console.log(
    `\n=== La pente de la VWAP sur ${FENETRE} min, au remplissage · ${cas.length} trades ===\n` +
      `  Pente en valeur absolue : médiane ${q(0.5).toFixed(1)} tk/h · q25 ${q(0.25).toFixed(1)} · ` +
      `q75 ${q(0.75).toFixed(1)} · q90 ${q(0.9).toFixed(1)} tk/h` +
      (sansVwap ? `\n  ${sansVwap} trade(s) écarté(s) faute de VWAP sur toute la fenêtre.` : "")
  );

  /*
    Les tranches sont taillées sur les QUARTILES de la pente mesurée, pas sur
    des seuils choisis à la main : un seuil en ticks par heure ne veut pas dire
    la même chose sur 6E et sur ZS, et le choisir après avoir vu les chiffres
    serait le piège habituel.
  */
  const bornes = [-Infinity, -q(0.75), -q(0.25), q(0.25), q(0.75), Infinity];
  const noms = [
    "VWAP franchement CONTRE le trade",
    "VWAP contre",
    "VWAP PLATE",
    "VWAP avec",
    "VWAP franchement AVEC le trade",
  ];
  console.log("\n  tranche                            │ trades │ gagnants │   total │ par trade");
  console.log("  ───────────────────────────────────┼────────┼──────────┼─────────┼──────────");
  for (let k = 0; k < noms.length; k++) {
    const l = cas.filter((x) => x.pente >= bornes[k] && x.pente < bornes[k + 1]);
    if (!l.length) continue;
    const d = l.reduce((a, x) => a + x.dollars, 0);
    console.log(
      `  ${noms[k].padEnd(34)} │ ${String(l.length).padStart(6)} │ ` +
        `${((100 * l.filter((x) => x.gagne).length) / l.length).toFixed(0).padStart(7)} % │ ` +
        `${d.toFixed(0).padStart(7)} $ │ ${(d / l.length).toFixed(0).padStart(7)} $`
    );
  }

  /* ───── L'amplitude, la mesure qu'il demande ───── */
  const triA = [...cas].map((x) => x.ampli).sort((x, y) => x - y);
  const qa = (part: number) => triA[Math.floor(part * (triA.length - 1))];
  console.log(
    `\n  AMPLITUDE de la VWAP sur ${FENETRE} min (max − min, en ticks) :\n` +
      `  médiane ${qa(0.5).toFixed(1)} tk · q10 ${qa(0.1).toFixed(1)} · q25 ${qa(0.25).toFixed(1)} · ` +
      `q75 ${qa(0.75).toFixed(1)} · q90 ${qa(0.9).toFixed(1)} tk`
  );
  console.log("\n  amplitude                          │ trades │ gagnants │   total │ par trade");
  console.log("  ───────────────────────────────────┼────────┼──────────┼─────────┼──────────");
  const bornesA = [0, qa(0.2), qa(0.4), qa(0.6), qa(0.8), Infinity];
  const nomsA = [
    "VWAP la plus PLATE (20 % du bas)",
    "plate",
    "moyenne",
    "mouvante",
    "VWAP la plus MOUVANTE (20 % du haut)",
  ];
  for (let k = 0; k < nomsA.length; k++) {
    const l = cas.filter((x) => x.ampli >= bornesA[k] && x.ampli < bornesA[k + 1]);
    if (!l.length) continue;
    const d = l.reduce((a, x) => a + x.dollars, 0);
    console.log(
      `  ${nomsA[k].padEnd(34)} │ ${String(l.length).padStart(6)} │ ` +
        `${((100 * l.filter((x) => x.gagne).length) / l.length).toFixed(0).padStart(7)} % │ ` +
        `${d.toFixed(0).padStart(7)} $ │ ${(d / l.length).toFixed(0).padStart(7)} $`
    );
  }

  console.log(`
Comment lire : la pente est comptée DANS LE SENS DU TRADE — positive, la VWAP
va là où le trade veut aller. Les tranches viennent des quartiles de la pente
mesurée, pas de seuils choisis à la main.

Ce qu'il faut pour qu'il y ait quelque chose : un ÉCART net entre les tranches,
et dans un ordre qui ait un sens (monotone, ou creux au milieu). Si les cinq
lignes se ressemblent, la pente ne sépare rien et il n'y a pas de filtre à
chercher.

Ce que ça ne dit pas : la pente est mesurée sur les trades DÉJÀ pris. Un filtre
écarterait aussi des journées entières, et ça se mesure autrement.`);
})();
