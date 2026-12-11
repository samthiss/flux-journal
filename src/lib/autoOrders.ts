/**
 * Poser l'ordre tout seul quand le prix approche d'une ligne.
 *
 * Le journal connaît les lignes, les horaires et le calendrier ; il lui
 * manquait seulement de savoir où est le prix. Avec une cotation, il peut
 * faire le geste à la place du trader : créer l'ordre, que le pont remonte au
 * bot dans les vingt secondes.
 *
 * Pourquoi une marge de vingt ticks, et pourquoi elle suffit : la cotation est
 * différée d'une dizaine de minutes, et sur un an l'écart du prix en dix
 * minutes est de 4 ticks en médiane sur 6E, 11 au 90e centile, 25 au 99e — 3
 * et 8 sur 6B, 1 et 3 sur ZN, 3 et 8 sur les grains. Vingt ticks couvrent donc
 * le retard dans 98 à 99 % des cas. Un seuil de dix ticks, lui, serait du
 * bruit : le prix serait aussi souvent déjà passé que pas encore arrivé.
 *
 * Les garde-fous, dans l'ordre où ils comptent :
 *
 *   - éteint par défaut ; c'est de l'argent réel sans personne devant l'écran ;
 *   - uniquement dans une fenêtre d'ordres de la paire, ce qui exclut déjà les
 *     news et les heures écartées : `orderWindows` les a retirées ;
 *   - et seulement s'il reste du temps dans cette fenêtre : un ordre posé cinq
 *     minutes avant un blackout n'a pas le temps de se remplir, et le retirer
 *     aussitôt est un aller-retour pour rien. Le bot sait annuler depuis le
 *     29.11.2026, donc ce n'est plus une corvée manuelle — ça reste inutile ;
 *   - une cotation de plus d'un quart d'heure n'autorise rien — pour agir, le
 *     seuil est plus serré que pour prévenir ;
 *   - un ordre en attente au plus par paire, et rien si la paire a déjà tradé.
 */
import { prisma } from "@/lib/prisma";
import { pushAll } from "@/lib/push";
import { ageMin, cotations, ligneLaPlusProche } from "@/lib/quotes";
import { estApprox } from "@/lib/quoteApprox";
import { BLACKOUT_MS, COTATION_MAX_MIN, MARGE_TICKS, RAISON_NEWS, RAISON_ZONE, RESTE_MIN, afterMs, blocksFor, consommee, ecarteeParLOuverture, ligneFinie, orderPrices, orderWindows, type Blocking, type PairPlan } from "@/lib/tradingPlan";
import { fmtPrice } from "@/lib/databento/format";
import { noterEvenement } from "@/lib/planEvents";
import { LOTS_BASE, lotsPour } from "@/lib/planSize";
import { sensDe, type Arme } from "@/lib/zoneArm";
import { couleurDuNiveau, NOMS } from "@/lib/lineColors";
import { couleursDesNiveaux } from "@/lib/planData";
import { ouvertures } from "@/lib/sessionOpen";
import { zonesTouchees } from "@/lib/zoneTouch";

/**
 * Un tour : l'ordre est créé quand le prix arrive sur une ligne.
 *
 * `statut` décide de ce qui en sort. `"pending"` est la pose automatique : le
 * pont le remonte au bot dans les vingt secondes. `"proposed"` est l'ordre
 * préparé mais pas encore engagé — il s'affiche dans Ordres du jour avec son
 * sens et ses prix, et attend un CONFIRMER. Le bot ne voit que les `pending`,
 * donc une proposition ne part nulle part tant qu'elle n'est pas confirmée.
 *
 * `challenge` est le mode taille, passé par l'appelant plutôt que relu ici :
 * il a déjà les réglages en main, et deux lectures du même réglage dans la
 * même passe pourraient ne pas dire la même chose.
 *
 * Renvoie ce qui a été créé, pour le journal du serveur.
 */
