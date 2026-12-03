/**
 * Les bords des bosses de volume comme zones : l'idée du trader, 03.12.2026.
 *
 *   npx tsx scripts/essai-bosses.ts            # les 7 paires
 *   npx tsx scripts/essai-bosses.ts ZW 6E
 *
 * Il faut d'abord : npx tsx scripts/databento-profil.ts
 *
 * L'idée, telle qu'il l'a posée : « tracer une zone sur le haut et le bas de
 * la bosse de volume, puis quand le marché arrive dans une des zones, attendre
 * que le marché ait de gros volumes dans la zone en M1 et que le marché soit
 * en dehors de la VA ».
 *
 * Ce qui est mesuré ici n'est pas une stratégie complète mais la question qui
 * la précède : **le setup a-t-il un edge ?** On prend chaque arrivée du prix
 * sur un bord de bosse, on joue le rejet (entrée sur le bord, SL et TP1 du
 * réglage retenu de la paire) et on regarde ce que chaque condition ajoute.
 *
 *   touches          toutes les arrivées sur un bord de bosse
 *   + volume         celles dont la minute d'arrivée a un gros volume
 *   + hors VA        celles dont le bord est hors de la Value Area composite
 *   + les deux       l'idée complète
 *
 * Trois choses sans lesquelles la mesure ne vaudrait rien :
 *
 *  1. Le composite est GLISSANT : les bosses d'une séance viennent des 30
 *     séances PRÉCÉDENTES. Prendre le composite d'aujourd'hui pour trader
 *     l'année serait connaître l'avenir — et c'est aussi ce que le trader fait
 *     en vrai, il redessine ses zones de temps en temps.
 *  2. Le seuil de « gros volume » est lui aussi glissant, et par HEURE : une
 *     minute de 500 contrats est énorme à 3h du matin et banale à 8h30. Le
 *     seuil est la médiane de la même heure sur les 30 séances précédentes.
 *  3. L'année est coupée en deux et les deux moitiés sont imprimées. Un edge
 *     qui n'existe que dans une moitié n'est pas un edge.
 *
 * Les règles du compte sont appliquées : un trade par séance et par zone, les
 * heures exclues de la paire, et le SL/TP1 de son réglage retenu. Quand le SL
 * et le TP1 sont touchés dans la même minute, c'est le SL qui compte — on ne
 * sait pas dans quel ordre, et se tromper du bon côté gonflerait tout.
 */
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { sessionDay } from "@/lib/databento/engine";
import { volumes } from "@/lib/databento/vwap";
import { valueArea } from "@/lib/databento/trades";
import { montagnes } from "@/lib/databento/relief";
import { PAIRS } from "./pairs-table";

type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

const CACHE = path.join(tmpdir(), "flux-databento");
/** Combien de séances dans le composite glissant. */
const FENETRE = Number(process.env.FENETRE) || 30;
/** Combien de fois la minute médiane de la même heure pour parler de gros volume. */
const FOIS = Number(process.env.FOIS) || 3;
/** Combien de minutes au plus on laisse au trade pour se résoudre. */
const DUREE = Number(process.env.DUREE) || 240;
/** Les frais par contrat et par aller-retour, comme dans le carnet. */
const FRAIS = Number(process.env.FRAIS) || 4.5;
/**
 * Le sens joué. +1 = le rejet : le prix arrive sur le bord d'en haut, on
 * attend qu'il rebondisse. −1 = la cassure, le contraire. Le trader n'avait
 * pas précisé, donc les deux se mesurent — condamner une idée par le mauvais
 * côté serait la pire des erreurs ici.
 */
const SENS = Number(process.env.SENS) === -1 ? -1 : 1;
/** DETAIL=5 imprime les 5 premiers setups en clair, pour voir ce qui est joué. */
const DETAIL = Number(process.env.DETAIL) || 0;

