/**
 * Où est le marché, en direct, par le flux Databento.
 *
 * Remplace le relevé de Yahoo, qui était gratuit et différé d'une dizaine de
 * minutes. Ce retard décidait trois réglages du plan — la marge de 20 ticks
 * avant de poser, le quart d'heure au-delà duquel on ne pose plus, la
 * demi-heure au-delà de laquelle on ne notifie plus — et c'est pour ça qu'ils
 * sont réunis dans `src/lib/quoteSource.ts` : brancher le flux sans les serrer
 * poserait les ordres 20 ticks trop tôt sur un prix exact.
 *
 * CE QUI A ÉTÉ VÉRIFIÉ CONTRE LE VRAI GATEWAY, le 10.12.2026, avec
 * `scripts/databento-live.ts` — rien ici n'est supposé :
 *
 *   - le JSON est servi en live (`encoding=json`), donc aucun décodeur DBN ;
 *   - les symboles continus marchent : `6E.c.0` est résolu en `6EZ6` par le
 *     gateway, qui envoie la correspondance en début de session. Pas de table
 *     de contrats à tenir, pas de roll à suivre à la main ;
 *   - `mbp-1` est inutilisable ici : il envoie chaque changement de carnet, 20
 *     messages en 80 ms sur une seule paire. D'où `bbo-1s`, échantillonné à la
 *     seconde : 7 messages par seconde pour les 7 paires.
 *
 * POURQUOI LE MILIEU DU CARNET et non le dernier prix traité. Le journal veut
 * savoir où EST le marché pour mesurer la distance à une ligne. Le dernier
 * trade ne dit rien quand personne ne trade — et les creux de liquidité de la
 * nuit sont justement les moments où une ligne peut être approchée sans
 * transaction. Le milieu entre meilleure offre et meilleure demande est
 * toujours là.
 *
 * POURQUOI ÇA PASSE PAR `MarketQuote`. Tous les lecteurs du prix — la page, le
 * passage des rappels, la pose automatique — lisent `cotations()`. Écrire dans
 * la même table laisse les trois inchangés : le flux remplace la SOURCE, pas
 * ce que le journal en fait.
 */
import { createHash } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { prisma } from "@/lib/prisma";
import { SOURCE_COTATION } from "@/lib/quoteSource";
import { CONTRACTS } from "@/lib/contracts";

const DATASET = "GLBX.MDP3";
const HOST = `${DATASET.toLowerCase().replace(/\./g, "-")}.lsg.databento.com`;
const PORT = 13000;

/** Échantillonné à la seconde : voir l'en-tête, `mbp-1` noie le processus. */
const SCHEMA = "bbo-1s";

/**
 * Les symboles continus des paires du plan.
 *
 * Écrits à la main plutôt que déduits de `CONTRACTS`, comme la table de Yahoo
 * l'était : c'est la liste de ce qu'on paie et de ce qu'on écoute, et elle doit
 * se relire d'un coup d'œil.
 *
 * `.v.0` ET SURTOUT PAS `.c.0`, et ça s'est vu de justesse le 10.12.2026.
 * `.c.` roule au CALENDRIER : il prend l'échéance la plus proche, donc celle
 * qui expire et que plus personne ne trade. Mesuré ce jour-là, `ZW.c.0`
 * donnait ZWZ6 à 549,25 quand le marché traité était ZWH7 à 571,75 — 90 ticks
 * d'écart, soit le report entre décembre et mars. Toutes les distances aux
 * lignes auraient été fausses de 90 ticks sur ZW et ZN, sans que rien ne le
 * signale : le prix a l'air parfaitement normal.
 *
 * `.v.` roule au VOLUME : il suit le contrat réellement traité, qui est celui
 * que le trader a sous les yeux dans VolFix et sur lequel ses niveaux sont
 * tracés. Le même jour, il donnait bien ZWH7 et ZNH7, et gardait les devises
 * en Z6 — leur volume n'avait pas encore roulé.
 */
const SYMBOLES: Record<string, string> = {
  "6E": "6E.v.0",
  "6B": "6B.v.0",
  "6N": "6N.v.0",
  "6C": "6C.v.0",
  "6A": "6A.v.0",
  "6S": "6S.v.0",
  MES: "MES.v.0",
  MNQ: "MNQ.v.0",
  MYM: "MYM.v.0",
  M2K: "M2K.v.0",
  MGC: "MGC.v.0",
  MCL: "MCL.v.0",
  NG: "NG.v.0",
  ZC: "ZC.v.0",
  ZM: "ZM.v.0",
  ZL: "ZL.v.0",
  TN: "TN.v.0",
  // FDXM, FESX, FGBL : Eurex (XEUR.EOBI) demande une licence temps réel que le compte Databento n'a pas.
  ZN: "ZN.v.0",
  ZS: "ZS.v.0",
  ZW: "ZW.v.0",
};