export async function posesAutomatiques(now: number, plans: PairPlan[], blocking: Blocking[], day: string, statut: "pending" | "proposed", challenge: boolean): Promise<string[]> {
  const [q, duJour, ouv, touchees] = await Promise.all([cotations(), prisma.planOrder.findMany({ where: { day } }), ouvertures(day), zonesTouchees(day)]);
  const poses: string[] = [];

  for (const c of q) {
    const p = plans.find((x) => x.symbol === c.symbol);
    if (!p) continue;
    // Un prix approximatif (Eurex, l'indice plus un écart) ne pose jamais d'ordre.
    if (estApprox(c.symbol)) continue;
    if (ageMin(c, now) > COTATION_MAX_MIN) continue;

    // Dans une fenêtre, et avec du temps devant : les news et les heures
    // écartées sont déjà hors des fenêtres.
    const w = orderWindows(p, day, blocking).find(([a, b]) => now >= a && now < b);
    if (!w || w[1] - now < RESTE_MIN * 60000) continue;

    // La paire est finie si elle a tradé, et occupée si elle a déjà un ordre.
    const siens = duJour.filter((o) => o.symbol === c.symbol);
    if (siens.some((o) => o.status === "filled" || o.status === "closed")) continue;
    if (siens.some((o) => o.status === "pending" || o.status === "proposed")) continue;

    const proche = ligneLaPlusProche(c.price, p.levels, p.tick);
    if (!proche || Math.abs(proche.ticks) > MARGE_TICKS) continue;

    /**
     * La séance a-t-elle ouvert sur cette zone ? À moins de 15 ticks, elle ne
     * se trade pas aujourd'hui : il n'y a pas eu d'approche, et le backtest ne
     * compte pas ces entrées-là. C'était une case de la checklist, cochée à la
     * main faute de pouvoir lire l'ouverture ; les bougies d'une minute de
     * Yahoo la donnent.
     *
     * Ouverture inconnue, rien n'est écarté : voir `sessionOpen`.
     */
    if (ecarteeParLOuverture(ouv[c.symbol]?.price, proche.niveau, p.tick)) continue;

    /**
     * Le prix a-t-il déjà travaillé cette zone aujourd'hui ? Hors fenêtre — la
     * nuit, à une heure écartée, pendant une news — le mouvement a eu lieu
     * sans que le plan puisse le prendre. Dans la fenêtre, quand le prix de
     * l'ordre a été traversé, le trade a eu lieu, par le journal ou à la main.
     * Dans les deux cas la zone est consommée tant que le prix ne s'en est pas
     * éloigné de 30 ticks : entrer après coup n'est pas ce que le backtest a
     * compté.
     */
    if (consommee(touchees[c.symbol]?.[proche.niveau]?.arme)) continue;
    /**
     * Une ligne déjà travaillée aujourd'hui, même annulée, ne se repose pas —
     * sauf si c'est une news qui a fait retirer l'ordre. Ce retrait-là est une
     * pause imposée par le plan, pas un renoncement : la ligne n'a rien rendu,
     * et elle reprend quand la fenêtre rouvre.
     */
    if (ligneFinie(siens, c.symbol, proche.niveau, p.tick)) continue;

    /*
      Le sens vient de l'ARMEMENT quand la zone a été relevée : c'est lui qui
      porte le côté d'où le prix s'est éloigné, et c'est ce que le backtest
      compte comme sens de la touche. Sans relevé, il se déduit de la position
      du prix — une ligne au-dessus de lui est une résistance, on y vend ; en
      dessous, un support, on y achète.

      Les deux s'accordent dans le cas simple. Ils divergent après un
      aller-retour, et c'est l'armement qui a raison : une ligne traversée
      change de côté au lieu de se rejouer.
    */
    const arme = touchees[c.symbol]?.[proche.niveau]?.arme;
    const side: "Long" | "Short" = sensDe({ arme: (arme ?? 0) as Arme }) ?? (proche.ticks > 0 ? "Short" : "Long");
    const px = orderPrices(p, proche.niveau)[side === "Long" ? "buy" : "sell"];
    // La couleur est celle du NIVEAU, décidée bien avant l'ordre : celui-ci
    // part dans les vingt secondes, et un trait qu'on découvrirait à ce
    // moment-là serait tracé trop tard.
    const lineColor = couleurDuNiveau(p.levels, proche.niveau, (await couleursDesNiveaux())[c.symbol]);

    /*
      La taille, décidée maintenant parce que le bracket part avec elle : la
      taille FIXE par paire — 6N 4, 6C 4, ZS 3, le reste 2 — bornée par les
      contrats encore libres. Voir src/lib/planSize.ts.

      Les contrats pris comptent les positions ouvertes ET ce que les ordres en
      attente ont réservé : un ordre en attente peut se remplir à tout instant,
      et sans cette réservation 6N à 4 lots et 6C à 4 lots passeraient tous les
      deux, soit 8 contrats chez la firme.

      Les positions en cours sont les ordres remplis et pas encore clos de la
      séance ; elles ne peuvent pas venir d'une séance précédente, le plan
      soldant tout au bout de 4 h et jamais après 16h.
    */
    const contratsPris = duJour
      .filter((o) => (o.status === "filled" && !o.closedAt) || o.status === "pending" || o.status === "proposed")
      .reduce((a, o) => a + o.lots, 0);
    const lots = lotsPour(p, contratsPris, challenge);
    // Plus la place d'une position : la firme refuserait l'ordre de toute façon.
    if (lots <= 0) continue;

    const o = await prisma.planOrder.create({
      data: { day, symbol: c.symbol, side, level: proche.niveau, entry: px.entry, sl: px.sl, tp1: px.tp1, tp2: px.tp2, status: statut, lineColor, lots },
    });
    poses.push(`${c.symbol} ${side} ${fmtPrice(proche.niveau, c.symbol, p.tick)}`);
    duJour.push(o);

    /*
      La couleur est rappelée dans la notification : c'est sur ce trait que le
      bot va poser, et c'est le seul endroit que le trader lit depuis son
      téléphone.

      La TAILLE y est aussi dès qu'elle sort des 2 lots, et en tête du
      message. Le signal la porte, mais le template VolFix ne la lit pas
      encore : c'est donc le trader qui l'applique à la main, et il ne le fera
      que s'il la voit avant de cliquer. À 2 lots, rien n'est dit — c'est le
      cas de toujours.

      EN MODE CHALLENGE, la taille est écrite TOUJOURS, 2 lots compris : rien
      n'y est le cas de toujours, et un blanc se lirait comme la taille du
      plan alors que c'est justement ce qui a changé.
    */
    const taille = !challenge && lots === LOTS_BASE ? "" : `${lots} LOTS · `;
    const quoi = `${taille}${side === "Long" ? "Achat" : "Vente"} ${fmtPrice(proche.niveau, c.symbol, p.tick)} · entrée ${fmtPrice(px.entry, c.symbol, p.tick)} · SL ${fmtPrice(px.sl, c.symbol, p.tick)} · trait ${NOMS[lineColor]}`;
    await noterEvenement({
      day,
      symbol: c.symbol,
      kind: statut === "pending" ? "pose" : "propose",
      message: statut === "pending" ? `Ordre posé tout seul : ${quoi}.` : `Ordre préparé : ${quoi}. En attente de ta confirmation.`,
      warn: `Prix à ${Math.abs(proche.ticks)} ticks de la zone, relevé il y a ${ageMin(c, now)} min.`,
    });
    await pushAll(
      statut === "pending"
        ? {
            title: `Ordre posé tout seul · ${c.symbol} ${side === "Long" ? "achat" : "vente"}`,
            body: `${quoi}. Prix à ${Math.abs(proche.ticks)} ticks il y a ${ageMin(c, now)} min. Le bot le prend dans les 20 s.`,
            url: "/trading-plan",
            tag: `auto-${o.id}`,
          }
        : {
            title: `${c.symbol} à ${Math.abs(proche.ticks)} ticks de ${fmtPrice(proche.niveau, c.symbol, p.tick)} — ordre prêt`,
            body: `${quoi}. Rien n'est envoyé : confirme dans Ordres du jour.`,
            url: "/trading-plan",
            tag: `propose-${o.id}`,
          }
    );
  }
  return poses;
}

