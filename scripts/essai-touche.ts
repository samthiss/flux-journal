/**
 * Y a-t-il une structure à ce prix, ou est-ce un prix comme un autre ?
 *
 *   NIVEAU=1.1005 npx tsx scripts/essai-touche.ts
 *   NIVEAU=1.1005 SYMBOL=6E SRC=6E-ohlcv-1m-2023-11-01 npx tsx scripts/essai-touche.ts
 *   NIVEAU=1.1005 DEPUIS=2025-12-10 npx tsx scripts/essai-touche.ts
 *
 * POURQUOI CE SCRIPT EXISTE, et c'est la leçon du 10.12.2026. Mesurer une
 * ligne en dollars ne marche pas : avec un SL de 25 ticks et un TP1 de 30, un
 * trade 6E vaut ±312 $ au stop et plusieurs milliers sur un runner, et une
 * ligne donne 10 à 20 trades par an. Chercher un écart de 50 $/mois dans un
 * bruit de 400 $ par trade sur quinze observations ne donne pas un résultat
 * faible : ça donne du hasard. Sept lignes candidates ont été essayées ce
 * jour-là, aucune n'était jugeable sur ses dollars.
 *
 * CE QUI A DE LA PUISSANCE : LA TOUCHE, PAS LE TRADE. L'edge supposé est « le
 * prix arrive sur la ligne et repart ». Ça se mesure à chaque fois que le prix
 * vient sur la ligne — et les règles du plan (horaires, news, un trade par
 * jour et par paire, réarmement) jettent la grande majorité de ces visites.
 * Une ligne à 17 trades sur trois ans a souvent dix fois plus de touches.
 *
 * ET SURTOUT : CONTRE QUOI ON COMPARE. Un taux de rebond de 45 % ne veut rien
 * dire tout seul. Le même calcul est donc refait à des prix SANS ligne, dans
 * la même région et sur la même période, et la question devient « le prix
 * repart-il plus souvent ici qu'à un prix quelconque du voisinage ? ». C'est la
 * forme du Level Bounce du 20.11, la seule mesure du dépôt qui ait montré que
 * les zones du trader valaient quelque chose (+773 $/mois contre −383 pour des
 * zones automatiques) : elle opposait ses lignes à un placement au hasard, pas
 * à zéro.
 *
 * CE QUE ÇA NE DIT PAS : des dollars. Ça dit « il y a de la structure ici » ou
 * « il n'y en a pas », avec assez d'observations pour y croire. Le passage aux
 * dollars reste bruyant, et le seul juge des dollars est l'avant.
 */
import { bars } from "@/lib/databento/load";
import type { Dataset } from "@/lib/databento/parse";
import { CONTRACTS } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

const SYMBOL = (process.env.SYMBOL ?? "6E").toUpperCase();
const NIVEAU = Number(process.env.NIVEAU ?? 0);
const SRC = process.env.SRC ?? "";
const DEPUIS = process.env.DEPUIS ?? "";
const JUSQUA = process.env.JUSQUA ?? "";

/** Une touche est comptée quand le prix vient à moins de ça de la ligne. */
const TOLERANCE = Number(process.env.TOLERANCE ?? 2);
/**
 * Ce que le prix doit s'éloigner avant qu'une NOUVELLE touche soit comptée.
 *
 * Les 30 ticks du réarmement du plan : sans ça, une heure passée à osciller
 * sur la ligne compterait soixante touches, toutes issues du même événement, et
 * gonflerait l'échantillon de répétitions qui ne sont pas des observations
 * indépendantes.
 */
const REARM = Number(process.env.REARM ?? 30);
/** La fenêtre pendant laquelle on regarde ce que le prix fait, en heures. */
const HEURES = Number(process.env.HEURES ?? 4);

if (!(NIVEAU > 0)) {
  console.error(`Il faut un niveau.\n\n  NIVEAU=1.1005 npx tsx scripts/essai-touche.ts\n\nOptions : SYMBOL, SRC, DEPUIS, JUSQUA, TOLERANCE (2 tk), REARM (30 tk), HEURES (4).`);
  process.exit(1);
}

function tranche(d: Dataset, de: number, a: number): Dataset {
  let i0 = 0;
  let i1 = d.n - 1;
  while (i0 < d.n && d.t[i0] < de) i0++;
  while (i1 > 0 && d.t[i1] > a) i1--;
  const n = Math.max(0, i1 - i0 + 1);
  return { ...d, t: d.t.slice(i0, i1 + 1), o: d.o.slice(i0, i1 + 1), h: d.h.slice(i0, i1 + 1), l: d.l.slice(i0, i1 + 1), c: d.c.slice(i0, i1 + 1), n, from: d.t[i0], to: d.t[i1] };
}

