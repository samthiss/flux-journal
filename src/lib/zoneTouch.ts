/**
 * Les zones que le prix a déjà travaillées aujourd'hui.
 *
 * Règle du plan, tenue à la main jusqu'ici : **une zone touchée la nuit, à une
 * heure écartée ou pendant une news ne redevient jouable qu'après un
 * éloignement de 30 ticks**. Avant ça, le prix a fait son mouvement sur la
 * zone sans que le plan puisse en profiter, et entrer après coup n'est pas ce
 * que le backtest a compté.
 *
 * Les passages DANS une fenêtre comptent aussi, mais seulement quand le prix a
 * traversé le **prix de l'ordre** — c'est-à-dire quand l'ordre du plan aurait
 * été rempli. Le 30.11.2026 ils avaient été exclus, avec cette raison : dans
 * une fenêtre un ordre aurait été rempli, et la paire serait finie pour la
 * journée par une autre règle. Les deux règles supposent que **le journal
 * détient l'ordre**. Un trade pris à la main dans VolFix n'est connu de
 * personne ici : ni la règle d'un trade par jour ni celle de l'ordre déjà posé
 * ne s'appliquent, et la zone restait jouable alors que le plan la considère
 * consommée — d'où une alerte d'approche sur une zone déjà travaillée
 * (constaté sur ZW le 02.12.2026).
 *
 * Le seuil est le prix de l'ordre et non le niveau, parce que c'est lui qui
 * remplit : sur ZS l'ordre attend 7 ticks au-delà de la ligne, donc le prix
 * peut toucher la ligne sans que le trade existe — et le plan dit alors que
 * l'ordre reste posé sur la même touche.
 *
 * Le relevé est **incrémental** : `SessionOpen.seenUpTo` dit jusqu'où les
 * bougies ont été dépouillées, et seul le nouveau est traité. Redemander deux
 * jours de bougies toutes les cinq minutes coûterait 40 Ko par paire au lieu
 * de 9. Un trou plus grand que ce qu'une fenêtre courte couvre fait repartir
 * sur deux jours, pour ne rien manquer.
 *
 * Même source que les cotations, donc même règle : **rien de relevé, rien
 * d'écarté**. Rater une exclusion ne pose qu'un ordre que le trader voit ;
 * inventer une exclusion ferait manquer un trade du plan en silence.
 */
import { prisma } from "@/lib/prisma";
import { REARME_TICKS, orderPrices, orderWindows, type Blocking, type PairPlan } from "@/lib/tradingPlan";
import { debutDeSeance } from "@/lib/sessionOpen";
import { avancer, type Arme, type EtatZone } from "@/lib/zoneArm";

/** Les symboles de Yahoo, les mêmes que pour les cotations. */
const YAHOO: Record<string, string> = {
  "6B": "6B=F",
  "6E": "6E=F",
  "6J": "6J=F",
  "6N": "6N=F",
  "6C": "6C=F",
  "6A": "6A=F",
  "6S": "6S=F",
  MES: "MES=F",
  MNQ: "MNQ=F",
  MYM: "MYM=F",
  M2K: "M2K=F",
  MGC: "MGC=F",
  MCL: "MCL=F",
  NG: "NG=F",
  ZC: "ZC=F",
  ZM: "ZM=F",
  ZL: "ZL=F",
  TN: "TN=F",
  // FDXM, FESX, FGBL : Yahoo ne cote pas ces contrats Eurex — pas de prix ici.
  ZN: "ZN=F",
  ZS: "ZS=F",
  ZW: "ZW=F",
};

/** Au-delà de ce trou, on reprend deux jours de bougies plutôt que deux heures. */
const TROU_MAX_MS = 90 * 60000;

/**
 * Le premier passage après un démarrage relit la séance depuis son ouverture,
 * en ignorant `seenUpTo`.
 *
 * Sans ça, un changement de règle ne s'applique jamais à la séance en cours :
 * les bougies déjà dépouillées l'ont été sous l'ancienne règle et ne sont plus
 * relues. C'est exactement ce qui est arrivé le 02.12.2026 — les passages dans
 * une fenêtre ont commencé à compter, mais la touche du matin sur ZW avait déjà
 * été lue, donc la zone restait jouable et l'alerte revenait.
 *
 * Ça coûte une lecture de deux jours par paire après chaque déploiement, une
 * fois : 40 Ko au lieu de 9, et plus rien ensuite.
 */
