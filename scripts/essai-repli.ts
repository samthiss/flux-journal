/**
 * Le repli de fin de séance : une grosse tendance se fait-elle rendre ?
 *
 *   npx tsx scripts/essai-repli.ts            # les 7 paires
 *   npx tsx scripts/essai-repli.ts ES         # dès que ES est téléchargé
 *
 * L'observation du trader, le 02.12.2026 : « si une session est dans une
 * grosse tendance, par exemple ES en long, vers 14h tous les acheteurs vont
 * vendre, du coup il va partir un peu à la baisse pendant environ 1 h ».
 *
 * C'est l'INVERSE de l'intraday momentum de la littérature (Gao, Han, Li,
 * Zhou : la première demi-heure prédit la dernière). Ici la tendance ne se
 * prolonge pas, elle se fait rendre. Les deux peuvent coexister — l'une sur la
 * dernière demi-heure, l'autre sur l'heure d'avant — et seule la mesure peut
 * dire laquelle vit sur quel marché.
 *
 * Ce qui est mesuré, sans jouer aucune stratégie et sans choisir de réglage :
 *
 *   Pour chaque heure H de la séance, on garde les séances où le prix a
 *   beaucoup bougé depuis l'ouverture de la partie de jour — au moins un
 *   écart-type de ce marché, donc un seuil propre à lui et non un nombre de
 *   ticks arbitraire. Puis on regarde l'heure SUIVANTE, comptée dans le sens
 *   de la tendance :
 *
 *     - « contre » : la part des séances où l'heure suivante va contre la
 *       tendance. Au-dessus de 50 %, le repli existe.
 *     - « ticks » : le mouvement moyen de cette heure, dans le sens de la
 *       tendance. Négatif = ça rend.
 *
 * Et la même mesure SANS le filtre de tendance est imprimée à côté : si le
 * repli est aussi fort sur toutes les séances, ce n'est pas la tendance qui
 * le produit, c'est l'heure.
 *
 * L'heure n'est pas supposée : toutes sont balayées, et c'est le tableau qui
 * dit laquelle sort du lot — « vers 14h » se vérifie, il ne se postule pas.
 */
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

/** Les heures de Chicago testées comme pivot. */
const HEURES = [8, 9, 10, 11, 12, 13, 14, 15];

/** Où commence la partie de jour, par marché : les grains à 8h30, le reste à 2h. */
const OUVERTURE: Record<string, [number, number]> = {
  ZS: [8, 30], ZW: [8, 30], ZC: [8, 30], ZM: [8, 30], ZL: [8, 30],
  ZN: [7, 0], ZB: [7, 0],
  ES: [8, 30], NQ: [8, 30], YM: [8, 30], RTY: [8, 30],
};
const ouvertureDe = (sym: string): [number, number] => OUVERTURE[sym] ?? [2, 0];

/** Les sources Databento connues, au-delà des paires du carnet. */
const SOURCES_EN_PLUS: Record<string, string> = {};

function horloge(t: Float64Array) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  const heures = new Int8Array(t.length);
  const minutes = new Int8Array(t.length);
  const decalages = new Map<number, number>();
  for (let i = 0; i < t.length; i++) {
    const jour = Math.floor(t[i] / 86400000);
    let d = decalages.get(jour);
    if (d === undefined) {
      const p = Object.fromEntries(fmt.formatToParts(t[i]).map((x) => [x.type, x.value]));
      const mur = Number(p.hour) * 60 + Number(p.minute);
      const utc = Math.floor((t[i] % 86400000) / 60000);
      d = (((mur - utc) % 1440) + 1440) % 1440;
      decalages.set(jour, d);
    }
    const m = (Math.floor(t[i] / 60000) + d) % 1440;
    heures[i] = Math.floor(m / 60);
    minutes[i] = m % 60;
  }
  return { heures, minutes };
}

const variance = (x: number[]) => {
  if (x.length < 2) return 0;
  const m = x.reduce((a, v) => a + v, 0) / x.length;
  return x.reduce((a, v) => a + (v - m) ** 2, 0) / (x.length - 1);
};
const pct = (a: number, b: number) => (b ? (100 * a) / b : 0);

