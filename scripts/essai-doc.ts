/**
 * Les six stratégies du document « Guide Complet des Stratégies de Trading »,
 * mesurées sur les 7 paires du carnet et sous les règles du compte.
 *
 *   npx tsx scripts/essai-doc.ts            # les 7 paires
 *   npx tsx scripts/essai-doc.ts ZS ZW
 *   DETAIL=ZS:MOMENTUM npx tsx scripts/essai-doc.ts ZS   # tous ses réglages
 *
 * Le document donne des fourchettes inventées sur ES, NQ et FDAX. Ici, les
 * mêmes idées sur les marchés que le trader a vraiment, avec ses contraintes :
 * ordres de 2h à 14h Chicago moins ses heures exclues, pas d'entrée à ±10 min
 * d'une 3★ de la paire, un trade par séance et par paire, 4 h maximum en
 * position, tout plat à 16h, commissions réelles, 1 tick de glissement à
 * l'entrée d'un ordre stop et à chaque stop touché.
 *
 * La taille est normalisée au risque : chaque trade est dimensionné pour
 * risquer ~400 $ au stop, dans la limite de 5 contrats — sinon une stratégie
 * à stop serré paraîtrait meilleure juste parce qu'elle risque moins.
 *
 * Deux pièges, tous deux liés aux heures exclues des paires — ZS et ZW
 * n'ouvrent qu'à 8h, 6N saute 2h, 7h et 8h, et les signaux se lisent à 2h :
 *
 *  1. Un ordre stop dont le prix est déjà dépassé quand l'ordre devient
 *     posable ne se remplit PAS à son prix : il part au marché, à l'ouverture
 *     de cette minute. Sinon on s'offre le mouvement de la nuit.
 *  2. Rempli loin de son prix, le trade garde son stop structurel — le bord
 *     du range, le départ du mouvement — donc son risque grandit et sa taille
 *     baisse, et la cible se recalcule sur le risque réel. Déplacer le stop
 *     avec l'entrée reviendrait à courir après le prix sans jamais le payer.
 *
 * Le protocole est celui du doc : le réglage est choisi sur la PREMIÈRE moitié
 * de l'année, puis jugé sur la SECONDE, qu'il n'a pas vue. Le nombre de cases
 * essayées est imprimé, parce que sur 476 d'entre elles le hasard produit des
 * gagnants : c'est le taux de réussite global qui dit s'il y a un signal.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { bars } from "@/lib/databento/load";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

const RISQUE = 400;
const MAX_CONTRATS = 5;
const MAX_HEURES = 4;
const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };
const GRAINS = new Set(["ZS", "ZW", "ZN"]);

type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

/** Heure et minute de Chicago pour chaque barre, par un décalage calculé une fois par jour. */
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

/** Un ordre proposé par une stratégie. */
type Ordre = {
  /** La barre à partir de laquelle l'ordre est posé. */
  des: number;
  dir: 1 | -1;
  /** « stop » : au-delà du prix, dans le sens. « limite » : avant le prix. */
  genre: "stop" | "limite";
  prix: number;
  /** Le stop, soit à un prix de structure, soit à une distance de l'entrée. */
  stopPrix?: number;
  stopTicks?: number;
  /** La cible, soit un prix, soit un multiple du risque réel. */
  ciblePrix?: number;
  cibleR?: number;
};

type Trade = {
  t: number;
  pnl: number;
  lots: number;
  gagnant: boolean;
  /** Comment il s'est terminé, les ticks pris, le risque réel et la durée. */
  out: "SL" | "TP" | "TEMPS";
  ticks: number;
  risque: number;
  minutes: number;
};