/**
 * Les propositions qui n'ont plus lieu d'être, retirées.
 *
 * Une proposition n'engage rien, donc elle peut disparaître sans rien casser —
 * et elle doit, sinon la page se remplit d'ordres préparés pour des prix que
 * le marché a quittés. Trois raisons de la retirer : la fenêtre de la paire
 * s'est fermée (fin des horaires, heure écartée, news qui approche), le prix
 * s'est éloigné de plus de deux fois la marge, ou la cotation n'est plus
 * fraîche. Un ordre confirmé, lui, ne bouge pas : il est devenu la décision du
 * trader.
 */
/**
 * (La raison vit dans `tradingPlan`, lue aussi par PAIRES et LIVE.)
 * Ce que portait `cancelReason` d'un ordre retiré pour une news.
 *
 * Comparé mot pour mot : c'est ce qui distingue un retrait temporaire d'un
 * retrait définitif, et donc ce qui autorise à reposer la ligne après la
 * publication. Une chaîne plutôt qu'une colonne de plus, puisque la raison
 * doit de toute façon être lisible dans Ordres du jour.
 */

/**
 * Retire les ordres **posés** que la fenêtre de news vient de fermer.
 *
 * Le plan l'exige — « pas d'ordre de 10 min avant à 10 min après chaque news
 * 3 étoiles » — mais seules les propositions étaient nettoyées : un ordre
 * confirmé restait chez le courtier et pouvait être rempli en pleine
 * publication, exactement ce que la règle interdit.
 *
 * Le retrait est temporaire. La raison le dit, et `posesAutomatiques` repose
 * la ligne dès que la fenêtre rouvre — l'ordre n'est alors rempli que si le
 * prix revient dessus.
 */