(async () => {
  const demandes = process.argv.slice(2).length ? process.argv.slice(2).map((s) => s.toUpperCase()) : Object.keys(PAIRS);

  for (const symbole of demandes) {
    const source = PAIRS[symbole]?.source ?? SOURCES_EN_PLUS[symbole];
    const spec = CONTRACTS[symbole];
    if (!source || !spec) {
      console.log(`${symbole} : pas de fichier Databento connu. Télécharge-le (GLBX.MDP3, ${symbole}.FUT, schéma ohlcv-1m) puis ajoute-le à SOURCES_EN_PLUS.`);
      continue;
    }
    const b = bars(symbole, source) as unknown as Barres;
    const { heures, minutes } = horloge(b.t);
    const tk = spec.tickSize;

    // Les séances du moteur : 17h Chicago à 17h.
    const seances: { de: number; a: number }[] = [];
    let jour = NaN;
    for (let i = 0; i < b.t.length; i++) {
      const j = Math.floor((b.t[i] + 2 * 3600000) / 86400000);
      if (j !== jour) {
        if (seances.length) seances[seances.length - 1].a = i;
        seances.push({ de: i, a: b.t.length });
        jour = j;
      }
    }
    const barreA = (s: { de: number; a: number }, h: number, m = 0) => {
      for (let i = s.de; i < s.a; i++) if (heures[i] === h && minutes[i] >= m) return i;
      return -1;
    };

    const [oh, om] = ouvertureDe(symbole);
    console.log(`\n──── ${symbole} · ouverture de jour ${oh}h${om ? om : "00"} CT · ${seances.length} séances ────`);
    console.log("  H  │ toutes les séances        │ seulement les grosses tendances");
    console.log("     │ contre    ticks       n   │ contre    ticks       n     seuil");
    console.log("  ───┼───────────────────────────┼────────────────────────────────────");

    for (const H of HEURES) {
      /** Par séance : la tendance jusqu'à H, et l'heure suivante dans son sens. */
      const cas: { tendance: number; suite: number; t: number }[] = [];
      for (const s of seances) {
        const i0 = barreA(s, oh, om);
        const iH = barreA(s, H);
        const iFin = barreA(s, H + 1);
        if (i0 < 0 || iH < 0 || iFin < 0 || iH <= i0) continue;
        const tendance = (b.c[iH] - b.o[i0]) / tk;
        if (tendance === 0) continue;
        // L'heure suivante, comptée dans le sens de la tendance.
        const suite = ((b.c[iFin] - b.c[iH]) / tk) * Math.sign(tendance);
        cas.push({ tendance, suite, t: b.t[iH] });
      }
      if (cas.length < 30) {
        console.log(`  ${String(H).padStart(2)}h │ moins de 30 séances utilisables`);
        continue;
      }
      const sigma = Math.sqrt(variance(cas.map((x) => Math.abs(x.tendance))));
      const moyenne = cas.reduce((a, x) => a + Math.abs(x.tendance), 0) / cas.length;
      const seuil = moyenne + sigma;
      const gros = cas.filter((x) => Math.abs(x.tendance) >= seuil);

      /*
        Les deux moitiés de l'année, séparément. C'est le seul garde-fou qui
        vaille ici : l'heure est choisie parmi huit, donc le meilleur chiffre
        d'un marché est à peu près ce que le hasard donne. Une heure qui tient
        sur les deux moitiés, c'est autre chose.
      */
      const milieu = (b.t[0] + b.t[b.t.length - 1]) / 2;
      const moitie = (l: { suite: number; t: number }[]) =>
        l.length ? `${pct(l.filter((x) => x.suite < 0).length, l.length).toFixed(0)} %/${l.length}` : "—";
      const ligne = (l: { suite: number }[]) =>
        l.length
          ? `${pct(l.filter((x) => x.suite < 0).length, l.length).toFixed(0).padStart(5)} % ` +
            `${(l.reduce((a, x) => a + x.suite, 0) / l.length).toFixed(1).padStart(8)} tk ` +
            `${String(l.length).padStart(5)}`
          : "          —              0";
      const h1 = gros.filter((x) => x.t < milieu);
      const h2 = gros.filter((x) => x.t >= milieu);
      console.log(
        `  ${String(H).padStart(2)}h │ ${ligne(cas)}   │ ${ligne(gros)}   ≥ ${String(seuil.toFixed(0)).padStart(3)} tk · ` +
          `moitiés ${moitie(h1).padStart(7)} → ${moitie(h2).padStart(7)}`
      );
    }
  }

  console.log(`
Comment lire :

  « contre »  la part des séances où l'heure qui suit H va CONTRE la tendance.
              50 % = le marché ne dit rien. Au-dessus, le repli existe.
  « ticks »   le mouvement moyen de cette heure, compté dans le sens de la
              tendance. Négatif = la tendance se fait rendre.

  Les deux colonnes de droite ne gardent que les séances dont la tendance
  jusqu'à H dépasse la moyenne d'un écart-type — les « grosses tendances ».

  Ce qu'il faut pour que l'observation tienne : la colonne de droite nettement
  au-dessus de celle de gauche. Si les deux se ressemblent, ce n'est pas la
  tendance qui produit le repli, c'est l'heure — et une heure se trade sans
  avoir à juger d'une tendance.`);
})();
