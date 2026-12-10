/**
 * Monter les lots aide-t-il à PASSER le compte, ou seulement à aller vite ?
 *
 *   npx tsx scripts/essai-challenge.ts
 *
 * La question du trader, le 10.12.2026 : une stratégie court terme pour passer
 * le compte, « on augmente les lots pendant un mois puis on reprend à la
 * normale ».
 *
 * CE QUI REND CETTE QUESTION DIFFÉRENTE DE CELLE DE LA TAILLE. Sur un compte à
 * passer, le drawdown ne coûte PAS d'argent : il ne coûte que le compte. Le
 * profit mensuel, qui décide tout dans `essai-taille-carnet.ts`, ne décide donc
 * rien ici. La seule chose à mesurer est le TAUX DE CASSE.
 *
 * ET POURQUOI LA RÉPONSE N'EST PAS « PLUS GROS, TANT MIEUX ». Les deux bornes
 * sont fixes — objectif +3000 $, drawdown −2000 $ — alors que la taille
 * multiplie le chemin. Monter les lots revient exactement à rapprocher les DEUX
 * bornes à la fois : on arrive plus vite, mais le bruit pèse plus lourd que la
 * dérive, donc la probabilité de toucher la mauvaise borne d'abord monte.
 *
 * COMMENT ÇA SE MESURE. Un seul départ ne dit rien — il dit si l'année a bien
 * commencé. Le carnet est donc rejoué depuis CHAQUE journée de départ qui
 * laisse au moins un trimestre devant elle, et ce qui compte est la part des
 * départs qui cassent.
 *
 * LE CAS SÉVÈRE EST MONTRÉ AUSSI. Chez la plupart des firmes, dépasser la perte
 * journalière ne ferme pas la journée : ça ferme le compte. Les deux lectures
 * sont donc données, et c'est la sévère qui doit décider.
 *
 * Ce que le script NE dit pas : il rejoue les trades remplis du carnet, donc il
 * ignore que les ordres en attente réservent des contrats (voir la même réserve
 * dans `essai-taille-carnet.ts`). Les tailles annoncées sont un majorant.
 */
import { readFileSync } from "node:fs";
import { sessionDay } from "@/lib/databento/engine";
import { LOTS_BASE, LOTS_PAR_PAIRE, MAX_CONTRATS } from "@/lib/planSize";
import { PAIRS } from "./pairs-table";

const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

/** Le compte MEDIUM 50k : ce qu'il faut gagner, et ce qui le tue. */
const OBJECTIF = 3000;
const DD = 2000;
const PERTE_JOUR = 1000;

/** Au moins un trimestre devant le départ, sinon « ni l'un ni l'autre » domine. */
const RESTE_MIN = 60;

type Ligne = { de: number; a: number; ticks: number; vt: number; frais: number; sl: number; sym: string };

/** Un réglage de taille à essayer : le multiplicateur, et le risque par trade. */
type Reglage = { nom: string; k: number; risque: number };

const REGLAGES: Reglage[] = [
  { nom: "le plan (×1, 500 $)", k: 1, risque: 500 },
  { nom: "×1,5, les 500 $ tenus", k: 1.5, risque: 500 },
  { nom: "×1,5, risque 1000 $", k: 1.5, risque: 1000 },
  { nom: "×2, risque 1000 $", k: 2, risque: 1000 },
  { nom: "5 lots partout", k: 3, risque: 1000 },
];

