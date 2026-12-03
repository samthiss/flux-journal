/**
 * La deuxième touche : rebond, retour, et VWAP qui se calme.
 *
 *   npx tsx scripts/essai-double-touche.ts            # les 7 paires
 *   npx tsx scripts/essai-double-touche.ts 6E
 *
 * Il faut : npx tsx scripts/databento-volume.ts   (le volume par minute)
 *
 * L'idée du trader, le 03.12.2026 : ne pas entrer au premier contact. Attendre
 * que le prix vienne sur la zone, en REBONDISSE d'au moins X ticks, REVIENNE
 * une deuxième fois, et que la VWAP se soit calmée pendant ce temps.
 *
 * Les trois inconnues, balayées ensemble parce qu'elles agissent ensemble :
 *
 *   REBOND    la taille minimale du premier rebond, en ticks. 0 = pas
 *             d'attente, le premier contact entre — le plan d'aujourd'hui.
 *   AMPLITUDE le plafond de l'amplitude de la VWAP (max − min sur 30 min) au
 *             remplissage, pris sur les quantiles de la paire : 3 ticks ne
 *             veulent pas dire la même chose sur 6E et sur ZS. « — » = libre.
 *   ATTENTE   le temps minimal entre le premier contact et le remplissage, en
 *             minutes : la range qui se forme autour de la ligne.
 *
 * TOUT passe par le moteur du plan : l'armement des 30 ticks, le TP1 +
 * trailing, le blackout news de ±10 min, la durée maximale de 4 h, les heures
 * exclues, un trade par séance, 500 $ de perte maximale, 2 lots, ses lignes et
 * son réglage de stop. Un harnais écrit à part donnait une référence à 38 $ par
 * trade là où son carnet en fait 130 : il ne reproduisait ni l'armement ni le
 * trailing, et aucune comparaison n'aurait voulu dire quoi que ce soit.
 *
 * La RÉFÉRENCE imprimée en premier est son plan tel qu'il est. C'est elle qu'il
 * faut battre, pas le zéro.
 *
 * 96 combinaisons sur un an : le meilleur chiffre de la première moitié est à
 * peu près ce que le hasard donne. Le protocole est donc de choisir sur la
 * première moitié, de juger sur la seconde, et de ne retenir qu'un PLATEAU —
 * des cellules voisines qui tiennent — jamais un pic isolé.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, type Grid, type Settings } from "@/lib/databento/engine";
import { vwapSeance } from "@/lib/databento/vwap";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

/** La fenêtre sur laquelle l'amplitude de la VWAP est mesurée, en minutes. */
const FENETRE = Number(process.env.FENETRE) || 30;
/** Les commissions aller-retour, par contrat, comme le carnet les compte. */
const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

const REBONDS = [0, 5, 10, 15, 20, 30];
const AMPLIS = [0.2, 0.4, 0.6, 1];
const ATTENTES = [0, 5, 15, 30];

type Resultat = { n: number; net: number; h1: number; h2: number; dd: number; gag: number };
const vide = (): Resultat => ({ n: 0, net: 0, h1: 0, h2: 0, dd: 0, gag: 0 });