/**
 * Le rythme d'écriture en base, en millisecondes.
 *
 * Le flux donne jusqu'à 7 prix par seconde ; personne ne les lit à cette
 * vitesse — la page interroge toutes les quelques secondes et les rappels une
 * fois par minute. Cinq secondes gardent le prix dix fois plus frais que le
 * seuil d'action d'une minute, pour 1,4 écriture par seconde.
 */
const RYTHME_MS = 5000;

/** Les secondes entre deux battements de cœur demandés au gateway. */
const BATTEMENT_S = 10;

/** Les rtype des messages de service, qui ne portent pas de prix. */
const RTYPE_ERREUR = 21;
const RTYPE_CORRESPONDANCE = 22;
const RTYPE_SYSTEME = 23;

type Enregistrement = {
  hd?: { rtype?: number; instrument_id?: number };
  msg?: string;
  err?: string;
  stype_in_symbol?: string;
  stype_out_symbol?: string;
  levels?: { bid_px?: string | null; ask_px?: string | null }[];
};

/** L'état du flux, lisible de l'extérieur pour la page de diagnostic. */
export type EtatFlux = {
  /** Vrai entre le démarrage de session et la coupure. */
  ouvert: boolean;
  /** Le dernier message reçu, quel qu'il soit. */
  dernierMessage: number | null;
  /** Combien de prix sont arrivés depuis le démarrage du processus. */
  prix: number;
  /** La dernière panne, s'il y en a eu une. */
  erreur: string | null;
  /** Combien de fois le flux a été rouvert. */
  reconnexions: number;
};

const etat: EtatFlux = { ouvert: false, dernierMessage: null, prix: 0, erreur: null, reconnexions: 0 };
export const etatDuFlux = (): EtatFlux => ({ ...etat });

/**
 * Les décimales qu'il faut pour écrire un milieu de fourchette de cette paire.
 *
 * Celles du demi-tick, puisqu'un milieu tombe entre deux ticks : une de plus
 * que le tick. Comptées comme `fmtPrice` les compte, pour que le prix stocké et
 * le prix affiché ne puissent pas diverger d'un chiffre.
 */
function decimales(symbol: string): number {
  const demi = (CONTRACTS[symbol]?.tickSize ?? 0) / 2;
  if (!(demi > 0)) return 5;
  let d = 0;
  while (d < 10 && Math.abs(Math.round(demi * 10 ** d) - demi * 10 ** d) > 1e-9) d++;
  return d;
}

/** instrument_id → symbole du journal, rempli par les messages de correspondance. */
const parInstrument = new Map<number, string>();

/**
 * Le dernier prix connu par symbole. GARDÉ, et pas vidé après écriture.
 *
 * POURQUOI, et c'est le point le moins évident de ce fichier. `bbo-1s`
 * n'envoie un enregistrement que pour les secondes où le carnet a bougé : un
 * contrat peu actif comme ZW peut rester muet plusieurs minutes en pleine
 * séance. Si on n'écrivait que ce qui arrive, l'âge de sa cotation grandirait
 * jusqu'à dépasser le seuil de péremption, et le plan refuserait de poser sur
 * lui — alors que le flux va parfaitement bien.
 *
 * Or un carnet calme ne veut pas dire « prix inconnu », il veut dire « prix
 * inchangé » : la meilleure offre et la meilleure demande sont toujours celles
 * qu'on a. Tant que le flux est ouvert, chaque prix connu est donc réécrit à
 * chaque tour avec l'horodatage du moment. Un flux mort, lui, se voit tout de
 * suite — plus de tour d'écriture, donc l'âge grandit pour toutes les paires
 * à la fois, et `marquerPanne` pose l'erreur en plus.
 */
const dernier = new Map<string, number>();

/**
 * La réponse au défi : sha256("$cram|$clé"), tiret, les cinq derniers
 * caractères de la clé. La clé ne part jamais sur le réseau.
 */
const reponseCram = (cram: string, cle: string) =>
  `${createHash("sha256").update(`${cram}|${cle}`).digest("hex")}-${cle.slice(-5)}`;

const champs = (ligne: string) =>
  Object.fromEntries(
    ligne
      .split("|")
      .map((p) => p.split("="))
      .filter((p) => p.length === 2)
      .map(([k, v]) => [k.trim(), v.trim()])
  ) as Record<string, string>;

