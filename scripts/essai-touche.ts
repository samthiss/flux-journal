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
/**
 * Le demi-balayage autour du prix donné, en ticks. 0 pour ne tester que lui.
 *
 * POURQUOI IL EST ACTIVÉ PAR DÉFAUT. Le trader trace à vue, dans une bande
 * d'une vingtaine de ticks : savoir que 1,097 se détache ne sert à rien si le
 * tick voisin ne se détache pas, parce qu'il ne reposera pas sa ligne au tick.
 * Un PALIER large est une ligne qu'il peut tracer ; un pic isolé est du hasard
 * qu'on ne saura pas reproduire.
 *
 * Les CONTRÔLES ne sont calculés QU'UNE FOIS, sur le prix central, et servent
 * de référence à toute la bande. C'est dix fois moins de calcul, et c'est aussi
 * plus juste : une seule référence de voisinage pour toutes les positions, donc
 * les rangs se comparent entre eux.
 */
const BANDE = Number(process.env.BANDE ?? 10);
/**
 * Ne compter que les touches qui tombent dans les horaires d'ordres du plan.
 *
 * POURQUOI C'EST LA QUESTION QUI RÉCONCILIE LES DEUX TESTS. Le 10.12.2026,
 * 1,097 ressortait à 67,6 % de rebonds sur 71 touches tranchées — plus forte
 * que les meilleures lignes du plan — alors que les 24 trades que les règles en
 * tiraient ne faisaient que 50 % de gagnants pour +4 $/mois. Les règles ne
 * retiennent qu'un quart des touches : si la structure n'existe que la nuit ou
 * pendant les heures écartées, elle est vraie et inutilisable.
 *
 * Les horaires sont ceux du plan : 2h-14h UTC, moins les heures écartées de la
 * paire. Le blackout des news n'est PAS appliqué ici — il dépend du calendrier
 * et il retirerait des touches sans rien dire sur la structure.
 */