type Resultat = {
  /** Les touches comptées. */
  n: number;
  /** Celles où le prix est reparti de `tp1` ticks AVANT de casser de `sl`. */
  rebonds: number;
  /** Celles qui ont cassé d'abord. */
  casses: number;
  /** Ni l'un ni l'autre dans la fenêtre. */
  rien: number;
  /** L'excursion favorable moyenne, en ticks. */
  mfe: number;
  /** L'excursion contraire moyenne, en ticks. */
  mae: number;
};

/**
 * Ce que le prix fait à chaque touche d'un prix donné.
 *
 * Le SENS vient de l'approche : le prix qui DESCEND sur le niveau le teste en
 * support, donc « repartir » veut dire monter. Celui qui monte dessus le teste
 * en résistance. C'est la même règle que le plan, qui achète sous une ligne
 * approchée par le bas et vend au-dessus d'une ligne approchée par le haut.
 */
function toucher(d: Dataset, prix: number, tick: number, sl: number, tp1: number): Resultat {
  const fenetre = HEURES * 36e5;
  const r: Resultat = { n: 0, rebonds: 0, casses: 0, rien: 0, mfe: 0, mae: 0 };
  /** Faux tant que le prix ne s'est pas assez éloigné depuis la dernière touche. */
  let arme = true;
  let sommeMfe = 0;
  let sommeMae = 0;

  for (let i = 1; i < d.n; i++) {
    const loin = Math.min(Math.abs(d.h[i] - prix), Math.abs(d.l[i] - prix)) / tick;
    const traverse = d.l[i] <= prix && d.h[i] >= prix;
    if (!arme) {
      // Le réarmement : il faut s'être éloigné de REARM ticks des DEUX bornes.
      if (!traverse && loin >= REARM) arme = true;
      continue;
    }
    if (!traverse && loin > TOLERANCE) continue;

    /*
      Le sens de l'approche, lu sur la clôture précédente. À égalité — une
      clôture pile sur la ligne — la touche est ignorée : on ne saurait pas de
      quel côté le prix la teste, et deviner ajouterait du bruit du côté le
      plus fréquent.
    */
    const avant = d.c[i - 1];
    if (Math.abs(avant - prix) < tick / 2) continue;
    /** +1 : le prix descend sur la ligne, elle est testée en support. */
    const sens = avant > prix ? 1 : -1;

    r.n++;
    arme = false;
    const t0 = d.t[i];
    let mfe = 0;
    let mae = 0;
    let issue: "rebond" | "casse" | "rien" = "rien";
    for (let k = i; k < d.n && d.t[k] - t0 <= fenetre; k++) {
      const haut = (d.h[k] - prix) / tick;
      const bas = (prix - d.l[k]) / tick;
      // Favorable = du côté où la ligne doit renvoyer le prix.
      const fav = sens > 0 ? haut : bas;
      const contre = sens > 0 ? bas : haut;
      mfe = Math.max(mfe, fav);
      mae = Math.max(mae, contre);
      /*
        Les deux seuils atteints dans la MÊME minute comptent comme une
        cassure. C'est la convention prudente du dépôt : on ne s'attribue pas
        l'ordre favorable d'un mouvement qu'on n'a pas vu à la seconde.
      */
      if (mae >= sl) {
        issue = "casse";
        break;
      }
      if (mfe >= tp1) {
        issue = "rebond";
        break;
      }
    }
    if (issue === "rebond") r.rebonds++;
    else if (issue === "casse") r.casses++;
    else r.rien++;
    sommeMfe += mfe;
    sommeMae += mae;
  }
  r.mfe = r.n ? sommeMfe / r.n : 0;
  r.mae = r.n ? sommeMae / r.n : 0;
  return r;
}