export async function retirerPourNews(now: number, plans: PairPlan[], blocking: Blocking[], day: string): Promise<string[]> {
  const poses = await prisma.planOrder.findMany({ where: { day, status: "pending" } });
  if (!poses.length) return [];
  const retires: string[] = [];
  for (const o of poses) {
    const p = plans.find((x) => x.symbol === o.symbol);
    if (!p) continue;
    // Une news de la paire dont la fenêtre couvre l'instant présent. Les
    // heures écartées et la fin des horaires ne comptent pas ici : elles ne
    // rouvrent pas, et un ordre confirmé reste la décision du trader.
    const news = blocksFor(p.symbol, blocking).find((n) => n.at - BLACKOUT_MS <= now && now < n.at + afterMs(n));
    if (!news) continue;
    await prisma.planOrder.update({ where: { id: o.id }, data: { status: "cancelled", cancelReason: RAISON_NEWS } });
    await noterEvenement({
      day,
      symbol: o.symbol,
      kind: "annule",
      message: `Ordre retiré avant « ${news.title} ».`,
      warn: "Il sera reposé quand la fenêtre rouvrira, si le prix est encore à portée.",
    });
    retires.push(`${o.symbol} ${o.side} (${news.title})`);
  }
  return retires;
}


/**
 * Retire les ordres dont la **zone a été consommée** depuis qu'ils ont été
 * posés.
 *
 * Le manque que le trader a vu le 03.12.2026 : « le marché a traversé la zone
 * jusqu'au SL puis est resté sous la zone », et l'ordre restait posé. La règle
 * existait pourtant — `posesAutomatiques` refuse de créer un ordre sur une
 * zone consommée (`consommee`) — mais rien ne retirait celui qui l'était déjà.
 * Encore la même faute que le réarmement du matin : une règle du plan
 * appliquée à un endroit et pas à l'autre.
 *
 * Pourquoi ça coûte : un ordre posé sur une ligne que le prix a traversée se
 * remplit si le prix revient dessus, et c'est un trade que le backtest ne
 * compte pas — la touche a consommé la zone, il faut 30 ticks d'écart pour
 * qu'elle revive, et le sens aurait alors changé de côté.
 *
 * Le retrait est DÉFINITIF pour la journée, contrairement à celui des news :
 * la raison n'est pas `RAISON_NEWS`, donc `posesAutomatiques` ne repose pas la
 * ligne.
 *
 * **Deux conditions, et la seconde est indispensable.** La zone est consommée
 * exactement quand le prix de l'ordre a été traversé — c'est-à-dire, chez le
 * courtier, à la minute où l'ordre est REMPLI. Retirer là-dessus seul
 * effacerait une position vivante, peut-être gagnante. On exige donc en plus
 * que le prix soit maintenant **au-delà du SL** : à ce moment le trade est
 * mort dans les deux lectures — soit il n'a jamais existé et l'ordre traîne,
 * soit il a été rempli et stoppé, et « en attente » est faux de toute façon.
 * S'il avait été rempli, `REMPLI QUAND MÊME` dans LIVE le rattrape.
 *
 * Une cotation périmée ne retire rien : annuler sur un prix d'il y a une heure
 * serait pire que de ne rien faire.
 */