/**
 * Écrit en base tous les prix connus, un symbole par ligne.
 *
 * N'écrit RIEN quand le flux est coupé : l'âge des cotations doit alors
 * grandir, c'est ce qui rend la panne visible. Écrire pendant une coupure
 * dirait « prix à jour » sur un prix qui ne l'est plus.
 *
 * `error: null` est posé à chaque écriture : une ligne laissée en erreur par
 * l'ancienne source ou par une coupure doit se nettoyer dès que le prix
 * revient, sinon la page garde un avertissement que plus rien ne justifie.
 */
async function vider() {
  if (!etat.ouvert || !dernier.size) return;
  const at = new Date();
  for (const [symbol, price] of dernier) {
    try {
      await prisma.marketQuote.upsert({
        where: { symbol },
        create: { symbol, price, at, fetchedAt: at, error: null },
        update: { price, at, fetchedAt: at, error: null },
      });
    } catch (e) {
      console.error("flux live: écriture", symbol, e instanceof Error ? e.message : e);
    }
  }
}

/** Note la panne dans les lignes du plan, pour qu'un flux mort se VOIE. */
async function marquerPanne(raison: string) {
  etat.erreur = raison;
  try {
    await prisma.marketQuote.updateMany({ where: { symbol: { in: Object.keys(SYMBOLES) } }, data: { error: raison } });
  } catch {
    /* La base peut être indisponible pendant un arrêt : la panne est déjà journalisée. */
  }
}

/**
 * Ouvre le flux et le tient ouvert.
 *
 * Reconnexion avec attente croissante jusqu'à une minute : un gateway qui
 * refuse doit être réessayé, pas martelé — cinq connexions par seconde et par
 * adresse suffisent à se faire fermer la porte.
 */
function connecter(cle: string, attente: number) {
  let sock: Socket;
  try {
    sock = createConnection({ host: HOST, port: PORT });
  } catch (e) {
    return void reessayer(cle, attente, e instanceof Error ? e.message : String(e));
  }

  let etape: "greeting" | "cram" | "auth" | "donnees" = "greeting";
  let reste = "";
  let fermee = false;

  /*
    Le silence est la panne qu'on ne voit pas : un socket peut rester ouvert
    alors que plus rien n'arrive. Le battement de cœur demandé au gateway
    garantit un message toutes les dix secondes, donc trois fois rien reçu
    veut dire que le lien est mort, même si TCP n'a rien dit.
  */
  const veille = setInterval(() => {
    if (etat.dernierMessage && Date.now() - etat.dernierMessage > BATTEMENT_S * 3000) {
      console.error("flux live: silence, je rouvre");
      sock.destroy();
    }
  }, BATTEMENT_S * 1000);

  const terminer = (raison: string) => {
    if (fermee) return;
    fermee = true;
    clearInterval(veille);
    etat.ouvert = false;
    /*
      Les prix connus sont OUBLIÉS à la coupure, et la correspondance des
      instruments aussi. Pendant la panne le marché a bougé : réécrire ensuite
      le dernier prix d'avant avec l'horodatage du moment dirait « voici le
      marché » sur une photo périmée. Chaque paire repart donc de son premier
      enregistrement, et une paire muette garde un âge qui grandit — ce qui est
      exactement ce qu'on veut dire : on ne sait pas encore.

      La correspondance est renvoyée par le gateway à chaque session, et elle
      peut changer d'un jour de roll à l'autre : la garder ferait écrire le
      prix d'un contrat expiré.
    */
    dernier.clear();
    parInstrument.clear();
    sock.destroy();
    void marquerPanne(raison);
    reessayer(cle, attente, raison);
  };

  sock.on("error", (e) => terminer(`flux coupé : ${e.message}`));
  sock.on("close", () => terminer("flux coupé"));

  sock.on("data", (buf: Buffer) => {
    etat.dernierMessage = Date.now();
    reste += buf.toString("utf8");
    let i: number;
    while ((i = reste.indexOf("\n")) >= 0) {
      const ligne = reste.slice(0, i);
      reste = reste.slice(i + 1);
      if (!ligne.trim()) continue;

      if (etape === "greeting") {
        etape = "cram";
        continue;
      }
      if (etape === "cram") {
        const f = champs(ligne);
        if (!f.cram) continue;
        sock.write(
          `auth=${reponseCram(f.cram, cle)}|dataset=${DATASET}|encoding=json|pretty_px=1|pretty_ts=1|ts_out=0|heartbeat_interval_s=${BATTEMENT_S}\n`
        );
        etape = "auth";
        continue;
      }
      if (etape === "auth") {
        const f = champs(ligne);
        if (f.success !== "1") {
          /*
            Une authentification refusée ne se répare pas en réessayant : clé
            invalide, licence absente, jeu de données non souscrit. On le dit
            une fois, fort, et on s'arrête — un socket rouvert toutes les
            minutes contre un refus ne fait que remplir les journaux.
          */
          console.error(`flux live: authentification refusée — ${f.error ?? ligne}`);
          fermee = true;
          clearInterval(veille);
          etat.ouvert = false;
          void marquerPanne(`Databento refuse : ${f.error ?? "authentification"}`);
          sock.destroy();
          return;
        }
        sock.write(`schema=${SCHEMA}|stype_in=continuous|symbols=${Object.values(SYMBOLES).join(",")}|is_last=1\n`);
        sock.write("start_session=0\n");
        etape = "donnees";
        etat.ouvert = true;
        etat.erreur = null;
        attente = 1000;
        console.log(`flux live: ouvert, ${SCHEMA}, ${Object.keys(SYMBOLES).length} paires`);
        continue;
      }

      let r: Enregistrement;
      try {
        r = JSON.parse(ligne) as Enregistrement;
      } catch {
        continue;
      }
      const rtype = r.hd?.rtype;

      if (rtype === RTYPE_CORRESPONDANCE) {
        // `6E.c.0` → quel instrument_id porte le prix de 6E aujourd'hui.
        const journal = Object.keys(SYMBOLES).find((s) => SYMBOLES[s] === r.stype_in_symbol);
        if (journal && typeof r.hd?.instrument_id === "number") {
          parInstrument.set(r.hd.instrument_id, journal);
          console.log(`flux live: ${journal} → ${r.stype_out_symbol}`);
        }
        continue;
      }
      if (rtype === RTYPE_SYSTEME) continue;
      if (rtype === RTYPE_ERREUR) {
        console.error("flux live: erreur du gateway —", r.err ?? r.msg ?? ligne);
        continue;
      }

      const symbol = parInstrument.get(r.hd?.instrument_id ?? -1);
      if (!symbol) continue;
      const n = r.levels?.[0];
      const bid = Number(n?.bid_px);
      const ask = Number(n?.ask_px);
      // Un carnet vide d'un côté ne donne pas de milieu : on garde le prix
      // précédent plutôt que d'écrire la moitié d'une fourchette.
      if (!(bid > 0) || !(ask > 0)) continue;
      /*
        Le milieu d'une fourchette d'un tick tombe entre deux ticks, et la
        division flottante y ajoute sa poussière : 1,2948499999999998 au lieu
        de 1,29485.

        Arrondi au nombre de DÉCIMALES du demi-tick, et non au demi-tick
        lui-même : multiplier puis diviser par 0,000025, qui n'est pas
        représentable en binaire, rend la poussière qu'on voulait enlever
        (0,5370750000000001 vu en essai). `toFixed` tranche dans l'écriture
        décimale, donc il n'en laisse pas.
      */
      dernier.set(symbol, Number(((bid + ask) / 2).toFixed(decimales(symbol))));
      etat.prix++;
    }
  });
}