(async () => {
  const pairs = JSON.parse(readFileSync("prisma/databento-results.json", "utf8")) as {
    symbol: string;
    result: { tickValue: number; top: { trades: number[][] }[] };
  }[];

  const lignes: Ligne[] = [];
  for (const p of pairs) {
    const t = p.result.top[0];
    if (!t?.trades?.length) continue;
    for (const tr of t.trades)
      lignes.push({
        de: tr[0] * 60000,
        a: Math.max(tr[2] ?? tr[0], tr[0]) * 60000,
        // Les ticks sont PAR CONTRAT dans le moteur : la taille se multiplie.
        ticks: tr[1],
        vt: p.result.tickValue,
        frais: FRAIS[p.symbol] ?? 4.5,
        sl: PAIRS[p.symbol]?.pick.sl ?? 25,
        sym: p.symbol,
      });
  }
  lignes.sort((a, b) => a.de - b.de);

  /**
   * Le résultat de chaque journée, à un réglage donné.
   *
   * La limite journalière INTERROMPT la journée : les trades suivants
   * disparaissent, ils ne sont pas tronqués. `creves` retient les journées qui
   * l'ont touchée, pour la lecture sévère où elles ferment le compte.
   */
  const journees = (r: Reglage) => {
    const ouvertes: { a: number; lots: number }[] = [];
    const parJour = new Map<number, number>();
    const arretes = new Set<number>();
    const tailles = new Map<string, number>();
    for (const l of lignes) {
      const j = sessionDay(l.de);
      if (arretes.has(j)) continue;
      for (let i = ouvertes.length - 1; i >= 0; i--) if (ouvertes[i].a <= l.de) ouvertes.splice(i, 1);
      const ouverts = ouvertes.reduce((a, x) => a + x.lots, 0);
      const veut = Math.max(
        1,
        Math.min(Math.round((LOTS_PAR_PAIRE[l.sym] ?? LOTS_BASE) * r.k), Math.floor(r.risque / (l.sl * l.vt)), MAX_CONTRATS)
      );
      tailles.set(l.sym, veut);
      const lots = Math.min(veut, MAX_CONTRATS - ouverts);
      if (lots < 1) continue;
      ouvertes.push({ a: l.a, lots });
      const g = l.ticks * l.vt * lots - l.frais * lots;
      const avant = parJour.get(j) ?? 0;
      parJour.set(j, avant + g);
      if (avant + g <= -PERTE_JOUR) arretes.add(j);
    }
    const jours = [...parJour.keys()].sort((a, b) => a - b);
    return { pnl: jours.map((j) => parJour.get(j)!), creves: jours.map((j) => arretes.has(j)), tailles };
  };

  /**
   * Le challenge depuis chaque départ : l'objectif ou la limite, qui arrive en
   * premier. Le drawdown suit le plus haut capital de CLÔTURE, comme la firme
   * le lit.
   */
  const essayer = (r: Reglage, jourDur: boolean) => {
    const { pnl, creves, tailles } = journees(r);
    const derniers = pnl.length - RESTE_MIN;
    let passes = 0;
    let casses = 0;
    let pireCreux = 0;
    const delais: number[] = [];
    for (let d = 0; d < derniers; d++) {
      let eq = 0;
      let plancher = -DD;
      let creux = 0;
      for (let i = d; i < pnl.length; i++) {
        eq += pnl[i];
        creux = Math.min(creux, eq);
        if (eq >= OBJECTIF) {
          passes++;
          delais.push(i - d + 1);
          break;
        }
        if (jourDur && creves[i]) {
          casses++;
          break;
        }
        if (eq <= plancher) {
          casses++;
          creux = plancher;
          break;
        }
        plancher = Math.max(plancher, eq - DD);
      }
      pireCreux = Math.min(pireCreux, creux);
    }
    delais.sort((a, b) => a - b);
    return {
      departs: derniers,
      passes: (100 * passes) / derniers,
      casses: (100 * casses) / derniers,
      med: delais[Math.floor(delais.length / 2)] ?? 0,
      pireCreux,
      joursCreves: creves.filter(Boolean).length,
      tailles,
    };
  };

  const symboles = Object.keys(PAIRS);
  for (const jourDur of [false, true]) {
    console.log(`\n── la limite de ${PERTE_JOUR} $/jour ${jourDur ? "FERME LE COMPTE (le cas sévère)" : "arrête seulement la journée"} ──\n`);
    console.log("  réglage                 │ lots par paire                     │ passés │ cassés │ médiane │ pire creux │ jours à la limite");
    console.log("  ────────────────────────┼────────────────────────────────────┼────────┼────────┼─────────┼────────────┼──────────────────");
    for (const r of REGLAGES) {
      const x = essayer(r, jourDur);
      const t = symboles.map((s) => `${s} ${x.tailles.get(s) ?? "—"}`).join(" ");
      console.log(
        `  ${r.nom.padEnd(23)} │ ${t.padEnd(34)} │ ${x.passes.toFixed(0).padStart(5)} % │ ${x.casses.toFixed(0).padStart(5)} % │ ` +
          `${String(x.med).padStart(3)} j   │ ${x.pireCreux.toFixed(0).padStart(8)} $ │ ${String(x.joursCreves).padStart(11)}`
      );
    }
  }

  console.log(`
Objectif ${OBJECTIF} $, drawdown ${DD} $ lu à la clôture, ${essayer(REGLAGES[0], true).departs} journées de départ.

Ce qui se décide ici n'est PAS « quelle taille rapporte le plus » : sur un
compte à passer, le drawdown ne coûte pas d'argent, il coûte le compte. La
colonne qui décide est « cassés », et « médiane » dit ce qu'on achète avec.

« 0 % cassé » veut dire « aucun départ de cette année-là », et les départs se
chevauchent : ce n'est pas une probabilité.`);
})();