(async () => {
  const pair = PAIRS[SYMBOL];
  const spec = CONTRACTS[SYMBOL];
  if (!pair || !spec) throw new Error(`paire inconnue : ${SYMBOL}`);
  const brut = bars(SYMBOL, SRC || pair.source);
  const d =
    DEPUIS || JUSQUA
      ? tranche(brut, DEPUIS ? Date.parse(`${DEPUIS}T00:00:00Z`) : brut.from, JUSQUA ? Date.parse(`${JUSQUA}T23:59:00Z`) : brut.to)
      : brut;
  if (d.n < 1000) throw new Error("pas assez de barres dans la fenêtre");
  const { sl, tp1 } = pair.pick;
  const jj = (t: number) => new Date(t).toISOString().slice(0, 10);

  console.log(`\n=== ${SYMBOL} · ${NIVEAU} · la touche, pas le trade ===`);
  console.log(`${jj(d.from)} → ${jj(d.to)} · rebond = ${tp1} ticks avant ${sl} de cassure · fenêtre ${HEURES} h`);
  console.log(`touche comptée à ${TOLERANCE} ticks, réarmée à ${REARM}\n`);

  const vrai = toucher(d, NIVEAU, spec.tickSize, sl, tp1);

  /*
    Les prix de CONTRÔLE : le même calcul là où il n'y a pas de ligne. Décalés
    de 50 à 150 ticks pour sortir de la zone d'influence de la ligne testée, et
    écartés s'ils tombent près d'un niveau du plan — un contrôle posé sur une
    autre ligne du trader ne serait pas un contrôle.
  */
  const controles: { ecart: number; prix: number; r: Resultat }[] = [];
  for (let e = -150; e <= 150; e += 10) {
    if (Math.abs(e) < 50) continue;
    const prix = NIVEAU + e * spec.tickSize;
    const colle = pair.levels.some((l) => Math.abs(l - prix) / spec.tickSize < 20);
    if (colle) continue;
    const r = toucher(d, prix, spec.tickSize, sl, tp1);
    if (r.n >= 10) controles.push({ ecart: e, prix, r });
  }

  const taux = (r: Resultat) => (r.rebonds + r.casses ? (100 * r.rebonds) / (r.rebonds + r.casses) : 0);
  console.log("prix               │ touches │ rebonds │ cassures │ ni l'un │ taux de rebond │ MFE moy │ MAE moy");
  console.log("───────────────────┼─────────┼─────────┼──────────┼─────────┼────────────────┼─────────┼────────");
  const dire = (nom: string, r: Resultat, marque = "") =>
    console.log(
      `${nom.padEnd(18)} │ ${String(r.n).padStart(7)} │ ${String(r.rebonds).padStart(7)} │ ${String(r.casses).padStart(8)} │ ${String(r.rien).padStart(7)} │ ${taux(r).toFixed(1).padStart(13)} % │ ${r.mfe.toFixed(1).padStart(7)} │ ${r.mae.toFixed(1).padStart(7)}${marque}`
    );
  dire(`${NIVEAU} (ta ligne)`, vrai, "   ← ta ligne");
  for (const c of controles) dire(`  ${c.prix.toFixed(5)} (${c.ecart >= 0 ? "+" : ""}${c.ecart})`, c.r);

  if (!controles.length) {
    console.log("\nAucun prix de contrôle n'a assez de touches : rien à comparer.");
    return;
  }

  /*
    Le verdict est un RANG, pas un seuil. « 46 % de rebonds » ne veut rien dire
    tout seul ; « 46 % quand le voisinage fait 41 % en médiane, et mieux que 18
    contrôles sur 22 » est une affirmation qu'on peut peser.
  */
  const tauxControles = controles.map((c) => taux(c.r)).sort((x, y) => x - y);
  const med = tauxControles[Math.floor(tauxControles.length / 2)];
  const moyenne = tauxControles.reduce((s, x) => s + x, 0) / tauxControles.length;
  const ecartType = Math.sqrt(tauxControles.reduce((s, x) => s + (x - moyenne) ** 2, 0) / tauxControles.length);
  const battus = controles.filter((c) => taux(c.r) < taux(vrai)).length;
  const z = ecartType > 0 ? (taux(vrai) - moyenne) / ecartType : 0;
  const mfeMed = [...controles.map((c) => c.r.mfe)].sort((x, y) => x - y)[Math.floor(controles.length / 2)];

  console.log(`\nTa ligne : ${taux(vrai).toFixed(1)} % de rebonds sur ${vrai.rebonds + vrai.casses} touches tranchées (${vrai.n} touches en tout).`);
  console.log(`Le voisinage : ${med.toFixed(1)} % en médiane sur ${controles.length} prix de contrôle (moyenne ${moyenne.toFixed(1)} %, écart-type ${ecartType.toFixed(1)}).`);
  console.log(`Rang : meilleure que ${battus} contrôles sur ${controles.length} · écart ${z >= 0 ? "+" : ""}${z.toFixed(2)} écart-type.`);
  console.log(`Excursion favorable moyenne : ${vrai.mfe.toFixed(1)} ticks contre ${mfeMed.toFixed(1)} pour le voisinage.`);

  const part = battus / controles.length;
  console.log(
    vrai.rebonds + vrai.casses < 20
      ? `\n~ RIEN À CONCLURE — ${vrai.rebonds + vrai.casses} touches tranchées seulement. Élargis la période ou la tolérance.`
      : part >= 0.8 && z >= 1
        ? `\n✓ STRUCTURE — le prix repart nettement plus souvent ici qu'au voisinage.`
        : part <= 0.2 && z <= -1
          ? `\n✗ PIRE QUE LE VOISINAGE — à ce prix le prix casse plus souvent qu'ailleurs.`
          : `\n= PRIX COMME UN AUTRE — l'écart au voisinage ne sort pas du bruit (rang ${battus}/${controles.length}, ${z >= 0 ? "+" : ""}${z.toFixed(2)} σ).`
  );
  console.log(`
Ce tableau ne dit PAS des dollars. Il dit si la ligne se distingue de son
voisinage, avec assez d'observations pour que l'écart veuille dire quelque
chose. Les dollars se jugeront en avant.`);
})();