/** L'heure de Chicago de chaque bougie, décalage mesuré une fois par jour. */
function heuresCT(t: Float64Array) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  const out = new Int8Array(t.length);
  const dec = new Map<number, number>();
  for (let i = 0; i < t.length; i++) {
    const j = Math.floor(t[i] / 86400000);
    let d = dec.get(j);
    if (d === undefined) {
      const p = Object.fromEntries(fmt.formatToParts(t[i]).map((x) => [x.type, x.value]));
      d = (((Number(p.hour) * 60 + Number(p.minute) - Math.floor((t[i] % 86400000) / 60000)) % 1440) + 1440) % 1440;
      dec.set(j, d);
    }
    out[i] = Math.floor(((Math.floor(t[i] / 60000) + d) % 1440) / 60);
  }
  return out;
}

type Essai = { gagne: boolean; ticks: number; volFort: boolean; horsVA: boolean; t: number };

const med = (l: number[]) => (l.length ? [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] : NaN);

/** Les lots du plan, pour que les dollars soient comparables au carnet. */
const LOTS = 2;

/**
 * Une ligne du tableau. `mois` est la durée de l'échantillon, pour que les
 * dollars soient des dollars par mois et non un total d'un an qu'on comparerait
 * à tort au carnet.
 *
 * Les frais sont retirés : sans eux, une espérance de deux ticks a l'air d'un
 * résultat alors qu'elle en paie une partie.
 */
function resume(nom: string, l: Essai[], tout: number, valeurTick: number, mois: number) {
  if (!l.length) return `  ${nom.padEnd(14)} ${"0".padStart(5)} trades`;
  const g = l.filter((x) => x.gagne).length;
  const somme = l.reduce((a, x) => a + x.ticks, 0);
  const dollars = somme * valeurTick * LOTS - l.length * FRAIS * LOTS;
  return (
    `  ${nom.padEnd(14)} ${String(l.length).padStart(5)} trades ` +
    `${((100 * l.length) / Math.max(tout, 1)).toFixed(0).padStart(3)} % du total · ` +
    `${((100 * g) / l.length).toFixed(0).padStart(3)} % gagnants · ` +
    `${(somme / l.length).toFixed(1).padStart(6)} ticks · ` +
    `${(dollars / mois).toFixed(0).padStart(6)} $/mois`
  );
}