function jouer(
  b: Barres,
  ordres: Ordre[],
  de: number,
  a: number,
  tick: number,
  valeur: number,
  symbole: string,
  ouvrable: Uint8Array,
  flat: number,
  plafondTicks: number
): Trade | null {
  const eps = tick * 1e-3;
  // Les remplissages possibles, un par ordre : c'est le plus tôt qui a lieu.
  type Rempli = { i: number; o: Ordre; prix: number };
  const candidats: Rempli[] = [];
  for (const o of ordres) {
    for (let i = Math.max(o.des, de); i < a; i++) {
      if (!ouvrable[i]) continue;
      // Déjà au-delà à l'ouverture de la minute : au marché, pas au prix voulu.
      const auDela = o.dir === 1 ? b.o[i] >= o.prix - eps : b.o[i] <= o.prix + eps;
      if (o.genre === "stop" ? auDela : !auDela) {
        candidats.push({ i, o, prix: b.o[i] });
        break;
      }
      const touche =
        o.genre === "stop"
          ? o.dir === 1
            ? b.h[i] >= o.prix - eps
            : b.l[i] <= o.prix + eps
          : o.dir === 1
            ? b.l[i] <= o.prix - tick + eps
            : b.h[i] >= o.prix + tick - eps;
      if (touche) {
        candidats.push({ i, o, prix: o.prix });
        break;
      }
    }
  }
  if (!candidats.length) return null;
  const { i: fill, o, prix: rempli } = candidats.reduce((x, c) => (c.i < x.i ? c : x));
  // Un ordre stop part au marché : un tick contre soi. Une limite est prise au
  // prix, puisqu'on a exigé que le marché la traverse d'un tick.
  const entree = o.genre === "stop" ? rempli + o.dir * tick : rempli;

  let stop = o.stopPrix ?? entree - o.dir * o.stopTicks! * tick;
  // Jamais plus que ce qu'un seul contrat peut risquer.
  if (Math.abs(entree - stop) / tick > plafondTicks) stop = entree - o.dir * plafondTicks * tick;
  // Le prix est déjà passé de l'autre côté du stop : il n'y a pas de trade.
  if ((o.dir === 1 ? entree - stop : stop - entree) <= tick) return null;
  const r = Math.abs(entree - stop);
  const cible = o.ciblePrix ?? (o.cibleR !== undefined ? entree + o.dir * o.cibleR * r : null);
  // Une cible déjà derrière le prix d'entrée : rien à prendre.
  if (cible !== null && (o.dir === 1 ? cible <= entree : cible >= entree)) return null;

  const ticksRisque = r / tick;
  const lots = Math.max(1, Math.min(MAX_CONTRATS, Math.floor(RISQUE / (ticksRisque * valeur))));
  const limite = Math.min(b.t[fill] + MAX_HEURES * 3600000, flat);
  const sortie = (j: number, p: number, glisse: number, out: Trade["out"]): Trade => {
    const ticks = (o.dir * (p - entree)) / tick - glisse;
    return {
      t: b.t[fill], lots, out, ticks, risque: ticksRisque, minutes: (b.t[j] - b.t[fill]) / 60000,
      gagnant: ticks > 0, pnl: ticks * valeur * lots - FRAIS[symbole] * lots,
    };
  };
  for (let j = fill; j < a && b.t[j] <= limite; j++) {
    const contre = o.dir === 1 ? b.l[j] <= stop + eps : b.h[j] >= stop - eps;
    const pour = cible !== null && (o.dir === 1 ? b.h[j] >= cible - eps : b.l[j] <= cible + eps);
    // Le stop d'abord : à l'intérieur d'une minute on ne sait pas l'ordre, et
    // le compter en sa faveur serait se mentir.
    if (contre) return sortie(j, stop, 1, "SL");
    if (pour) return sortie(j, cible!, 0, "TP");
  }
  let fin = fill;
  for (let j = fill; j < a && b.t[j] <= limite; j++) fin = j;
  return sortie(fin, b.c[fin], 0, "TEMPS");
}

/** Le pnl de chaque séance : ce qu'il faut pour additionner deux stratégies. */
function parSeance(trades: Trade[]) {
  const jours = new Map<number, number>();
  for (const t of trades) {
    const j = Math.floor((t.t + 2 * 3600000) / 86400000);
    jours.set(j, (jours.get(j) ?? 0) + t.pnl);
  }
  return jours;
}

