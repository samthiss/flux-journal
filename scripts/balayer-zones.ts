/**
 * Chercher, dans une plage de prix, les endroits où le prix repart.
 *
 *   DE=1.079 A=1.11845 npx tsx scripts/balayer-zones.ts
 *   DE=1.079 A=1.11845 PAS=5 SRC=6E-ohlcv-1m-2023-11-01 npx tsx scripts/balayer-zones.ts
 *
 * Même mesure que `essai-touche.ts` — à chaque fois que le prix vient sur un
 * prix, repart-il de TP1 ticks avant de casser de SL — mais sur toute une
 * plage, pour dire au trader OÙ regarder sur sa chart.
 *
 * CE QUE CE SCRIPT N'EST PAS : une règle qui pose des niveaux à sa place. Des
 * niveaux automatiques ont été mesurés le 28.11.2026 (veille, session d'Asie)
 * et ils valaient huit fois moins que ses lignes. Ici la machine ne décide
 * rien : elle rend une liste d'endroits à confronter à sa lecture, et une zone
 * qui ne correspond à rien de visible sur sa chart doit être jetée.
 *
 * LE PIÈGE DU BALAYAGE, et il est sérieux. Essayer 150 prix et garder le
 * meilleur produit des gagnants par pur hasard : avec un écart-type de 5 points
 * de pourcentage, le meilleur de 150 tirages sort naturellement à deux ou trois
 * écarts-types. Deux garde-fous :
 *
 *   - LE PALIER. Seule une suite de prix VOISINS qui se détachent tous compte.
 *     Un pic isolé est écarté, parce que le hasard produit des pics isolés et
 *     que la main du trader ne les retrouverait pas de toute façon.
 *   - LE VOISINAGE LOCAL. Chaque prix est comparé aux prix de la grille situés
 *     à 50-150 ticks de lui, pas à une moyenne globale : le taux de rebond
 *     dépend de la région, et on a mesuré 54 % autour de 1,10 contre 49 % autour
 *     de 1,15. Sans référence locale, la comparaison récompenserait la région,
 *     pas la ligne.
 *
 * Les contrôles viennent de la grille elle-même, donc un seul balayage suffit
 * pour les 150 prix et leurs 40 contrôles chacun.
 */
import { bars } from "@/lib/databento/load";
import type { Dataset } from "@/lib/databento/parse";
import { CONTRACTS } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

const SYMBOL = (process.env.SYMBOL ?? "6E").toUpperCase();
const DE = Number(process.env.DE ?? 0);
const A = Number(process.env.A ?? 0);
const SRC = process.env.SRC ?? "";
const DEPUIS = process.env.DEPUIS ?? "";
/** Le pas de la grille, en ticks. 5 sur 6E : la main ne vise pas plus fin. */
const PAS = Number(process.env.PAS ?? 5);
const TOLERANCE = Number(process.env.TOLERANCE ?? 2);
const REARM = Number(process.env.REARM ?? 30);
const HEURES = Number(process.env.HEURES ?? 4);
/** Ne compter que les touches des horaires d'ordres du plan. */
const HORAIRES = process.env.HORAIRES === "1";
/**
 * La LARGEUR de la zone, en ticks. 0 pour tester un prix exact.
 *
 * POURQUOI UNE BANDE ET PAS UN PRIX. Le trader ne trace pas un tick, il trace
 * une zone d'une vingtaine de ticks — c'est écrit dans sa méthode depuis le
 * 20.11.2026. Tester un prix exact rend donc des « paliers » de deux ou trois
 * ticks qui ne correspondent à rien de ce qu'il pose sur sa chart, et qui
 * cassent au premier tick faible.
 *
 * La géométrie suit celle du plan : l'ordre attend sur le BORD de la zone, du
 * côté par lequel le prix arrive. Le rebond et la cassure se mesurent donc
 * depuis ce bord, et la zone absorbe sa propre largeur — un prix qui traverse
 * toute la bande a déjà mangé `largeur` ticks de la cassure.
 */
const LARGEUR = Number(process.env.LARGEUR ?? 20);
/** Les touches tranchées minimales pour qu'un prix de la grille compte. */
const MIN_TOUCHES = Number(process.env.MIN_TOUCHES ?? 25);