(async () => {
  const symboles = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PAIRS)).map((s) => s.toUpperCase());
  /** clé → paire → résultat. */
  const tout = new Map<string, Map<string, Resultat>>();
  const cle = (rebond: number, ampli: number, attente: number) => `${rebond}|${ampli}|${attente}`;

  for (const symbole of symboles) {
    const pair = PAIRS[symbole];
    const spec = CONTRACTS[symbole];
    const d = bars(symbole, pair.source);
    const vwap = vwapSeance(symbole, d);
    if (!vwap) {
      console.log(`${symbole} : pas de volume lu — npx tsx scripts/databento-volume.ts ${symbole}`);
      continue;
    }
    const tick = spec.tickSize;
    /*
      L'amplitude de la VWAP à chaque minute : max − min sur la fenêtre, en
      ticks. NaN quand la série n'est pas complète — et `allowed` écarte alors
      le trade, parce qu'une amplitude inconnue n'est pas une amplitude faible.
    */
    const ampliSerie = new Float64Array(d.t.length).fill(NaN);
    for (let i = FENETRE; i < d.t.length; i++) {
      let hi = -Infinity;
      let lo = Infinity;
      let trou = false;
      for (let k = i - FENETRE; k <= i; k++) {
        const v = vwap[k];
        if (!Number.isFinite(v)) {
          trou = true;
          break;
        }
        if (v > hi) hi = v;
        if (v < lo) lo = v;
      }
      if (!trou) ampliSerie[i] = (hi - lo) / tick;
    }
    const mesurees = [...ampliSerie].filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
    const seuil = (part: number) => (part >= 1 ? null : mesurees[Math.floor(part * (mesurees.length - 1))]);

    const devises = newsCurrencies(symbole);
    const events = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), devises);
    if (!events) throw new Error("calendrier illisible");
    const milieu = (d.from + d.to) / 2;
    const frais = (FRAIS[symbole] ?? 4.5) * 2;

    const reglages = (rebond: number, ampliMax: number | null, attente: number): Settings => ({
      lots: 2, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
      rules: {
        ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours,
        blackout: { before: 10, after: 10, all: true }, minApproach: 15,
        vwapAmpliMax: ampliMax, attenteMin: attente || null,
      },
      flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500,
      fill: { through: 1 },
      vwapAmpli: ampliSerie, rebond,
    });
    const grid: Grid = {
      offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1], tp2s: [], acts: [], dists: [],
      kinds: ["tp1trail"], trailFromTp1: 1, newsModes: ["all"],
    };

    for (const rebond of REBONDS) {
      for (const ampli of AMPLIS) {
        for (const attente of ATTENTES) {
          // Sans rebond il n'y a qu'un contact, donc l'attente est toujours
          // nulle : inutile de rejouer la même chose quatre fois.
          if (rebond === 0 && attente > 0) continue;
          const r = await analyse(
            symbole, d, pair.levels, tick, spec.tickValue, grid,
            reglages(rebond, seuil(ampli), attente), () => {}, { events, currencies: devises }
          );
          const t = r.top[0];
          const trades = t.trades ?? [];
          const dol = (l: number[][]) => l.reduce((a, x) => a + (x[1] * spec.tickValue * 2 - frais), 0);
          const k = cle(rebond, ampli, attente);
          if (!tout.has(k)) tout.set(k, new Map());
          tout.get(k)!.set(symbole, {
            n: trades.length,
            net: dol(trades),
            h1: dol(trades.filter((x) => x[0] * 60000 < milieu)),
            h2: dol(trades.filter((x) => x[0] * 60000 >= milieu)),
            dd: t.propDD ?? 0,
            gag: trades.filter((x) => x[1] > 0).length,
          });
        }
      }
    }
    process.stdout.write(`${symbole} `);
  }
  console.log("\n");

  const carnet = (k: string) => {
    const m = tout.get(k);
    if (!m) return null;
    const c = vide();
    for (const r of m.values()) {
      c.n += r.n;
      c.net += r.net;
      c.h1 += r.h1;
      c.h2 += r.h2;
      c.gag += r.gag;
      c.dd = Math.max(c.dd, r.dd);
    }
    return c;
  };

  const ref = carnet(cle(0, 1, 0));
  if (ref) {
    console.log(
      `RÉFÉRENCE — le plan tel qu'il est, entrée au premier contact :\n` +
        `  ${ref.n} trades · ${((100 * ref.gag) / Math.max(ref.n, 1)).toFixed(0)} % gagnants · ` +
        `${(ref.net / 12).toFixed(0)} $/mois · moitiés ${(ref.h1 / 6).toFixed(0)} → ${(ref.h2 / 6).toFixed(0)} $/mois · ` +
        `pire DD d'une paire ${ref.dd.toFixed(0)} $\n`
    );
  }

  console.log("rebond  ampli  attente │ trades │ 1ʳᵉ moitié │ 2ᵈᵉ moitié │ gagnants │ pire DD");
  console.log("───────────────────────┼────────┼────────────┼────────────┼──────────┼────────");
  const lignes: { rebond: number; ampli: number; attente: number; c: Resultat }[] = [];
  for (const rebond of REBONDS) {
    for (const ampli of AMPLIS) {
      for (const attente of ATTENTES) {
        if (rebond === 0 && attente > 0) continue;
        const c = carnet(cle(rebond, ampli, attente));
        if (!c || c.n < 20) continue;
        lignes.push({ rebond, ampli, attente, c });
        console.log(
          `${String(rebond).padStart(5)} tk  ${(ampli === 1 ? "—" : `q${ampli * 100}`).padStart(5)}  ${String(attente).padStart(4)} min │ ` +
            `${String(c.n).padStart(6)} │ ${(c.h1 / 6).toFixed(0).padStart(7)} $/m │ ${(c.h2 / 6).toFixed(0).padStart(7)} $/m │ ` +
            `${((100 * c.gag) / c.n).toFixed(0).padStart(7)} % │ ${c.dd.toFixed(0).padStart(6)} $`
        );
      }
    }
  }

  const meilleur = lignes.length ? lignes.reduce((a, x) => (x.c.h1 > a.c.h1 ? x : a)) : null;
  if (meilleur && ref) {
    console.log(
      `\nChoisi sur la 1ʳᵉ moitié : rebond ${meilleur.rebond} tk · amplitude ` +
        `${meilleur.ampli === 1 ? "libre" : `q${meilleur.ampli * 100}`} · attente ${meilleur.attente} min\n` +
        `  1ʳᵉ moitié ${(meilleur.c.h1 / 6).toFixed(0)} $/mois · ` +
        `2ᵈᵉ moitié ${(meilleur.c.h2 / 6).toFixed(0)} $/mois sur ${meilleur.c.n} trades\n` +
        `  La référence fait ${(ref.h1 / 6).toFixed(0)} puis ${(ref.h2 / 6).toFixed(0)} $/mois sur ${ref.n} trades.`
    );
  }

  console.log(`
Les cellules à moins de 20 trades ne sont pas imprimées : elles ne décident de
rien. L'attente n'est balayée que s'il y a un rebond — sans rebond il n'y a
qu'un contact, donc jamais d'attente.

Ce qu'il faudrait pour retenir quelque chose : battre la RÉFÉRENCE sur la
SECONDE moitié, et que les cellules voisines le fassent aussi.`);
})();