(async () => {
  const demandes = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PAIRS)).map((s) => s.toUpperCase());

  for (const symbole of demandes) {
    const pair = PAIRS[symbole];
    const spec = CONTRACTS[symbole];
    const f = path.join(CACHE, `${symbole}.ticks.json`);
    if (!pair || !spec) {
      console.log(`${symbole} : pas dans le carnet.`);
      continue;
    }
    if (!existsSync(f)) {
      console.log(`${symbole} : pas de ${symbole}.ticks.json. Lance : npx tsx scripts/databento-profil.ts ${symbole}`);
      continue;
    }
    const parSeance = JSON.parse(readFileSync(f, "utf8")) as Record<string, Record<string, number>>;
    const b = bars(symbole, pair.source) as unknown as Barres;
    const vol = volumes(symbole);
    if (!vol) {
      console.log(`${symbole} : pas de volume par minute. Lance : npx tsx scripts/databento-volume.ts ${symbole}`);
      continue;
    }
    const heures = heuresCT(b.t);
    const tick = spec.tickSize;
    const exclues = new Set(pair.excludeHours);
    const { sl, tp1 } = pair.pick;

    // Les bornes de chaque séance dans les bougies.
    const bornes = new Map<number, { de: number; a: number }>();
    for (let i = 0; i < b.t.length; i++) {
      const d = sessionDay(b.t[i]);
      const e = bornes.get(d);
      if (e) e.a = i;
      else bornes.set(d, { de: i, a: i });
    }
    const jours = [...bornes.keys()].sort((x, y) => x - y).filter((d) => parSeance[String(d)]);

    /*
      La mesure, pour un jeu de zones donné. `zonesDe` reçoit le composite
      glissant et rend les prix à surveiller — c'est le seul point qui change
      entre l'idée testée et son contrôle, donc tout le reste est forcément
      identique. Un contrôle qui passerait par un autre code ne contrôlerait
      rien.
    */
    let detailles = 0;
    const dec = tick < 0.001 ? 5 : tick < 0.1 ? 4 : 2;
    const mesurer = (zonesDe: (relief: ReturnType<typeof montagnes>) => number[]): Essai[] => {
    const essais: Essai[] = [];

    for (let s = FENETRE; s < jours.length; s++) {
      const fenetre = jours.slice(s - FENETRE, s);
      const jour = jours[s];
      const borne = bornes.get(jour)!;

      // Le composite des 30 séances précédentes, tick par tick.
      const composite = new Map<number, number>();
      for (const d of fenetre) {
        for (const [k, v] of Object.entries(parSeance[String(d)])) {
          const kk = Number(k);
          composite.set(kk, (composite.get(kk) ?? 0) + v);
        }
      }
      if (composite.size < 20) continue;
      const va = valueArea(composite);
      if (!va) continue;
      const [, vahTk, valTk] = va;
      const ks = [...composite.keys()].sort((x, y) => x - y);
      const relief = montagnes(composite, ks[0], ks[ks.length - 1], tick, 0.2, 0.5);

      /*
        Les zones : le haut et le bas de chaque bosse. Les bords de deux bosses
        voisines se confondent presque (ils encadrent le même col), donc on
        dédoublonne à quelques ticks près — sinon la même zone compterait deux
        fois et gonflerait l'échantillon.
      */
      const zones = zonesDe(relief);

      /*
        Le seuil de gros volume, par heure, sur les 30 séances précédentes.
        Glissant comme le reste : un seuil calculé sur l'année entière saurait
        à l'avance que telle journée a été agitée.
      */
      const parHeure = new Map<number, number[]>();
      for (const d of fenetre) {
        const bd = bornes.get(d);
        if (!bd) continue;
        for (let i = bd.de; i <= bd.a; i++) {
          const v = vol.get(b.t[i]);
          if (v === undefined || v <= 0) continue;
          const l = parHeure.get(heures[i]);
          if (l) l.push(v);
          else parHeure.set(heures[i], [v]);
        }
      }
      const seuil = new Map<number, number>();
      for (const [h, l] of parHeure) seuil.set(h, FOIS * med(l));

      // Une seule occasion par zone et par séance, comme le plan.
      const faite = new Set<number>();

      for (let i = borne.de; i <= borne.a; i++) {
        if (exclues.has(heures[i])) continue;
        for (let z = 0; z < zones.length; z++) {
          if (faite.has(z)) continue;
          const L = zones[z];
          // L'arrivée : la minute traverse le bord.
          if (b.l[i] > L || b.h[i] < L) continue;
          /*
            Le sens est celui du rejet : si le prix venait d'au-dessus, on
            attend qu'il rebondisse vers le haut. La provenance est lue sur la
            clôture précédente, la seule information disponible à cet instant.
          */
          const avant = i > borne.de ? b.c[i - 1] : b.o[borne.de];
          const dir: 1 | -1 = ((avant >= L ? 1 : -1) * SENS) as 1 | -1;
          faite.add(z);

          const v = vol.get(b.t[i]) ?? 0;
          const volFort = v > 0 && v >= (seuil.get(heures[i]) ?? Infinity);
          const horsVA = L > vahTk * tick || L < valTk * tick;

          // Le trade : entrée sur le bord, SL et TP1 du réglage de la paire.
          const cibleTP = L + dir * tp1 * tick;
          const cibleSL = L - dir * sl * tick;
          let gagne = false;
          let resolu = false;
          for (let j = i; j <= Math.min(borne.a, i + DUREE); j++) {
            const toucheSL = dir === 1 ? b.l[j] <= cibleSL : b.h[j] >= cibleSL;
            const toucheTP = dir === 1 ? b.h[j] >= cibleTP : b.l[j] <= cibleTP;
            // Les deux dans la même minute : le SL compte. On ne sait pas dans
            // quel ordre, et trancher du bon côté gonflerait tout le tableau.
            if (toucheSL) {
              resolu = true;
              break;
            }
            if (toucheTP) {
              gagne = true;
              resolu = true;
              break;
            }
          }
          // Non résolu à la fin de la fenêtre : sorti au prix du moment.
          const fin = Math.min(borne.a, i + DUREE);
          const ticks = resolu ? (gagne ? tp1 : -sl) : ((b.c[fin] - L) * dir) / tick;
          if (DETAIL && detailles < DETAIL) {
            detailles++;
            const quand = new Intl.DateTimeFormat("fr-FR", {
              timeZone: "America/Chicago", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
            }).format(b.t[i]);
            const seuilH = seuil.get(heures[i]) ?? NaN;
            console.log(
              `  ${quand} CT · zone ${L.toFixed(dec)} · le prix venait d'${avant >= L ? "en haut" : "en bas"} → ${dir === 1 ? "ACHAT" : "VENTE"}\n` +
                `      volume de la minute ${v} contre un seuil de ${seuilH.toFixed(0)} → ${volFort ? "GROS VOLUME ✓" : "volume ordinaire ✗"}\n` +
                `      VA du composite ${(valTk * tick).toFixed(dec)} – ${(vahTk * tick).toFixed(dec)} → ${horsVA ? "la zone est HORS VA ✓" : "la zone est dans la VA ✗"}\n` +
                `      TP1 ${cibleTP.toFixed(dec)} · SL ${cibleSL.toFixed(dec)} → ${resolu ? (gagne ? "TP1 touché" : "SL touché") : "ni l'un ni l'autre"} · ${ticks.toFixed(1)} ticks`
            );
          }
          essais.push({ gagne, ticks, volFort, horsVA, t: b.t[i] });
        }
      }
    }
    return essais;
    };

    /*
      L'idée : le haut et le bas de chaque bosse. Les bords de deux bosses
      voisines se confondent presque (ils encadrent le même col), donc on
      dédoublonne à quelques ticks près — sinon la même zone compterait deux
      fois et gonflerait l'échantillon.
    */
    const essais = mesurer((relief) => {
      const z: number[] = [];
      for (const m of relief.sommets) {
        for (const L of [m.de, m.a]) if (!z.some((x) => Math.abs(x - L) < 3 * tick)) z.push(L);
      }
      return z;
    });
    // Le contrôle : ses propres lignes, par le même chemin.
    const siennes = mesurer(() => pair.levels);

    if (!essais.length) {
      console.log(`${symbole} : aucun setup.`);
      continue;
    }
    const milieu = (b.t[0] + b.t[b.t.length - 1]) / 2;
    const h1 = essais.filter((e) => e.t < milieu);
    const h2 = essais.filter((e) => e.t >= milieu);
    const parTicks = (l: Essai[]) => (l.length ? (l.reduce((a, x) => a + x.ticks, 0) / l.length).toFixed(1) : "—");

    const mois = (jours.length - FENETRE) / 21;
    const vt = spec.tickValue;
    console.log(`\n═══ ${symbole} · SL ${sl} / TP1 ${tp1} · ${essais.length} setups · ${mois.toFixed(0)} mois ═══`);
    console.log(resume("touches", essais, essais.length, vt, mois));
    console.log(resume("+ volume", essais.filter((e) => e.volFort), essais.length, vt, mois));
    console.log(resume("+ hors VA", essais.filter((e) => e.horsVA), essais.length, vt, mois));
    const deux = essais.filter((e) => e.volFort && e.horsVA);
    console.log(resume("+ les deux", deux, essais.length, vt, mois));
    console.log(resume("SES LIGNES", siennes, siennes.length, vt, mois));
    console.log(
      `  moitiés (les deux conditions) : ${parTicks(h1.filter((e) => e.volFort && e.horsVA))} → ` +
        `${parTicks(h2.filter((e) => e.volFort && e.horsVA))} ticks par trade ` +
        `(${h1.filter((e) => e.volFort && e.horsVA).length} puis ${h2.filter((e) => e.volFort && e.horsVA).length} trades)`
    );
  }

  console.log(`
Comment lire : « ticks par trade » est l'espérance, SL et TP1 du réglage de la
paire. Le point mort est à 0 avant frais ; avec les frais il faut quelques
ticks de plus, donc une colonne à peine positive ne vaut rien.

Ce qui compte n'est pas qu'une ligne soit positive, c'est que « + les deux »
soit MEILLEUR que « touches » : sinon les conditions n'apportent rien et
l'idée se réduit à trader les bords de bosse sans filtre. Et que les deux
moitiés de l'année aillent dans le même sens.

Composite glissant sur ${FENETRE} séances · gros volume = ${FOIS} × la minute médiane de
la même heure sur ces mêmes séances · ${DUREE} minutes au plus par trade.
FENETRE=, FOIS= et DUREE= règlent les trois.`);
})();