/** Le drawdown de fin de séance d'une suite de journées. */
function ddDe(jours: Map<number, number>) {
  let eq = 0, haut = 0, dd = 0, pire = 0;
  for (const [, v] of [...jours.entries()].sort((x, y) => x[0] - y[0])) {
    eq += v;
    if (eq > haut) haut = eq;
    if (haut - eq > dd) dd = haut - eq;
    if (v < pire) pire = v;
  }
  return { dd, pire, total: eq };
}

function stats(trades: Trade[], mois: number) {
  const jours = new Map<number, number>();
  for (const t of trades) {
    const j = Math.floor((t.t + 2 * 3600000) / 86400000);
    jours.set(j, (jours.get(j) ?? 0) + t.pnl);
  }
  let eq = 0, haut = 0, dd = 0, pire = 0;
  for (const [, v] of [...jours.entries()].sort((x, y) => x[0] - y[0])) {
    eq += v;
    if (eq > haut) haut = eq;
    if (haut - eq > dd) dd = haut - eq;
    if (v < pire) pire = v;
  }
  return {
    n: trades.length,
    gagnants: trades.length ? trades.filter((t) => t.gagnant).length / trades.length : 0,
    mois: eq / mois,
    dd,
    pire,
    lots: trades.length ? trades.reduce((s, t) => s + t.lots, 0) / trades.length : 0,
  };
}