function reessayer(cle: string, attente: number, raison: string) {
  const prochain = Math.min(attente * 2, 60000);
  etat.reconnexions++;
  console.error(`flux live: ${raison} — nouvelle tentative dans ${Math.round(prochain / 1000)} s`);
  setTimeout(() => connecter(cle, prochain), prochain);
}

/**
 * Démarre le flux, si et seulement si le journal est réglé pour lui.
 *
 * Deux conditions, et les deux sont explicites : le profil de source doit être
 * le live — sinon les seuils du plan sont encore ceux de Yahoo, et un prix
 * exact lu avec une marge de 20 ticks poserait les ordres trop tôt — et la clé
 * doit exister. Rend faux sans rien faire si l'une manque, pour que l'appelant
 * garde l'ancienne source.
 */
export function demarrerFluxLive(): boolean {
  const cle = process.env.DATABENTO_API_KEY;
  if (!SOURCE_COTATION.live) {
    console.log("flux live: éteint (NEXT_PUBLIC_QUOTE_SOURCE n'est pas « databento »)");
    return false;
  }
  if (!cle) {
    /*
      Fort, et répété : sans clé il n'y a AUCUN prix, puisque le relevé Yahoo
      est refusé exprès sur le profil live. Le journal ne posera rien. C'est le
      bon comportement — mieux vaut s'arrêter que poser sur un prix vieux de dix
      minutes avec une marge taillée pour l'exactitude — mais ça ne doit pas
      passer inaperçu dans les journaux d'un déploiement.
    */
    console.error("flux live: DATABENTO_API_KEY manque — AUCUN PRIX ne sera relevé, le journal ne posera rien.");
    console.error("flux live: pose la clé dans les variables, ou reviens à Yahoo avec NEXT_PUBLIC_QUOTE_SOURCE=yahoo.");
    return false;
  }
  connecter(cle, 1000);
  setInterval(() => void vider(), RYTHME_MS);
  return true;
}