if (!(DE > 0) || !(A > DE)) {
  console.error(`Il faut une plage.\n\n  DE=1.079 A=1.11845 npx tsx scripts/balayer-zones.ts\n\nOptions : SYMBOL, SRC, DEPUIS, PAS (5 tk), HORAIRES=1, MIN_TOUCHES (25).`);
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

type Point = { prix: number; n: number; tranchees: number; taux: number; mae: number };

/** Le même comptage que `essai-touche.ts` : voir ce fichier pour le détail. */
function toucher(d: Dataset, prix: number, tick: number, sl: number, tp1: number, heuresOk?: (t: number) => boolean): Point {
  const fenetre = HEURES * 36e5;
  /** Les deux bords de la zone. Égaux au centre quand `LARGEUR` vaut 0. */
  const demi = (LARGEUR / 2) * tick;
  const haut = prix + demi;
  const bas = prix - demi;
  let n = 0;
  let rebonds = 0;
  let casses = 0;
  let sommeMae = 0;
  let arme = true;
  for (let i = 1; i < d.n; i++) {
    /* La distance à la ZONE : nulle dès qu'une barre entre dedans. */
    const dans = d.l[i] <= haut && d.h[i] >= bas;
    const loin = dans ? 0 : Math.min(Math.abs(d.h[i] - bas), Math.abs(d.l[i] - haut)) / tick;
    if (!arme) {
      if (!dans && loin >= REARM) arme = true;
      continue;
    }
    if (!dans && loin > TOLERANCE) continue;
    if (heuresOk && !heuresOk(d.t[i])) {
      arme = false;
      continue;
    }
    const avant = d.c[i - 1];
    /* Une clôture précédente DANS la zone ne dit pas de quel côté on la teste. */
    if (avant <= haut && avant >= bas) continue;
    const sens = avant > haut ? 1 : -1;
    /* Le bord par lequel le prix arrive : c'est là que l'ordre attendrait. */
    const bord = sens > 0 ? haut : bas;
    n++;
    arme = false;
    const t0 = d.t[i];
    let mfe = 0;
    let mae = 0;
    for (let k = i; k < d.n && d.t[k] - t0 <= fenetre; k++) {
      const versHaut = (d.h[k] - bord) / tick;
      const versBas = (bord - d.l[k]) / tick;
      mfe = Math.max(mfe, sens > 0 ? versHaut : versBas);
      mae = Math.max(mae, sens > 0 ? versBas : versHaut);
      if (mae >= sl) {
        casses++;
        break;
      }
      if (mfe >= tp1) {
        rebonds++;
        break;
      }
    }
    sommeMae += mae;
  }
  const tranchees = rebonds + casses;
  return { prix, n, tranchees, taux: tranchees ? (100 * rebonds) / tranchees : 0, mae: n ? sommeMae / n : 0 };
}

(async () => {
  const pair = PAIRS[SYMBOL];
  const spec = CONTRACTS[SYMBOL];
  if (!pair || !spec) throw new Error(`paire inconnue : ${SYMBOL}`);
  const brut = bars(SYMBOL, SRC || pair.source);
  const d = DEPUIS ? tranche(brut, Date.parse(`${DEPUIS}T00:00:00Z`), brut.to) : brut;
  const { sl, tp1 } = pair.pick;
  const tick = spec.tickSize;
  const jj = (t: number) => new Date(t).toISOString().slice(0, 10);

  const ecartees = new Set(pair.excludeHours);
  const heuresOk = HORAIRES
    ? (t: number) => {
        const h = new Date(t).getUTCHours();
        return h >= 2 && h <= 14 && !ecartees.has(h);
      }
    : undefined;

  const grille: Point[] = [];
  for (let p = DE; p <= A + tick / 2; p += PAS * tick) grille.push({ prix: Number(p.toFixed(8)), n: 0, tranchees: 0, taux: 0, mae: 0 });

  console.log(`\n=== ${SYMBOL} · balayage de ${DE} à ${A} · pas de ${PAS} ticks (${grille.length} zones) ===`);
  console.log(LARGEUR > 0 ? `zones de ${LARGEUR} ticks de large, l'ordre attendant sur le bord d'arrivée` : "prix exacts, sans largeur");
  console.log(`${jj(d.from)} → ${jj(d.to)} · rebond = ${tp1} ticks avant ${sl} · fenêtre ${HEURES} h${HORAIRES ? " · horaires du plan" : ""}\n`);

  for (let i = 0; i < grille.length; i++) {
    grille[i] = toucher(d, grille[i].prix, tick, sl, tp1, heuresOk);
    if (i % 10 === 0) process.stdout.write(".");
  }
  console.log("\n");

  /** Les prix de la grille à 50-150 ticks de celui-ci : son voisinage. */
  const voisins = (i: number) =>
    grille.filter((_, k) => {
      const dist = Math.abs(k - i) * PAS;
      return dist >= 50 && dist <= 150 && grille[k].tranchees >= MIN_TOUCHES;
    });

  const situe = grille.map((p, i) => {
    const v = voisins(i);
    if (v.length < 8 || p.tranchees < MIN_TOUCHES) return { p, z: NaN, battus: 0, total: v.length, med: NaN };
    const taux = v.map((x) => x.taux);
    const moy = taux.reduce((s, x) => s + x, 0) / taux.length;
    const sd = Math.sqrt(taux.reduce((s, x) => s + (x - moy) ** 2, 0) / taux.length);
    const tri = [...taux].sort((a, b) => a - b);
    return { p, z: sd > 0 ? (p.taux - moy) / sd : 0, battus: v.filter((x) => x.taux < p.taux).length, total: v.length, med: tri[Math.floor(tri.length / 2)] };
  });

  /*
    Un prix « fort » bat 90 % de son voisinage à plus de 1,5 écart-type — le
    même seuil que `essai-touche.ts`, pour que les deux scripts se comparent.
  */
  const fort = (x: (typeof situe)[number]) => !Number.isNaN(x.z) && x.z >= 1.5 && x.battus >= x.total * 0.9;

  console.log("     prix │ touches │ rebond │ voisinage │ rang  │  écart │ cassure");
  console.log("──────────┼─────────┼────────┼───────────┼───────┼────────┼────────");
  for (const x of situe) {
    if (Number.isNaN(x.z)) {
      console.log(`${x.p.prix.toFixed(5).padStart(9)} │ ${String(x.p.tranchees).padStart(7)} │ ${x.p.taux.toFixed(1).padStart(5)} % │         — │     — │      — │ ${x.p.mae.toFixed(1).padStart(6)}`);
      continue;
    }
    console.log(
      `${x.p.prix.toFixed(5).padStart(9)} │ ${String(x.p.tranchees).padStart(7)} │ ${x.p.taux.toFixed(1).padStart(5)} % │ ${x.med.toFixed(1).padStart(8)} % │ ${`${x.battus}/${x.total}`.padStart(5)} │ ${(x.z >= 0 ? "+" : "") + x.z.toFixed(2)} σ │ ${x.p.mae.toFixed(1).padStart(6)}${fort(x) ? "  ★" : ""}`
    );
  }

  /*
    Les paliers : au moins DEUX prix de grille forts et consécutifs. Un seul
    point qui se détache est un pic, et un pic est ce que le hasard produit en
    premier quand on essaie cent cinquante prix — en plus d'être un prix que la
    main du trader ne retrouverait pas. Ils sont comptés et écartés.
  */
  const paliers: { de: number; a: number; z: number; n: number }[] = [];
  let i = 0;
  while (i < situe.length) {
    if (!fort(situe[i])) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < situe.length && fort(situe[j + 1])) j++;
    const bloc = situe.slice(i, j + 1);
    if (bloc.length < 2) {
      i = j + 1;
      continue;
    }
    paliers.push({
      de: bloc[0].p.prix,
      a: bloc[bloc.length - 1].p.prix,
      z: bloc.reduce((s, x) => s + x.z, 0) / bloc.length,
      n: bloc.length,
    });
    i = j + 1;
  }

  console.log("");
  if (!paliers.length) {
    console.log("Aucun palier : rien dans cette plage ne se détache de son voisinage sur plusieurs ticks d'affilée.");
  } else {
    console.log(`${paliers.length} zone(s) à regarder sur ta chart, du plus net au moins net :\n`);
    for (const z of [...paliers].sort((a, b) => b.z - a.z)) {
      const milieu = (z.de + z.a) / 2;
      console.log(
        `  ${z.de.toFixed(5)} → ${z.a.toFixed(5)}  ·  milieu ${milieu.toFixed(5)}  ·  ${z.n * PAS} ticks de large  ·  ${z.z >= 0 ? "+" : ""}${z.z.toFixed(2)} σ en moyenne`
      );
    }
  }

  const isoles = situe.filter((x) => fort(x) && !paliers.some((p) => x.p.prix >= p.de && x.p.prix <= p.a)).length;
  console.log(`
${grille.length} prix essayés. C'est beaucoup, et le meilleur de 150 tirages sort
naturellement à deux ou trois écarts-types par pur hasard : seuls les PALIERS
ci-dessus comptent, et ${isoles} pic(s) isolé(s) ont été écartés pour cette raison.

Ces zones sont des endroits à CONFRONTER à ta lecture. Une zone qui ne correspond
à rien de visible sur ta chart doit être jetée : des niveaux posés par une règle
automatique ont été mesurés le 28.11.2026 et valaient huit fois moins que les
tiens.`);
})();