(async () => {
  const symboles = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PAIRS)).map((s) => s.toUpperCase());
  type Ligne = { symbole: string; strategie: string; reglage: string; h1: ReturnType<typeof stats>; h2: ReturnType<typeof stats>; tout: ReturnType<typeof stats>; jours: Map<number, number> };
  const lignes: Ligne[] = [];
  const lignesTrades: { symbole: string; strategie: string; reglage: string; trades: Trade[]; h1n: number; h1mois: number }[] = [];

  for (const symbole of symboles) {
    const pair = PAIRS[symbole];
    const spec = CONTRACTS[symbole];
    const b = bars(symbole, pair.source) as unknown as Barres;
    const tick = spec.tickSize;
    const { heures, minutes } = horloge(b.t);
    const devises = newsCurrencies(symbole);
    const events = await getHighImpactBetween(new Date(b.t[0] - 864e5), new Date(b.t[b.t.length - 1] + 864e5), devises);
    if (!events) throw new Error("calendrier illisible");

    const ouvrable = new Uint8Array(b.t.length);
    const exclues = new Set(pair.excludeHours);
    const news = events.map((e) => e.at).sort((x, y) => x - y);
    for (let i = 0; i < b.t.length; i++) {
      const h = heures[i];
      if (h < 2 || h >= 14 || exclues.has(h)) continue;
      let bloque = false;
      for (const at of news) {
        if (at < b.t[i] - 600000) continue;
        if (at > b.t[i] + 600000) break;
        bloque = true;
        break;
      }
      if (!bloque) ouvrable[i] = 1;
    }

    // Les séances, découpées comme le moteur : 17h Chicago à 17h.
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
    const extremes = (de: number, a: number) => {
      let hi = -Infinity, lo = Infinity;
      for (let i = de; i < a; i++) {
        if (b.h[i] > hi) hi = b.h[i];
        if (b.l[i] < lo) lo = b.l[i];
      }
      return { hi, lo };
    };
    const ouverture = GRAINS.has(symbole) ? [8, 30] : [2, 0];
    const plafondTicks = RISQUE / spec.tickValue;
    const milieu = (b.t[0] + b.t[b.t.length - 1]) / 2;
    const moisTotal = (b.t[b.t.length - 1] - b.t[0]) / (30.44 * 864e5);

    const essai = (strategie: string, reglage: string, propose: (s: { de: number; a: number }, k: number) => Ordre[]) => {
      const trades: Trade[] = [];
      for (let k = 1; k < seances.length; k++) {
        const s = seances[k];
        const i16 = barreA(s, 16);
        const flat = i16 < 0 ? b.t[s.a - 1] : b.t[i16];
        const ordres = propose(s, k);
        if (!ordres.length) continue;
        const tr = jouer(b, ordres, s.de, s.a, tick, spec.tickValue, symbole, ouvrable, flat, plafondTicks);
        if (tr) trades.push(tr);
      }
      lignes.push({
        symbole, strategie, reglage,
        h1: stats(trades.filter((t) => t.t < milieu), moisTotal / 2),
        h2: stats(trades.filter((t) => t.t >= milieu), moisTotal / 2),
        tout: stats(trades, moisTotal),
        jours: parSeance(trades),
      });
      lignesTrades.push({ symbole, strategie, reglage, trades, h1n: trades.filter((t) => t.t < milieu).length, h1mois: stats(trades.filter((t) => t.t < milieu), moisTotal / 2).mois });
    };

    const Rde = (c: "1.5R" | "2R") => (c === "1.5R" ? 1.5 : 2);

    // ---- 1. Opening Range Breakout ----
    for (const R of [15, 30, 60])
      for (const quelStop of ["autre", "milieu"] as const)
        for (const cible of ["1.5R", "2R", "seance"] as const)
          essai("ORB", `${R}min stop ${quelStop} cible ${cible}`, (s) => {
            const i0 = barreA(s, ouverture[0], ouverture[1]);
            if (i0 < 0) return [];
            let i1 = i0;
            while (i1 < s.a && b.t[i1] - b.t[i0] < R * 60000) i1++;
            if (i1 >= s.a) return [];
            const { hi, lo } = extremes(i0, i1);
            if (!Number.isFinite(hi) || hi <= lo) return [];
            const mid = (hi + lo) / 2;
            const mk = (dir: 1 | -1): Ordre => ({
              des: i1, dir, genre: "stop",
              prix: dir === 1 ? hi + tick : lo - tick,
              stopPrix: quelStop === "autre" ? (dir === 1 ? lo : hi) : mid,
              ...(cible === "seance" ? {} : { cibleR: Rde(cible) }),
            });
            return [mk(1), mk(-1)];
          });

    // ---- 2. Cassure du plus haut / plus bas récent ----
    for (const N of [10, 20, 50])
      for (const cible of ["1.5R", "2R"] as const)
        essai("CASSURE", `${N} h cible ${cible}`, (s) => {
          const i0 = barreA(s, 2);
          if (i0 < 0) return [];
          let de = i0;
          while (de > 0 && b.t[i0] - b.t[de] < N * 3600000) de--;
          const { hi, lo } = extremes(de, i0);
          if (!Number.isFinite(hi) || hi <= lo) return [];
          const mk = (dir: 1 | -1): Ordre => ({
            des: i0, dir, genre: "stop",
            prix: dir === 1 ? hi + tick : lo - tick,
            stopPrix: dir === 1 ? lo : hi,
            cibleR: Rde(cible),
          });
          return [mk(1), mk(-1)];
        });

    // ---- 3. Momentum pur ----
    /*
      `lecture` : à quelle heure le mouvement est lu. 2h est l'heure du plan,
      mais ZS et ZW n'ouvrent qu'à 8h et 6N saute 2h : le signal serait lu six
      heures avant que l'ordre puisse partir. « ouverture » lit le mouvement à
      la première heure où la paire peut vraiment trader — c'est la version
      honnête, et si seule la première marche, c'est le décalage qui gagne,
      pas le momentum.
    */
    const premiereHeure = (() => {
      for (let h = 2; h < 14; h++) if (!exclues.has(h)) return h;
      return 2;
    })();
    /*
      `entre2h` : ce que le prix a fait ENTRE la lecture du signal et l'heure
      où l'ordre peut partir. Sur ZS il y a six heures d'écart, et c'est là que
      se joue la nature de la règle. « repli » ne prend que les séances où le
      prix est revenu contre le signal : ce n'est plus du momentum, c'est un
      achat de repli — le mécanisme des zones. « suite » ne prend que celles
      où il a continué : du momentum pour de vrai.
    */
    /*
      `attente` : à partir de quelle heure l'ordre peut partir. « libre » =
      dès que la paire le permet — sur ZS c'est 8h, six heures après le
      signal, et c'est ce décalage qui gagne. « 8h » force la même attente
      sur TOUTES les paires, sans quoi la comparaison n'en est pas une : ZW
      peut trader à 2h, donc son signal et son entrée se confondent et elle
      teste autre chose que ZS.
    */
    for (const lecture of ["2h", "ouverture"] as const)
    for (const attente of ["libre", "8h"] as const)
    for (const entre2h of ["tout", "repli", "suite"] as const)
    for (const M of [5, 10, 20])
      for (const seuil of [1, 2])
        for (const cible of ["1.5R", "2R"] as const)
          essai("MOMENTUM", `lu ${lecture === "2h" ? "2h" : `${premiereHeure}h`} ${attente === "8h" ? "→8h" : "→libre"} ${entre2h}, ${M}h >${seuil}×, ${cible}`, (s) => {
            const i0 = barreA(s, lecture === "2h" ? 2 : premiereHeure);
            if (i0 < 0) return [];
            const iAttente = attente === "8h" ? barreA(s, 8) : i0;
            if (iAttente < 0) return [];
            let de = i0;
            while (de > 0 && b.t[i0] - b.t[de] < M * 3600000) de--;
            const bouge = (b.c[i0] - b.c[de]) / tick;
            if (Math.abs(bouge) < seuil * pair.pick.sl) return [];
            const dir: 1 | -1 = bouge > 0 ? 1 : -1;
            // La première minute où l'ordre peut vraiment partir.
            let iOuvre = Math.max(i0, iAttente);
            while (iOuvre < s.a && !ouvrable[iOuvre]) iOuvre++;
            if (iOuvre >= s.a) return [];
            if (entre2h !== "tout") {
              const depuis = (b.o[iOuvre] - b.c[i0]) * dir;
              if (entre2h === "repli" ? depuis >= 0 : depuis <= 0) return [];
            }
            // Au marché dès l'ouverture des heures, stop au départ du mouvement.
            return [{ des: Math.max(i0, iAttente), dir, genre: "stop", prix: b.c[i0], stopPrix: b.c[de], cibleR: Rde(cible) }];
          });

    // ---- 4. Gap d'ouverture ----
    for (const minGap of [0.5, 1, 2])
      for (const mode of ["fade", "suite"] as const)
        for (const partStop of [0.5, 1])
          essai("GAP", `> ${minGap} × stop, ${mode}, stop ${partStop * 100} % du gap`, (s, k) => {
            const i0 = barreA(s, ouverture[0], ouverture[1]);
            if (i0 < 0) return [];
            const veille = seances[k - 1];
            const iv = barreA(veille, 16);
            const cloture = b.c[(iv < 0 ? veille.a : iv) - 1];
            const gap = (b.o[i0] - cloture) / tick;
            if (Math.abs(gap) < minGap * pair.pick.sl) return [];
            const dir: 1 | -1 = mode === "fade" ? (gap > 0 ? -1 : 1) : gap > 0 ? 1 : -1;
            return [{
              des: i0, dir, genre: "stop", prix: b.o[i0],
              stopTicks: Math.abs(gap) * partStop,
              ...(mode === "fade" ? { ciblePrix: cloture } : { cibleR: 1.5 }),
            }];
          });

    // ---- 5. Fade de l'extrême de séance ----
    for (const apres of [2, 4])
      for (const audela of [0.5, 1])
        for (const cible of ["milieu", "cloture"] as const)
          essai("FADE", `après ${apres} h, stop ${audela} × au-delà, cible ${cible}`, (s, k) => {
            const i0 = barreA(s, 2);
            if (i0 < 0) return [];
            let i1 = i0;
            while (i1 < s.a && b.t[i1] - b.t[i0] < apres * 3600000) i1++;
            if (i1 >= s.a) return [];
            const { hi, lo } = extremes(i0, i1);
            if (!Number.isFinite(hi) || hi <= lo) return [];
            const veille = seances[k - 1];
            const iv = barreA(veille, 16);
            const cloture = b.c[(iv < 0 ? veille.a : iv) - 1];
            const mid = (hi + lo) / 2;
            const mk = (dir: 1 | -1): Ordre => ({
              des: i1, dir, genre: "limite",
              prix: dir === 1 ? lo : hi,
              stopTicks: audela * pair.pick.sl,
              ciblePrix: cible === "milieu" ? mid : cloture,
            });
            return [mk(1), mk(-1)];
          });

    // ---- 6. Plus haut / plus bas de la veille ----
    for (const mode of ["cassure", "fade"] as const)
      for (const audela of [0.5, 1])
        for (const cible of ["1.5R", "2R", "oppose"] as const)
          essai("VEILLE", `${mode}, stop ${audela} × stop, cible ${cible}`, (s, k) => {
            const veille = seances[k - 1];
            const { hi, lo } = extremes(veille.de, veille.a);
            if (!Number.isFinite(hi) || hi <= lo) return [];
            const i0 = barreA(s, 2);
            if (i0 < 0) return [];
            const mk = (dir: 1 | -1): Ordre =>
              mode === "cassure"
                ? {
                    des: i0, dir, genre: "stop",
                    prix: dir === 1 ? hi + tick : lo - tick,
                    stopTicks: audela * pair.pick.sl,
                    ...(cible === "oppose" ? { ciblePrix: dir === 1 ? lo : hi } : { cibleR: Rde(cible) }),
                  }
                : {
                    des: i0, dir, genre: "limite",
                    prix: dir === 1 ? lo : hi,
                    stopTicks: audela * pair.pick.sl,
                    ...(cible === "oppose" ? { ciblePrix: dir === 1 ? hi : lo } : { cibleR: Rde(cible) }),
                  };
            return [mk(1), mk(-1)];
          });

    process.stdout.write(`${symbole} `);
  }
  console.log("\n");

  const STRATS = ["ORB", "CASSURE", "MOMENTUM", "GAP", "FADE", "VEILLE"];
  console.log(`${lignes.length} cases essayées (paire × stratégie × réglage).\n`);

  // DETAIL=ZS:MOMENTUM imprime tous les réglages d'une case : c'est le
  // voisinage qui dit si un bon chiffre est un réglage ou un hasard.
  const detail = process.env.DETAIL;
  if (detail) {
    const [sym, strat] = detail.toUpperCase().split(":");
    console.log(`──── ${sym} · ${strat} · tous les réglages ────`);
    for (const l of lignes.filter((x) => x.symbole === sym && x.strategie === strat))
      console.log(
        `  ${l.reglage.padEnd(34)} ${String(l.tout.n).padStart(3)} tr · ${(100 * l.tout.gagnants).toFixed(0).padStart(3)} % · ` +
          `1re ${l.h1.mois.toFixed(0).padStart(6)} → 2e ${l.h2.mois.toFixed(0).padStart(6)} $/mois · DD ${l.tout.dd.toFixed(0).padStart(5)}`
      );
    console.log("");
  }

  // TRACE=ZS:MOMENTUM imprime le portrait du meilleur réglage de la case :
  // comment les trades finissent, ce qu'ils risquent, combien de temps ils
  // durent. C'est ce qu'il faut pour trader la règle à la main.
  const trace = process.env.TRACE;
  if (trace) {
    const [sym, strat] = trace.toUpperCase().split(":");
    const cand = lignesTrades.filter((x) => x.symbole === sym && x.strategie === strat && x.h1n >= 10);
    if (cand.length) {
      const best = cand.reduce((x, c) => (c.h1mois > x.h1mois ? c : x));
      const tr = best.trades;
      console.log(`──── ${sym} · ${strat} · ${best.reglage} ────`);
      const par = (o: Trade["out"]) => tr.filter((t) => t.out === o);
      for (const o of ["TP", "SL", "TEMPS"] as const) {
        const g = par(o);
        if (!g.length) continue;
        console.log(
          `  ${o.padEnd(6)} ${String(g.length).padStart(3)} trades (${((100 * g.length) / tr.length).toFixed(0)} %) · ` +
            `${(g.reduce((a, t) => a + t.pnl, 0)).toFixed(0).padStart(6)} $ · ` +
            `moyenne ${(g.reduce((a, t) => a + t.ticks, 0) / g.length).toFixed(1)} tk · ` +
            `${(g.reduce((a, t) => a + t.minutes, 0) / g.length).toFixed(0)} min en position`
        );
      }
      const gagnants = tr.filter((t) => t.gagnant);
      const perdants = tr.filter((t) => !t.gagnant);
      console.log(
        `  gagnants ${gagnants.length}/${tr.length} = ${((100 * gagnants.length) / tr.length).toFixed(0)} % · ` +
          `gain moyen ${(gagnants.reduce((a, t) => a + t.pnl, 0) / gagnants.length).toFixed(0)} $ · ` +
          `perte moyenne ${(perdants.reduce((a, t) => a + t.pnl, 0) / perdants.length).toFixed(0)} $ · ` +
          `espérance ${(tr.reduce((a, t) => a + t.pnl, 0) / tr.length).toFixed(0)} $/trade`
      );
      // Les sorties au temps, séparées : c'est là que se joue le taux.
      const tps = tr.filter((t) => t.out === "TEMPS");
      console.log(
        `  dont sorties à 4 h : ${tps.filter((t) => t.gagnant).length} gagnantes / ${tps.filter((t) => !t.gagnant).length} perdantes`
      );
      const risques = tr.map((t) => t.risque).sort((a, c) => a - c);
      console.log(`  risque pris : médiane ${risques[risques.length >> 1].toFixed(0)} tk · mini ${risques[0].toFixed(0)} · maxi ${risques[risques.length - 1].toFixed(0)}`);
      console.log(`  durée : médiane ${[...tr.map((t) => t.minutes)].sort((a, c) => a - c)[tr.length >> 1].toFixed(0)} min · maxi ${Math.max(...tr.map((t) => t.minutes)).toFixed(0)}`);
      console.log(`  pire trade ${Math.min(...tr.map((t) => t.pnl)).toFixed(0)} $ · meilleur ${Math.max(...tr.map((t) => t.pnl)).toFixed(0)} $`);
      const mois = new Map<string, number>();
      for (const t of tr) {
        const k = new Date(t.t).toISOString().slice(0, 7);
        mois.set(k, (mois.get(k) ?? 0) + t.pnl);
      }
      const liste = [...mois.entries()].sort();
      console.log(`  mois positifs : ${liste.filter(([, v]) => v > 0).length} / ${liste.length}`);
      console.log("  " + liste.map(([k, v]) => `${k.slice(5)} ${v >= 0 ? "+" : ""}${v.toFixed(0)}`).join(" · "));
      console.log("");
    }
  }

  let tenues = 0;
  let choisies = 0;
  const retenues: Ligne[] = [];
  for (const symbole of symboles) {
    console.log(`──── ${symbole} ────`);
    for (const strat of STRATS) {
      const cand = lignes.filter((l) => l.symbole === symbole && l.strategie === strat && l.h1.n >= 10);
      if (!cand.length) {
        console.log(`  ${strat.padEnd(9)}   aucun réglage avec 10 trades sur la 1re moitié`);
        continue;
      }
      const best = cand.reduce((x, c) => (c.h1.mois > x.h1.mois ? c : x));
      choisies++;
      const ok = best.h1.mois > 0 && best.h2.mois > 0;
      if (ok) tenues++;
      if (ok && best.tout.dd <= 2000) retenues.push(best);
      console.log(
        `  ${strat.padEnd(9)} ${ok ? (best.tout.dd <= 2000 ? "✓" : "~") : " "} ${best.reglage.padEnd(34)} ` +
          `1re ${best.h1.mois.toFixed(0).padStart(6)} → 2e ${best.h2.mois.toFixed(0).padStart(6)} $/mois · ` +
          `${String(best.tout.n).padStart(3)} tr · ${(100 * best.tout.gagnants).toFixed(0).padStart(3)} % · ` +
          `DD ${best.tout.dd.toFixed(0).padStart(5)} · pire jour ${best.tout.pire.toFixed(0).padStart(5)} · ${best.tout.lots.toFixed(1)} lots`
      );
    }
  }

  console.log(`\n${tenues} / ${choisies} réglages choisis sur la 1re moitié gagnent aussi sur la 2e (le hasard en donnerait ≈ ${Math.round(choisies / 2)}).`);
  console.log(`Dont sous la limite de 2 000 $ de drawdown : ${retenues.length}.\n`);
  if (retenues.length) {
    console.log("Les admissibles, par rendement sur la 2e moitié :");
    for (const l of [...retenues].sort((x, c) => c.h2.mois - x.h2.mois))
      console.log(
        `  ${l.symbole.padEnd(3)} ${l.strategie.padEnd(9)} ${l.reglage.padEnd(34)} ` +
          `2e moitié ${l.h2.mois.toFixed(0).padStart(5)} $/mois · DD ${l.tout.dd.toFixed(0).padStart(4)} · ` +
          `ratio ${(l.tout.mois / Math.max(l.tout.dd, 1)).toFixed(2)} $/mois par $ de DD`
      );
    console.log("\n  Pour comparaison, la stratégie des zones : 3 882 $/mois pour 824 $ de DD, ratio 4,71.");

    /*
      La question qui décide : son drawdown tombe-t-il les mêmes jours que
      celui des zones ? Si les deux souffrent ensemble, la stratégie consomme
      l'autorisation du compte pour rien. Si elles alternent, elle est presque
      gratuite. On additionne journée par journée et on compare le drawdown du
      tout à celui des zones seules.
    */
    const resultats = JSON.parse(readFileSync(path.join(process.cwd(), "prisma", "databento-results.json"), "utf8")) as {
      symbol: string;
      result: { tickValue: number; top: { trades: number[][] }[] };
    }[];
    const zones = new Map<number, number>();
    for (const p of resultats)
      for (const tr of p.result.top[0].trades) {
        const j = Math.floor((tr[0] * 60000 + 2 * 3600000) / 86400000);
        zones.set(j, (zones.get(j) ?? 0) + (tr[1] * p.result.tickValue * 2 - FRAIS[p.symbol] * 2));
      }
    const base = ddDe(zones);
    console.log(`\n  Le carnet des zones, recalculé ici : ${(base.total / 12).toFixed(0)} $/mois · DD ${base.dd.toFixed(0)} · pire jour ${base.pire.toFixed(0)}`);
    console.log("\n  Ajoutée au carnet, chacune :");
    for (const l of [...retenues].sort((x, c) => c.h2.mois - x.h2.mois)) {
      const somme = new Map(zones);
      for (const [j, v] of l.jours) somme.set(j, (somme.get(j) ?? 0) + v);
      const c = ddDe(somme);
      const seule = ddDe(l.jours);
      console.log(
        `    ${l.symbole.padEnd(3)} ${l.strategie.padEnd(9)} ${l.reglage.padEnd(38)} ` +
          `carnet ${(c.total / 12).toFixed(0).padStart(5)} $/mois (+${((c.total - base.total) / 12).toFixed(0)}) · ` +
          `DD ${c.dd.toFixed(0).padStart(4)} (+${(c.dd - base.dd).toFixed(0)} pour ${seule.dd.toFixed(0)} seule) · ` +
          `pire jour ${c.pire.toFixed(0)}`
      );
    }
    console.log("\n  « +X pour Y seule » : X est ce que son drawdown coûte VRAIMENT au carnet, Y ce qu'il coûte isolé.");
    console.log("  X nettement plus petit que Y = les deux ne souffrent pas les mêmes jours.");
  }
})();