const HORAIRES = process.env.HORAIRES === "1";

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
function toucher(d: Dataset, prix: number, tick: number, sl: number, tp1: number, heuresOk?: (t: number) => boolean): Resultat {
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
    /*
      L'heure de la touche, avant d'en faire une observation. Le réarmement est
      quand même consommé : une touche hors horaires est un vrai passage du
      prix, et la suivante ne doit pas compter comme un nouvel événement.
    */
    if (heuresOk && !heuresOk(d.t[i])) {
      arme = false;
      continue;
    }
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

  /*
    Les horaires d'ordres du plan, si on les demande : 2h-14h UTC moins les
    heures écartées de la paire. Chicago est à UTC−6, et le moteur compte comme
    ça partout dans le dépôt.
  */
  const ecartees = new Set(pair.excludeHours);
  const heuresOk = HORAIRES
    ? (t: number) => {
        const h = new Date(t).getUTCHours();
        return h >= 2 && h <= 14 && !ecartees.has(h);
      }
    : undefined;
  if (HORAIRES) console.log(`horaires du plan appliqués : 2h-14h UTC, heures écartées ${pair.excludeHours.length ? pair.excludeHours.join(", ") : "aucune"}\n`);
  const vrai = toucher(d, NIVEAU, spec.tickSize, sl, tp1, heuresOk);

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
    const r = toucher(d, prix, spec.tickSize, sl, tp1, heuresOk);
    if (r.n >= 10) controles.push({ ecart: e, prix, r });
  }

  const taux = (r: Resultat) => (r.rebonds + r.casses ? (100 * r.rebonds) / (r.rebonds + r.casses) : 0);

  if (!controles.length) {
    console.log("Aucun prix de contrôle n'a assez de touches : rien à comparer.");
    return;
  }

  const tauxControles = controles.map((c) => taux(c.r)).sort((x, y) => x - y);
  const med = tauxControles[Math.floor(tauxControles.length / 2)];
  const moyenne = tauxControles.reduce((s2, x) => s2 + x, 0) / tauxControles.length;
  const ecartType = Math.sqrt(tauxControles.reduce((s2, x) => s2 + (x - moyenne) ** 2, 0) / tauxControles.length);
  /** Le rang d'un taux parmi les contrôles, et son écart en sigmas. */
  const situer = (t: number) => ({
    battus: controles.filter((c) => taux(c.r) < t).length,
    z: ecartType > 0 ? (t - moyenne) / ecartType : 0,
  });

  console.log(`Le VOISINAGE, calculé une fois et servant de référence à toute la bande :`);
  console.log(`  ${controles.length} prix de contrôle à 50-150 ticks · ${med.toFixed(1)} % de rebonds en médiane (moyenne ${moyenne.toFixed(1)} %, écart-type ${ecartType.toFixed(1)})\n`);

  /*
    La bande, tick par tick. Une ligne tracée à vue doit se détacher sur
    plusieurs ticks d'affilée, sinon c'est un pic que la main ne retrouvera pas.
  */
  const positions: { ecart: number; prix: number; r: Resultat; t: number; battus: number; z: number }[] = [];
  for (let k = -BANDE; k <= BANDE; k++) {
    const prix = Number((NIVEAU + k * spec.tickSize).toFixed(8));
    const r = k === 0 ? vrai : toucher(d, prix, spec.tickSize, sl, tp1, heuresOk);
    const t = taux(r);
    positions.push({ ecart: k, prix, r, t, ...situer(t) });
  }

  console.log("  écart │     prix │ touches │ tranchées │ rebond │ rang │  écart │ cassure moy");
  console.log("  ──────┼──────────┼─────────┼───────────┼────────┼──────┼────────┼────────────");
  for (const p of positions) {
    const tranchees = p.r.rebonds + p.r.casses;
    const fort = p.battus >= controles.length * 0.9 && p.z >= 1.5;
    console.log(
      `  ${(p.ecart >= 0 ? `+${p.ecart}` : `${p.ecart}`).padStart(5)} │ ${p.prix.toFixed(5).padStart(8)} │ ${String(p.r.n).padStart(7)} │ ${String(tranchees).padStart(9)} │ ${p.t.toFixed(1).padStart(5)} % │ ${`${p.battus}/${controles.length}`.padStart(5)} │ ${(p.z >= 0 ? "+" : "") + p.z.toFixed(2)} σ │ ${p.r.mae.toFixed(1).padStart(8)} tk${p.ecart === 0 ? "   ← ton prix" : fort ? "   ·" : ""}`
    );
  }

  /*
    Le plus long palier d'affilée : des positions qui battent 90 % des contrôles
    à plus de 1,5 écart-type. C'est le seul verdict qui compte, parce que c'est
    ce que la main peut viser.
  */
  const bon = (p: (typeof positions)[number]) => p.battus >= controles.length * 0.9 && p.z >= 1.5;
  let meilleur = { debut: 0, long: 0 };
  let courant = 0;
  for (let i = 0; i < positions.length; i++) {
    courant = bon(positions[i]) ? courant + 1 : 0;
    if (courant > meilleur.long) meilleur = { debut: i - courant + 1, long: courant };
  }
  const centre = positions[Math.floor(positions.length / 2)];

  console.log(`\nTon prix : ${centre.t.toFixed(1)} % de rebonds sur ${centre.r.rebonds + centre.r.casses} touches tranchées, rang ${centre.battus}/${controles.length}, ${centre.z >= 0 ? "+" : ""}${centre.z.toFixed(2)} σ.`);
  if (meilleur.long) {
    const de = positions[meilleur.debut];
    const a2 = positions[meilleur.debut + meilleur.long - 1];
    const mid = positions[meilleur.debut + Math.floor((meilleur.long - 1) / 2)];
    console.log(`Palier : ${meilleur.long} ticks d'affilée, de ${de.prix.toFixed(5)} à ${a2.prix.toFixed(5)} · milieu ${mid.prix.toFixed(5)}`);
  } else console.log("Palier : aucun — aucune position ne se détache franchement du voisinage.");

  const dedans = meilleur.long > 0 && centre.ecart >= positions[meilleur.debut].ecart && centre.ecart <= positions[meilleur.debut + meilleur.long - 1].ecart;
  console.log(
    centre.r.rebonds + centre.r.casses < 20
      ? `\n~ RIEN À CONCLURE — ${centre.r.rebonds + centre.r.casses} touches tranchées seulement.`
      : meilleur.long >= 5 && dedans
        ? `\n✓ STRUCTURE, ET UN PALIER — ${meilleur.long} ticks se détachent et ton prix est dedans. Une ligne que ta main peut viser.`
        : meilleur.long >= 5
          ? `\n~ STRUCTURE À CÔTÉ — le palier existe mais ton prix n'est pas dedans. Vise ${positions[meilleur.debut + Math.floor((meilleur.long - 1) / 2)].prix.toFixed(5)}.`
          : meilleur.long > 0
            ? `\n~ PIC ISOLÉ — ${meilleur.long} tick(s) seulement se détachent. Ta main ne le retrouvera pas ; je ne m'y fierais pas.`
            : `\n= PRIX COMME UN AUTRE — rien dans la bande ne sort du voisinage.`
  );
  console.log(`
Ce tableau ne dit PAS des dollars. Il dit si la ligne se distingue de son
voisinage, et sur combien de ticks, avec assez d'observations pour que l'écart
veuille dire quelque chose. Les dollars se jugeront en avant.`);
})();