let premierPassage = true;

/**
 * La clôture est lue en plus du haut et du bas : c'est elle qui dit de quel
 * côté le prix ARRIVAIT à la première touche d'une journée, quand il n'y a pas
 * encore d'armement derrière pour le dire.
 */
type Bougie = { t: number; h: number; l: number; c: number };

/** Les bougies d'une minute, depuis un instant donné. */
async function bougies(symbol: string, depuis: number, large: boolean): Promise<Bougie[] | string> {
  const y = YAHOO[symbol];
  if (!y) return `pas de symbole connu pour ${symbol}`;
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(y)}?interval=1m&range=${large ? "2d" : "1d"}`, {
      // Un nom de client générique : rien du journal ni de son propriétaire ne
      // part vers une adresse extérieure.
      headers: { "User-Agent": "Mozilla/5.0 (compatible; flux-journal)", Accept: "application/json" },
      signal: AbortSignal.timeout(20000),
      cache: "no-store",
    });
    if (!r.ok) return `HTTP ${r.status}`;
    const j = (await r.json()) as {
      chart?: {
        result?: {
          timestamp?: number[];
          indicators?: { quote?: { high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[] }[] };
        }[];
      };
    };
    const res = j.chart?.result?.[0];
    const ts = res?.timestamp ?? [];
    const q = res?.indicators?.quote?.[0];
    const out: Bougie[] = [];
    for (let i = 0; i < ts.length; i++) {
      const h = q?.high?.[i];
      const l = q?.low?.[i];
      const c = q?.close?.[i];
      const t = ts[i] * 1000;
      // Une minute sans clôture lisible garde le milieu de sa fourchette :
      // mieux qu'un trou, et le côté qu'elle sert à juger reste le bon.
      if (typeof h === "number" && typeof l === "number" && t >= depuis) {
        out.push({ t, h, l, c: typeof c === "number" ? c : (h + l) / 2 });
      }
    }
    return out;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return msg.includes("timeout") || msg.includes("abort") ? "pas de réponse en 20 s" : msg.slice(0, 120);
  }
}

/** L'instant est-il dans une fenêtre d'ordres de la paire ? */
const dansUneFenetre = (fenetres: [number, number][], t: number) => fenetres.some(([a, b]) => t >= a && t < b);

/**
 * Met à jour l'état des zones de chaque paire, en ne lisant que le nouveau.
 *
 * Rend ce qui a changé, pour le journal du serveur.
 */
export async function releverZones(plans: PairPlan[], blocking: Blocking[], day: string, maintenant: number): Promise<string[]> {
  const ouverture = debutDeSeance(day);
  if (maintenant < ouverture) return [];

  const [etats, suivis] = await Promise.all([
    prisma.zoneTouch.findMany({ where: { day } }),
    prisma.sessionOpen.findMany({ where: { day }, select: { symbol: true, seenUpTo: true } }),
  ]);
  const vuJusqua = new Map(suivis.map((s) => [s.symbol, s.seenUpTo?.getTime() ?? null]));
  const dit: string[] = [];
  // La relecture complète n'est consommée que si toutes les paires l'ont eue :
  // une lecture ratée ne doit pas priver sa paire du rattrapage.
  let toutesLues = true;

  for (const p of plans) {
    // Au premier passage après un démarrage, on oublie où on en était.
    const vu = premierPassage ? null : (vuJusqua.get(p.symbol) ?? null);
    // Pas encore commencé, ou trop de retard : on reprend large.
    const large = vu === null || maintenant - vu > TROU_MAX_MS;
    const depuis = vu === null ? ouverture : vu + 1;

    const b = await bougies(p.symbol, depuis, large);
    // Un échec ne touche à rien : `seenUpTo` ne bouge pas, le prochain passage
    // reprendra au même endroit.
    if (typeof b === "string" || !b.length) {
      toutesLues = false;
      continue;
    }

    const fenetres = orderWindows(p, day, blocking);
    const parZone = new Map<number, EtatZone>(
      etats
        .filter((e) => e.symbol === p.symbol)
        .map((e) => [
          e.level,
          {
            arme: (e.arme === 1 ? 1 : e.arme === -1 ? -1 : 0) as Arme,
            progres: e.awayTicks,
            dernierePoussee: e.lastTouchAt.getTime(),
            coteTouche: (e.coteTouche === 1 ? 1 : e.coteTouche === -1 ? -1 : 0) as Arme,
          },
        ]),
    );
    // Les prix d'ordre de chaque zone, calculés une fois : c'est leur passage
    // qui remplit, pas celui de la ligne.
    const entrees = new Map(p.levels.map((L) => {
      const px = orderPrices(p, L);
      return [L, [px.buy.entry, px.sell.entry]] as const;
    }));

    for (const c of b) {
      const dehors = !dansUneFenetre(fenetres, c.t);
      for (const L of p.levels) {
        const e = parZone.get(L);
        // Pas de ligne encore : rien n'a touché cette zone aujourd'hui, et
        // « rien de relevé, rien d'écarté » — on ne commence à la suivre qu'à
        // sa première touche, comme avant.
        if (!e) {
          const [a0, v0] = entrees.get(L)!;
          const premiere = dehors ? c.l <= L && L <= c.h : (c.l <= a0 && a0 <= c.h) || (c.l <= v0 && v0 <= c.h);
          if (premiere) {
            /*
              La première touche de la journée : pas d'armement derrière elle,
              donc le côté d'où le prix arrivait se lit sur la bougie — une
              bougie qui clôture sous la ligne venait d'au-dessus.
            */
            parZone.set(L, { arme: 0, progres: 0, dernierePoussee: c.t, coteTouche: c.c < L ? 1 : -1 });
          }
          continue;
        }
        /*
          Hors fenêtre, le passage du prix sur la ligne suffit : le plan ne
          pouvait pas en profiter. Dans la fenêtre, il faut que le prix de
          l'ORDRE ait été traversé — alors le trade existe, qu'il soit passé
          par le journal ou à la main.

          La touche n'est jugée que du côté armé, comme dans le moteur : armée
          pour un achat, c'est le prix qui redescend sur l'entrée d'achat qui
          compte.
        */
        const [achat, vente] = entrees.get(L)!;
        const prix = e.arme === 1 ? achat : e.arme === -1 ? vente : null;
        const touche =
          prix === null
            ? false
            : dehors
              ? c.l <= L && L <= c.h
              : c.l <= prix && prix <= c.h;
        parZone.set(L, avancer(e, c, L, p.tick, REARME_TICKS, touche));
      }
    }

    for (const [level, e] of parZone) {
      const quand = new Date(e.dernierePoussee ?? b[0].t);
      await prisma.zoneTouch.upsert({
        where: { symbol_day_level: { symbol: p.symbol, day, level } },
        create: { symbol: p.symbol, day, level, lastTouchAt: quand, awayTicks: e.progres, arme: e.arme },
        update: { lastTouchAt: quand, awayTicks: e.progres, arme: e.arme },
      });
      if (!e.arme) dit.push(`${p.symbol} ${level} (${Math.round(e.progres)}/${REARME_TICKS} ticks)`);
    }

    await prisma.sessionOpen.updateMany({ where: { symbol: p.symbol, day }, data: { seenUpTo: new Date(b[b.length - 1].t) } });
  }
  if (toutesLues) premierPassage = false;
  return dit;
}

/** L'état des zones de la séance, par paire puis par niveau. */
export async function zonesTouchees(
  day: string
): Promise<Record<string, Record<number, { lastTouchAt: Date; awayTicks: number; arme: Arme; coteTouche: Arme }>>> {
  const rows = await prisma.zoneTouch.findMany({ where: { day } });
  const par: Record<string, Record<number, { lastTouchAt: Date; awayTicks: number; arme: Arme; coteTouche: Arme }>> = {};
  for (const r of rows)
    (par[r.symbol] ??= {})[r.level] = {
      lastTouchAt: r.lastTouchAt,
      awayTicks: r.awayTicks,
      arme: (r.arme === 1 ? 1 : r.arme === -1 ? -1 : 0) as Arme,
      coteTouche: (r.coteTouche === 1 ? 1 : r.coteTouche === -1 ? -1 : 0) as Arme,
    };
  return par;
}