export async function retirerZonesMortes(now: number, day: string, plans: PairPlan[]): Promise<string[]> {
  const ouverts = await prisma.planOrder.findMany({ where: { day, status: { in: ["pending", "proposed"] } } });
  if (!ouverts.length) return [];
  const [touchees, q] = await Promise.all([zonesTouchees(day), cotations()]);
  const retires: string[] = [];
  for (const o of ouverts) {
    const p = plans.find((x) => x.symbol === o.symbol);
    // Le prix du moment, et assez frais pour qu'on s'y fie.
    const c = q.find((x) => x.symbol === o.symbol);
    if (!c || estApprox(c.symbol) || ageMin(c, now) > COTATION_MAX_MIN) continue;
    // Au-delà du SL : sous lui en achat, au-dessus en vente.
    const auDelaDuSl = o.side === "Long" ? c.price <= o.sl : c.price >= o.sl;
    if (!auDelaDuSl) continue;
    // La zone de CET ordre, à un demi-tick près : le niveau de l'ordre vient
    // du plan et celui du relevé de la liste des niveaux, mais comparer deux
    // flottants à l'égalité exacte est une panne qui attend son jour.
    const zone = Object.entries(touchees[o.symbol] ?? {}).find(([L]) => Math.abs(Number(L) - o.level) < (p?.tick ?? 0) / 2 + 1e-12);
    if (!zone || !consommee(zone[1].arme)) continue;
    await prisma.planOrder.update({ where: { id: o.id }, data: { status: "cancelled", cancelReason: RAISON_ZONE } });
    await noterEvenement({
      day,
      symbol: o.symbol,
      kind: "annule",
      message: `Ordre retiré : le prix a traversé ${fmtPrice(o.level, o.symbol, p?.tick)} et dépassé le SL.`,
      warn: "Si tu as été rempli, dis-le avec REMPLI QUAND MÊME dans LIVE. Sinon la zone est consommée : 30 ticks d'écart pour qu'elle revive, et elle changera de côté.",
    });
    retires.push(`${o.symbol} ${o.side} ${fmtPrice(o.level, o.symbol, p?.tick)}`);
  }
  return retires;
}

export async function nettoyerPropositions(now: number, plans: PairPlan[], blocking: Blocking[], day: string): Promise<string[]> {
  const props = await prisma.planOrder.findMany({ where: { day, status: "proposed" } });
  if (!props.length) return [];
  const q = await cotations();
  const retires: string[] = [];
  for (const o of props) {
    const p = plans.find((x) => x.symbol === o.symbol);
    const c = q.find((x) => x.symbol === o.symbol);
    // Eurex : le prix approximatif ne juge pas une proposition faite à la main.
    if (estApprox(o.symbol)) continue;
    const dedans = p ? orderWindows(p, day, blocking).some(([a, b]) => now >= a && now < b) : false;
    const loin = !p || !c || Math.abs((o.level - c.price) / p.tick) > 2 * MARGE_TICKS;
    const vieille = !c || ageMin(c, now) > COTATION_MAX_MIN;
    if (dedans && !loin && !vieille) continue;
    const pourquoi = !dedans ? "la fenêtre s'est fermée" : loin ? "le prix s'est éloigné" : "la cotation n'est plus fraîche";
    await prisma.planOrder.delete({ where: { id: o.id } });
    await noterEvenement({ day, symbol: o.symbol, kind: "annule", message: `Ordre préparé retiré : ${pourquoi}.` });
    retires.push(`${o.symbol} ${o.side} (${!dedans ? "hors fenêtre" : loin ? "prix parti" : "cotation périmée"})`);
  }
  return retires;
}
