/**
 * La stratégie de zones du trader, telle qu'il l'a décrite le 03.12.2026.
 *
 *   npx tsx scripts/essai-zones.ts ZN            # le balayage
 *   DETAIL=5 npx tsx scripts/essai-zones.ts ZN   # cinq trades en clair
 *
 * Il faut d'abord :
 *   npx tsx scripts/databento-profil.ts ZN       # volume par tick et par séance
 *   npx tsx scripts/databento-volume.ts ZN       # volume par minute
 *   npx tsx scripts/databento-minpoc.ts ZN       # prix le plus échangé par minute
 *
 * LA STRATÉGIE, dans ses mots :
 *
 *  1. Les zones se tracent sur le profil de volume. On place d'abord là où il
 *     y a une BAISSE de volume, puis on remonte ou on descend les bords
 *     jusqu'aux prix où le marché a REBONDI plusieurs fois dans les 30
 *     derniers jours. « Le plus c'est le mieux » pour le nombre de rebonds,
 *     donc il est balayé et non fixé.
 *  2. Le sens vient du BORD, pas de la provenance : arrivé en haut de la zone
 *     le marché a tendance à repartir à la baisse, parce qu'au-dessus il y a
 *     peu de volume. En bas, l'inverse.
 *  3. La confirmation est un GROS VOLUME en M1, gros par rapport à la moyenne
 *     de la séance en cours.
 *  4. Puis le marché doit TENIR : trois clôtures au-dessus du prix de ce gros
 *     volume (en dessous, en vente).
 *  5. L'entrée est à 1–2 ticks au-delà de ce prix.
 *  6. Le stop va sous le dernier plus bas (au-dessus du dernier plus haut en
 *     vente). L'objectif est un multiple de ce risque, au moins 1R.
 *
 * CE QUI EST FAIT POUR QUE LA MESURE VAILLE :
 *
 *  - Le profil est GLISSANT : les zones d'une séance viennent des 30 séances
 *    précédentes. Les rebonds aussi, et le volume moyen de la séance ne compte
 *    que les minutes déjà écoulées. Rien ne regarde l'avenir.
 *  - Les règles du compte s'appliquent : 500 $ de risque maximum par trade —
 *    donc la taille suit le stop, et un trade dont le stop coûte plus de 500 $
 *    à 1 lot est REFUSÉ, pas réduit —, 5 contrats au plus, un trade par
 *    séance, heures exclues de la paire.
 *  - Stop et objectif touchés dans la même minute : le stop compte. On ne sait
 *    pas dans quel ordre, et trancher du bon côté gonflerait tout.
 *  - L'année est coupée en deux : le réglage se choisit sur la première
 *    moitié, il se juge sur la seconde. Un réglage choisi sur l'année entière
 *    ne prouve rien.
 */
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { sessionDay } from "@/lib/databento/engine";
import { serie } from "@/lib/databento/cache";
import { valueArea } from "@/lib/databento/trades";
import { montagnes } from "@/lib/databento/relief";
import { PAIRS } from "./pairs-table";

type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

const CACHE = path.join(tmpdir(), "flux-databento");
/**
 * La profondeur du profil, en JOURS CALENDAIRES — « pour tracer le volume
 * profile c'est 30 jours ».
 *
 * La première version comptait 30 SÉANCES, ce qui n'est pas la même chose :
 * week-ends et fériés font que 30 séances couvrent 41 jours. Le profil
 * regardait donc 40 % plus loin en arrière que le tracé décrit.
 */
const FENETRE_JOURS = Number(process.env.FENETRE_JOURS ?? process.env.FENETRE) || 30;
/**
 * Et le minimum de séances pour qu'un profil veuille dire quelque chose. Sur
 * 30 jours il y en a une vingtaine ; sous dix, le composite est trop mince
 * pour qu'un relief s'y lise.
 */
const MIN_SEANCES = Number(process.env.MIN_SEANCES) || 10;
const DETAIL = Number(process.env.DETAIL) || 0;
/** Le risque maximum par trade et le plafond de contrats, comme le plan. */
const RISQUE_MAX = 500;
const MAX_CONTRATS = 5;
/** Frais par contrat et par aller-retour. */
const FRAIS = 4.5;
/** Combien de clôtures doivent tenir au-delà du gros volume. */
const TENUE = Number(process.env.TENUE) || 3;
/** À combien de ticks au-delà du gros volume on entre. */
const AU_DELA = Number(process.env.AU_DELA) || 2;
/**
 * Comment l'entrée se fait, parce que « entrer à 1–2 ticks au-delà du gros
 * volume » se lit de deux façons et que la différence n'est pas un détail :
 *
 *   limite  un ordre à ce prix, qui attend. Mais après trois clôtures tenues
 *           le prix est déjà plus loin, donc on n'est rempli QUE si le marché
 *           revient — c'est-à-dire quand le maintien échoue. Sélection
 *           adverse : on n'achète que les ratés.
 *   marche  au marché à l'ouverture de la minute suivante, à condition d'être
 *           au moins à `AU_DELA` ticks au-delà. On paie le prix du moment.
 *
 * Les deux sont mesurées : condamner l'idée sur une lecture serait injuste.
 */
const ENTREE = process.env.ENTREE === "marche" ? "marche" : "limite";
/**
 * Jusqu'à combien de ticks du bord de zone le gros volume compte comme « dans
 * la zone ». Au-delà, ce n'est plus la zone qu'il confirme.
 */
const DANS = Number(process.env.DANS) || 8;
/** De combien de ticks on cherche un rebond autour du bord brut. */
const AUTOUR = Number(process.env.AUTOUR) || 15;
/**
 * L'amplitude minimale d'un rebond, en ticks : « un rebond c'est une
 * résistance ou un support de au moins x ticks ». Sans ce seuil, le moindre
 * tremblement d'une bougie H1 comptait pour un support, et les zones se
 * plaçaient sur du bruit.
 */
const AMPLITUDE = Number(process.env.AMPLITUDE) || 10;
/**
 * Le stop quand la séance n'a pas encore formé de plus bas : « met environ 5
 * ticks ou adapte si besoin ».
 */
const SL_DEFAUT = Number(process.env.SL_DEFAUT) || 5;
/**
 * La fenêtre d'ordres du plan, en heures de Chicago : 2h à 14h. Sans elle le
 * test posait des ordres à 1h50 et 3h55 du matin sur un carnet vide, ce que le
 * plan n'autorise pas. HEURES=0-24 l'ouvre en entier, pour comparer.
 */
const [H_DE, H_A] = (process.env.HEURES ?? "2-14").split("-").map(Number);
/**
 * D'où viennent les zones.
 *
 *   bosses   les bords des bosses du profil glissant, affinés sur les
 *            rebonds. C'est la façon de tracer qu'il a décrite.
 *   miennes  ses lignes tracées à la main, celles du carnet, sans y toucher.
 *
 * Les deux comptent, et c'est le second qui est le vrai test : la mécanique
 * de confirmation — gros volume, trois clôtures, entrée au-delà, stop sous le
 * dernier plus bas — vaut-elle quelque chose sur des niveaux dont on sait
 * déjà qu'ils gagnent ? Si oui, c'est un ajout à ce qui marche ; si non, la
 * mécanique est en cause et pas le tracé.
 */
const ZONES = process.env.ZONES === "miennes" ? "miennes" : "bosses";

/** L'heure de Chicago de chaque bougie. */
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

/** Une bougie d'une heure, agrégée depuis les minutes. */
type H1 = { t: number; h: number; l: number; i: number };

/**
 * Les bougies H1 d'un intervalle de minutes. Le découpage est l'heure pleine
 * de Chicago, parce que c'est ce que le trader voit sur son graphique.
 */
function bougiesH1(b: Barres, heures: Int8Array, de: number, a: number): H1[] {
  const out: H1[] = [];
  let courante: H1 | null = null;
  let hPrec = -1;
  for (let i = de; i <= a; i++) {
    if (heures[i] !== hPrec || !courante) {
      if (courante) out.push(courante);
      courante = { t: b.t[i], h: b.h[i], l: b.l[i], i };
      hPrec = heures[i];
    } else {
      courante.h = Math.max(courante.h, b.h[i]);
      courante.l = Math.min(courante.l, b.l[i]);
    }
  }
  if (courante) out.push(courante);
  return out;
}

/**
 * Les prix où le marché a tourné, et combien de fois.
 *
 * Un retournement est un sommet (ou un creux) de bougie H1 : une bougie dont
 * le haut dépasse celui de ses deux voisines de chaque côté. Deux ticks
 * d'écart comptent pour le même prix — le marché ne retourne pas deux fois au
 * même tick exact, et exiger le tick exact ne trouverait jamais rien.
 */
function rebonds(h1: H1[], tick: number): Map<number, number> {
  const ampli = AMPLITUDE * tick;
  const compte = new Map<number, number>();
  const ajouter = (prix: number) => {
    const k = Math.round(prix / tick);
    // On regroupe sur le tick déjà vu le plus proche, à 2 ticks près.
    for (const dejaVu of compte.keys()) {
      if (Math.abs(dejaVu - k) <= 2) {
        compte.set(dejaVu, compte.get(dejaVu)! + 1);
        return;
      }
    }
    compte.set(k, 1);
  };
  /*
    Un sommet ne compte que si le marché s'en est VRAIMENT éloigné : au moins
    `AMPLITUDE` ticks avant et après. C'est ce qui distingue une résistance
    d'un tremblement, et c'est la condition que le trader a posée.
  */
  for (let i = 2; i < h1.length - 2; i++) {
    const haut = h1[i].h;
    const bas = h1[i].l;
    if (haut > h1[i - 1].h && haut > h1[i - 2].h && haut > h1[i + 1].h && haut > h1[i + 2].h) {
      let avant = 0;
      let apres = 0;
      for (let j = i - 1; j >= 0 && h1[j].h < haut; j--) avant = Math.max(avant, haut - h1[j].l);
      for (let j = i + 1; j < h1.length && h1[j].h < haut; j++) apres = Math.max(apres, haut - h1[j].l);
      if (Math.min(avant, apres) >= ampli) ajouter(haut);
    }
    if (bas < h1[i - 1].l && bas < h1[i - 2].l && bas < h1[i + 1].l && bas < h1[i + 2].l) {
      let avant = 0;
      let apres = 0;
      for (let j = i - 1; j >= 0 && h1[j].l > bas; j--) avant = Math.max(avant, h1[j].h - bas);
      for (let j = i + 1; j < h1.length && h1[j].l > bas; j++) apres = Math.max(apres, h1[j].h - bas);
      if (Math.min(avant, apres) >= ampli) ajouter(bas);
    }
  }
  return compte;
}

type Trade = { ticks: number; dollars: number; gagne: boolean; t: number; rTicks: number; risque: number; lots: number; resolu: boolean; heure: number };

type Reglage = {
  nbRebonds: number;
  fois: number;
  rr: number;
  /** Minutes au bout desquelles on sort si rien n'est touché. 0 = fin de séance. */
  sortieMin?: number;
  /** Combien de clôtures doivent tenir au-delà du gros volume. */
  tenue?: number;
  /** Où va le stop. */
  stop?: "plusbas" | "gros" | "fixe";
  /**
   * La taille du stop fixe, en ticks, quand `stop` vaut "fixe".
   *
   * C'est la correction que les chiffres désignent : avec le stop sous le
   * dernier plus bas, 6E fait 2 094 $ de drawdown pour 302 $/mois, au-dessus
   * de la limite du compte. La cause n'est pas le gain mais la VARIABILITÉ du
   * risque — un stop serré donne 4 ou 5 contrats, et les pertes arrivent
   * groupées. Un stop fixe fixe le nombre de contrats.
   */
  slFixe?: number;
};

(async () => {
  const symboles = (process.argv.slice(2).length ? process.argv.slice(2) : ["ZN"]).map((s) => s.toUpperCase());

  for (const symbole of symboles) {
    const pair = PAIRS[symbole];
    const spec = CONTRACTS[symbole];
    const fTicks = path.join(CACHE, `${symbole}.ticks.json`);
    if (!pair || !spec || !existsSync(fTicks)) {
      console.log(`${symbole} : il manque le carnet ou ${symbole}.ticks.json.`);
      continue;
    }
    const vol = serie(symbole, "vol");
    const poc = serie(symbole, "minpoc");
    if (!vol || !poc) {
      console.log(`${symbole} : il manque .vol.bin ou .minpoc.bin.`);
      continue;
    }
    const parSeance = JSON.parse(readFileSync(fTicks, "utf8")) as Record<string, Record<string, number>>;
    const b = bars(symbole, pair.source) as unknown as Barres;
    const heures = heuresCT(b.t);
    const tick = spec.tickSize;
    const vt = spec.tickValue;
    const exclues = new Set(pair.excludeHours);
    const dec = tick < 0.001 ? 5 : tick < 0.1 ? 4 : 2;
    const fmt = (x: number) => x.toFixed(dec);

    const bornes = new Map<number, { de: number; a: number }>();
    for (let i = 0; i < b.t.length; i++) {
      const d = sessionDay(b.t[i]);
      const e = bornes.get(d);
      if (e) e.a = i;
      else bornes.set(d, { de: i, a: i });
    }
    const jours = [...bornes.keys()].sort((x, y) => x - y).filter((d) => parSeance[String(d)]);
    /*
      Les séances des `FENETRE_JOURS` jours calendaires qui précèdent `d`, la
      séance exclue. `sessionDay` étant un numéro de jour, la soustraction est
      directe.
    */
    const fenetreDe = (d: number) => jours.filter((x) => x < d && x >= d - FENETRE_JOURS);
    /*
      Une séance n'est jouable que si les 30 jours entiers sont disponibles
      derrière elle. Sans cette condition les premières séances recevaient un
      profil tracé sur dix séances au lieu d'une vingtaine : un profil plus
      mince, donc un relief différent, mêlé au reste de l'échantillon.
    */
    const debut = jours[0];
    const pleine = (d: number) => d - debut >= FENETRE_JOURS && fenetreDe(d).length >= MIN_SEANCES;

    /** Un essai complet pour un réglage. */
    const jouer = (r: Reglage, detail = 0): Trade[] => {
      const trades: Trade[] = [];
      let montres = 0;

      for (let s = 0; s < jours.length; s++) {
        const jour = jours[s];
        if (!pleine(jour)) continue;
        const fenetre = fenetreDe(jour);
        const borne = bornes.get(jour)!;

        // Le profil des 30 séances précédentes.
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
        const ks = [...composite.keys()].sort((x, y) => x - y);
        const relief = montagnes(composite, ks[0], ks[ks.length - 1], tick, 0.2, 0.5);

        // Les rebonds des mêmes 30 séances, en H1.
        const deb = bornes.get(fenetre[0])!.de;
        const finF = bornes.get(fenetre[fenetre.length - 1])!.a;
        const h1Passe = bougiesH1(b, heures, deb, finF);
        const tours = rebonds(h1Passe, tick);

        /*
          Les bords : le haut de chaque bosse donne une VENTE, le bas un ACHAT.
          On part du bord brut — la frontière du vide — puis on le déplace sur
          le prix de rebond le plus visité à `AUTOUR` ticks près. S'il n'y en a
          aucun qui atteigne le nombre demandé, la zone est écartée : le trader
          trace sur les rebonds, pas sur le volume seul.
        */
        /*
          `dir` à null veut dire « le sens se décide à l'arrivée du prix ».
          C'est le cas de ses lignes : une ligne tracée à la main n'a pas de
          haut ni de bas, et son plan en déduit le sens de l'armement, donc du
          côté par lequel le prix arrive. Les bords de bosse, eux, portent
          leur sens : le haut vend, le bas achète.
        */
        type Bord = { prix: number; dir: 1 | -1 | null; vus: number };
        const bords: Bord[] = [];
        /*
          Ses lignes : chacune se joue dans les DEUX sens, parce qu'une ligne
          tracée à la main n'a pas de haut ni de bas — c'est le prix qui
          arrive dessus par un côté ou par l'autre. Le sens est donc celui du
          rejet, pris sur la provenance, comme le fait son plan.
        */
        if (ZONES === "miennes") {
          for (const L of pair.levels) {
            let vus = 0;
            const kL = Math.round(L / tick);
            for (const [k, n] of tours) if (Math.abs(k - kL) <= AUTOUR && n > vus) vus = n;
            if (r.nbRebonds > 0 && vus < r.nbRebonds) continue;
            bords.push({ prix: L, dir: null, vus });
          }
        }
        for (const m of ZONES === "bosses" ? relief.sommets : []) {
          for (const [brut, dir] of [
            [m.a, -1],
            [m.de, 1],
          ] as [number, 1 | -1][]) {
            const kBrut = Math.round(brut / tick);
            let choisi = kBrut;
            let vus = 0;
            for (const [k, n] of tours) {
              if (Math.abs(k - kBrut) > AUTOUR) continue;
              if (n > vus) {
                vus = n;
                choisi = k;
              }
            }
            if (r.nbRebonds > 0 && vus < r.nbRebonds) continue;
            if (!bords.some((x) => Math.abs(x.prix - choisi * tick) < 3 * tick && x.dir === dir)) {
              bords.push({ prix: choisi * tick, dir, vus });
            }
          }
        }
        if (!bords.length) continue;

        /*
          La séance, minute par minute. Un seul trade par séance, comme le
          plan — donc dès qu'un trade est pris on arrête.
        */
        /*
          `volGros` et `moyGros` ne servent qu'à l'affichage, mais ils sont
          gardés dans l'état et non relus à l'entrée : imprimer le volume de la
          minute d'entrée faisait apparaître « 211 contre 292 de moyenne » pour
          un trade dont la confirmation était arrivée vingt minutes plus tôt.
        */
        type Attente = {
          bord: Bord; arrive: boolean; pocGros: number | null; tenus: number; volGros: number; moyGros: number;
          /** Le prix de l'ordre posé, en attente de remplissage. */
          ordre: number | null;
          /** Le sens retenu : celui du bord, ou celui de la provenance. */
          sens: 1 | -1 | null;
        };
        const etats: Attente[] = bords.map((bord) => ({ bord, arrive: false, pocGros: null, tenus: 0, volGros: 0, moyGros: 0, ordre: null, sens: bord.dir }));
        let volCumul = 0;
        let nbMin = 0;
        let pris = false;

        for (let i = borne.de; i <= borne.a && !pris; i++) {
          const v = vol.get(b.t[i]) ?? 0;
          // La moyenne de la séance ne compte que les minutes ÉCOULÉES.
          const moyenne = nbMin ? volCumul / nbMin : 0;
          if (v > 0) {
            volCumul += v;
            nbMin++;
          }
          if (heures[i] < H_DE || heures[i] >= H_A) continue;
          if (exclues.has(heures[i])) continue;

          for (const e of etats) {
            if (pris) break;
            const L = e.bord.prix;
            // 1. L'arrivée du prix sur le bord.
            if (!e.arrive) {
              if (b.l[i] <= L && b.h[i] >= L) {
                e.arrive = true;
                /*
                  Le sens, quand le bord ne le porte pas : le prix venait d'en
                  haut, on attend qu'il rebondisse vers le haut. La provenance
                  est lue sur la clôture précédente, la seule information
                  disponible à cet instant.
                */
                if (e.sens === null) {
                  const avant = i > borne.de ? b.c[i - 1] : b.o[borne.de];
                  e.sens = avant >= L ? 1 : -1;
                }
              }
              continue;
            }
            if (e.sens === null) continue;
            /*
              2. Le gros volume dans la zone. Un NOUVEAU gros volume remplace
              le précédent et remet le maintien à zéro : « si un gros volume a
              été généré puis un autre quelques ticks après, c'est le deuxième
              qui compte, on skippe le premier ». C'est le dernier prix où le
              volume est tombé qui sert de référence, pas le premier.
            */
            if (nbMin >= 10 && moyenne > 0 && v >= r.fois * moyenne) {
              const kp = poc.get(b.t[i]);
              if (kp !== undefined && Math.abs(kp * tick - L) <= DANS * tick) {
                e.pocGros = kp * tick;
                e.tenus = 0;
                e.volGros = v;
                e.moyGros = moyenne;
                e.ordre = null;
                continue;
              }
            }
            if (e.pocGros === null) continue;
            // 3. Les clôtures qui tiennent au-delà.
            const tient = e.sens === 1 ? b.c[i] > e.pocGros : b.c[i] < e.pocGros;
            if (!tient) {
              // Le maintien a échoué : on attend un autre gros volume.
              e.pocGros = null;
              e.tenus = 0;
              continue;
            }
            e.tenus++;
            if (e.tenus < (r.tenue ?? TENUE) && e.ordre === null) continue;

            /*
              4. L'ordre, à 1–2 ticks au-delà du prix du gros volume — le prix
              que le trader a nommé, pas celui où le marché se trouve une fois
              les trois clôtures passées. C'est donc une LIMITE qui attend un
              retour, et elle peut n'être jamais remplie : après trois clôtures
              au-dessus, le prix est souvent déjà plus haut.
            */
            const dir = e.sens;
            if (e.ordre === null) {
              // L'ordre naît APRÈS la clôture de cette minute : il ne peut pas
              // être rempli dedans. Le remplissage se joue à partir de la
              // suivante, sinon on se servirait de la mèche d'une bougie déjà
              // terminée au moment où l'on décide.
              e.ordre = e.pocGros + dir * AU_DELA * tick;
              continue;
            }
            let entree: number;
            if (ENTREE === "marche") {
              entree = b.o[i];
              // Au marché, mais seulement si le prix est bien au-delà du seuil
              // annoncé — sinon ce n'est plus l'entrée décrite.
              if (dir === 1 ? entree < e.ordre : entree > e.ordre) continue;
            } else {
              entree = e.ordre;
              const remplie = dir === 1 ? b.l[i] <= entree : b.h[i] >= entree;
              if (!remplie) continue;
            }

            /*
              5. Le stop sous le dernier plus bas (au-dessus du dernier plus
              haut en vente) : le dernier retournement H1 de la séance en cours
              ou de la veille, pris AVANT l'entrée.
            */
            let stop = NaN;
            const ouStop = r.stop ?? "plusbas";
            if (ouStop === "gros") {
              // Juste au-delà du prix du gros volume : si le marché repasse
              // dessous, ce qui a confirmé la zone est démenti.
              stop = e.pocGros - dir * tick;
            } else if (ouStop === "fixe") {
              stop = entree - dir * (r.slFixe ?? SL_DEFAUT) * tick;
            } else {
              const h1Jour = bougiesH1(b, heures, borne.de, i);
              for (let k = h1Jour.length - 2; k >= 1; k--) {
                const c = h1Jour[k];
                if (dir === 1) {
                  if (c.l < h1Jour[k - 1].l && c.l < h1Jour[k + 1].l && c.l < entree) {
                    stop = c.l - tick;
                    break;
                  }
                } else if (c.h > h1Jour[k - 1].h && c.h > h1Jour[k + 1].h && c.h > entree) {
                  stop = c.h + tick;
                  break;
                }
              }
              // Pas encore de plus bas dans la séance : le stop par défaut.
              if (!Number.isFinite(stop)) stop = entree - dir * SL_DEFAUT * tick;
            }
            const rTicks = Math.abs(entree - stop) / tick;
            if (rTicks < 2) continue;

            // 6. La taille : le risque du plan décide, et refuse.
            const lots = Math.min(MAX_CONTRATS, Math.floor(RISQUE_MAX / (rTicks * vt)));
            if (lots < 1) continue;

            const cible = entree + dir * rTicks * r.rr * tick;
            let gagne = false;
            let resolu = false;
            let sortie = entree;
            // La limite de temps : la minute au-delà de laquelle on solde au
            // prix du moment, qu'on soit gagnant ou perdant.
            const limite = r.sortieMin ? Math.min(borne.a, i + r.sortieMin) : borne.a;
            for (let j = i; j <= limite; j++) {
              const toucheSL = dir === 1 ? b.l[j] <= stop : b.h[j] >= stop;
              const toucheTP = dir === 1 ? b.h[j] >= cible : b.l[j] <= cible;
              if (toucheSL) {
                sortie = stop;
                resolu = true;
                break;
              }
              if (toucheTP) {
                sortie = cible;
                gagne = true;
                resolu = true;
                break;
              }
            }
            if (!resolu) sortie = b.c[limite];
            const ticks = ((sortie - entree) * dir) / tick;
            const dollars = ticks * vt * lots - FRAIS * lots;
            trades.push({ ticks, dollars, gagne, t: b.t[i], rTicks, risque: rTicks * vt * lots, lots, resolu, heure: heures[i] });
            pris = true;

            if (detail && montres < detail) {
              montres++;
              const quand = new Intl.DateTimeFormat("fr-FR", {
                timeZone: "America/Chicago", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
              }).format(b.t[i]);
              console.log(
                `  ${quand} CT · bord ${fmt(L)} (${e.bord.vus} rebonds) → ${dir === 1 ? "ACHAT" : "VENTE"}\n` +
                  `      gros volume ${e.volGros} contre ${e.moyGros.toFixed(0)} de moyenne de séance, au prix ${fmt(e.pocGros)}\n` +
                  `      ${TENUE} clôtures ont tenu ${dir === 1 ? "au-dessus" : "en dessous"} · ordre rempli à ${fmt(entree)}\n` +
                  `      stop ${fmt(stop)} (${rTicks.toFixed(0)} ticks, ${lots} lot(s), ${(rTicks * vt * lots).toFixed(0)} $ de risque)\n` +
                  `      cible ${r.rr}R = ${fmt(cible)} → ${resolu ? (gagne ? "CIBLE" : "STOP") : "fin de séance"} · ${dollars.toFixed(0)} $`
              );
            }
          }
        }
      }
      return trades;
    };

    const jouables = jours.filter(pleine);
    const mois = jouables.length / 21;
    const milieu = (b.t[0] + b.t[b.t.length - 1]) / 2;
    /*
      Le drawdown tel que la prop firm le lit : sur le solde à la CLÔTURE de
      chaque séance, jamais à l'intérieur de la journée. Et la pire journée,
      parce que la limite journalière se juge là. Sans ces deux chiffres un
      $/mois ne dit pas si le compte survit — c'est la mesure qui manquait à
      tous les essais de la journée.
    */
    const LIMITE_JOUR = 500;
    const LIMITE_DD = 2000;
    const compte = (l: Trade[]) => {
      const parJour = new Map<number, number>();
      for (const x of l) {
        const j = sessionDay(x.t);
        parJour.set(j, (parJour.get(j) ?? 0) + x.dollars);
      }
      let eq = 0;
      let haut = 0;
      let dd = 0;
      let pire = 0;
      let depasses = 0;
      for (const j of [...parJour.keys()].sort((a, c) => a - c)) {
        const p = parJour.get(j)!;
        if (p < pire) pire = p;
        if (p + LIMITE_JOUR < 0) depasses++;
        eq += p;
        haut = Math.max(haut, eq);
        dd = Math.max(dd, haut - eq);
      }
      return { dd, pire, depasses, seances: parJour.size };
    };

    const medi = (l: number[]) => (l.length ? [...l].sort((x, y) => x - y)[Math.floor(l.length / 2)] : 0);
    const bilan = (l: Trade[]) => {
      const d = l.reduce((a, x) => a + x.dollars, 0);
      const g = l.filter((x) => x.gagne).length;
      const gains = l.filter((x) => x.gagne).map((x) => x.dollars);
      const pertes = l.filter((x) => !x.gagne).map((x) => x.dollars);
      return {
        n: l.length,
        dollars: d,
        mensuel: d / mois,
        taux: l.length ? (100 * g) / l.length : 0,
        /*
          Le taux sur les trades RÉSOLUS seuls. Les deux comptent, et les
          confondre trompe : un trade sorti à la clôture sans avoir touché ni
          cible ni stop n'est pas « perdu », il est inachevé, et le mettre avec
          les perdants fait passer 60 % pour 45 %.
        */
        tauxResolus: l.filter((x) => x.resolu).length ? (100 * g) / l.filter((x) => x.resolu).length : 0,
        parTrade: l.length ? d / l.length : 0,
        slTicks: medi(l.map((x) => x.rTicks)),
        slDollars: medi(l.map((x) => x.risque)),
        lots: medi(l.map((x) => x.lots)),
        gainMed: medi(gains),
        perteMed: medi(pertes),
        /*
          Les trades qui n'ont touché ni la cible ni le stop et sont sortis à la
          clôture de la séance. Ils comptent comme perdants dans le taux de
          réussite, mais leur PnL n'est ni +R ni −R : si le seul réglage positif
          tire son gain de ceux-là, « la cible à 1R marche » serait faux.
        */
        nonResolus: l.filter((x) => !x.resolu).length,
        dollarsNonResolus: l.filter((x) => !x.resolu).reduce((a, x) => a + x.dollars, 0),
        dollarsResolus: l.filter((x) => x.resolu).reduce((a, x) => a + x.dollars, 0),
      };
    };

    /*
      FIGE=1 : un seul réglage, aucun balayage. C'est le mode du
      hors-échantillon — ce qui a été décidé sur ZN est transporté tel quel,
      sans rien réajuster, parce que réajuster par marché reviendrait à
      refaire 36 essais par marché et à retrouver du hasard partout.

      Le réglage transporté est celui de sa description, avec la seule cible
      qui ait survécu à quoi que ce soit : 2 rebonds, 4 × la moyenne de
      séance, 3 clôtures de maintien, stop sous le dernier plus bas, 1R.
    */
    /*
      SLFIXE=1 : le balayage du stop fixe. Tout le reste est tenu au réglage
      du plateau de 6E — 2 rebonds, 3 fois la moyenne de séance, 3 clôtures de
      maintien — et seules la taille du stop et la cible bougent. Le drawdown
      est imprimé pour chaque ligne, parce que c'est lui qui décide ici et non
      le $/mois : la version au dernier plus bas gagnait de l'argent et
      dépassait quand même le compte.
    */
    /*
      COMBIEN=1 : combien de zones le tracé donne, séance par séance. La
      question compte autant que le résultat — une stratégie qui surveille
      douze prix à la fois n'est pas celle qu'il croit tracer, et le nombre
      de zones décide du nombre de setups.
    */
    if (process.env.COMBIEN) {
      const parSeanceN: number[] = [];
      const montagnesN: number[] = [];
      let exemple = "";
      for (let si = 0; si < jours.length; si++) {
        if (!pleine(jours[si])) continue;
        const fen = fenetreDe(jours[si]);
        const composite = new Map<number, number>();
        for (const d of fen) {
          for (const [k, v] of Object.entries(parSeance[String(d)])) {
            const kk = Number(k);
            composite.set(kk, (composite.get(kk) ?? 0) + v);
          }
        }
        if (composite.size < 20) continue;
        const ks = [...composite.keys()].sort((x, y) => x - y);
        const relief = montagnes(composite, ks[0], ks[ks.length - 1], tick, 0.2, 0.5);
        const deb = bornes.get(fen[0])!.de;
        const finF = bornes.get(fen[fen.length - 1])!.a;
        const tours = rebonds(bougiesH1(b, heures, deb, finF), tick);
        /*
          `brut` est la frontière du vide telle que le volume la donne,
          `prix` le rebond sur lequel elle a été déplacée. Les deux sont gardés
          pour que le tracé soit vérifiable à l'œil sur l'histogramme : une
          zone qui s'écarte beaucoup de son bord brut n'est plus la frontière
          du vide, c'est un support voisin.
        */
        const gardes: { prix: number; vus: number; brut: number; sens: string; venue: number }[] = [];
        for (let mi = 0; mi < relief.sommets.length; mi++) {
          const m = relief.sommets[mi];
          for (const [brut, sens] of [
            [m.a, "haut → VENTE"],
            [m.de, "bas  → ACHAT"],
          ] as [number, string][]) {
            const kBrut = Math.round(brut / tick);
            let choisi = kBrut;
            let vus = 0;
            for (const [k, n] of tours) {
              if (Math.abs(k - kBrut) <= AUTOUR && n > vus) {
                vus = n;
                choisi = k;
              }
            }
            if (vus < 2) continue;
            if (!gardes.some((x) => Math.abs(x.prix - choisi * tick) < 3 * tick)) {
              gardes.push({ prix: choisi * tick, vus, brut, sens: `montagne ${mi + 1} ${sens}`, venue: mi });
            }
          }
        }
        montagnesN.push(relief.sommets.length);
        parSeanceN.push(gardes.length);
        /*
          Une période en entier, pour qu'il juge le tracé sur pièce et non sur
          une moyenne : les montagnes, les cols qui les séparent, et le bord
          retenu de chacune avec le prix de rebond sur lequel il a été
          déplacé. JOUR=2026-03-12 en choisit une autre.
        */
        const dateDuJour = new Date(jours[si] * 86400000).toISOString().slice(0, 10);
        if (!exemple && gardes.length && (!process.env.JOUR || process.env.JOUR === dateDuJour)) {
          const lignes = [
            `\n    ---- la séance du ${dateDuJour}, tracée sur les 30 d'avant ` +
              `(${new Date(fen[0] * 86400000).toISOString().slice(0, 10)} au ` +
              `${new Date(fen[fen.length - 1] * 86400000).toISOString().slice(0, 10)}) ----`,
          ];
          for (let mi = relief.sommets.length - 1; mi >= 0; mi--) {
            const m = relief.sommets[mi];
            lignes.push(
              `      montagne ${mi + 1} · sommet ${fmt(m.sommet)} · de ${fmt(m.de)} à ${fmt(m.a)} · ` +
                `${m.part.toFixed(0)} % du volume`
            );
            const col = relief.cols[mi - 1];
            if (col) {
              lignes.push(
                `          col ${fmt(col.bas)} – ${fmt(col.haut)} (${col.ticks} tk) · ` +
                  `creux à ${col.creux.toFixed(0)} %`
              );
            }
          }
          lignes.push(
            `      zones tracées :\n` +
              gardes
                .sort((x, y) => y.prix - x.prix)
                .map(
                  (g) =>
                    `        ${fmt(g.prix)} · ${g.vus} rebonds · ${g.sens} · ` +
                    `bord brut ${fmt(g.brut)}${
                      Math.abs(g.prix - g.brut) / tick >= 1 ? ` (déplacé de ${Math.round(Math.abs(g.prix - g.brut) / tick)} tk)` : " (inchangé)"
                    }`
                )
                .join("\n")
          );
          exemple = lignes.join("\n");
        }
      }
      const tri = [...parSeanceN].sort((x, y) => x - y);
      const moy = (l: number[]) => l.reduce((x, y) => x + y, 0) / Math.max(l.length, 1);
      console.log(
        `\n=== ${symbole} · combien de zones · ${parSeanceN.length} séances · profil sur ${FENETRE_JOURS} jours ===\n` +
          `    montagnes du profil : ${moy(montagnesN).toFixed(1)} en moyenne\n` +
          `    bords retenus (2 rebonds au moins) : ${moy(parSeanceN).toFixed(1)} par séance · ` +
          `médiane ${tri[Math.floor(tri.length / 2)]} · de ${tri[0]} à ${tri[tri.length - 1]}\n` +
          `    séances sans aucune zone : ${parSeanceN.filter((x) => x === 0).length} sur ${parSeanceN.length}\n` +
          exemple
      );
      continue;
    }

    if (process.env.SLFIXE) {
      console.log(`\n=== ${symbole} · Backtest reverse · stop FIXE · 2 rebonds, 3x ===`);
      console.log("  stop    RR | trades | 1re moitie | 2de moitie | drawdown EOD | pire jour");
      console.log("  ----------- -------- ------------ ------------ -------------- ----------");
      /*
        Jusqu'à 60 ticks. La colonne du drawdown descend de façon monotone
        avec la taille du stop — 4 025 $ à 10 ticks, 2 192 à 30 — parce qu'un
        stop large veut moins de contrats pour le même risque. Le sens était
        prévu avant de regarder, donc prolonger n'est pas chercher un chiffre.
        Au-delà de 40 ticks le plafond de 500 $ par trade ne laisse qu'un lot.
      */
      for (const slFixe of [10, 15, 20, 25, 30, 40, 50, 60]) {
        for (const rr of [1, 1.5, 2]) {
          const tous = jouer({ nbRebonds: 2, fois: 3, rr, sortieMin: 0, tenue: 3, stop: "fixe", slFixe });
          const h1 = bilan(tous.filter((x) => x.t < milieu));
          const h2 = bilan(tous.filter((x) => x.t >= milieu));
          const c = compte(tous);
          const tout = bilan(tous);
          const hors = (v: boolean) => (v ? " HORS" : "     ");
          console.log(
            `  ${String(slFixe).padStart(4)} tk ${String(rr).padStart(4)}R | ${String(tout.n).padStart(6)} | ` +
              `${h1.mensuel.toFixed(0).padStart(7)} $/m | ${h2.mensuel.toFixed(0).padStart(7)} $/m | ` +
              `${c.dd.toFixed(0).padStart(8)} $${hors(c.dd > LIMITE_DD)} | ` +
              `${c.pire.toFixed(0).padStart(6)} $${hors(c.pire + LIMITE_JOUR < 0)}`
          );
        }
      }
      console.log(`\n  HORS = au-dessus de la limite du compte (${LIMITE_DD} de drawdown, ${LIMITE_JOUR} par jour).`);
      continue;
    }

    if (process.env.FIGE) {
      const r: Reglage = { nbRebonds: 2, fois: 4, rr: 1, sortieMin: 0, tenue: 3, stop: "plusbas" };
      const tous = jouer(r);
      const t = bilan(tous);
      const h1 = bilan(tous.filter((x) => x.t < milieu));
      const h2 = bilan(tous.filter((x) => x.t >= milieu));
      /*
        La collision avec le plan. Le plan n'autorise QU'UN trade par jour et
        par paire : un setup qui tombe une séance où les lignes ont déjà
        tradé n'est pas un gain qui s'ajoute, c'est un trade qui prend la
        place d'un autre — et sur ces marchés l'autre rapporte plus. C'est
        donc cette colonne, et pas le $/mois, qui dit si l'idée vaut quelque
        chose à côté de l'existant.
      */
      let collisions = 0;
      let libres: Trade[] = [];
      try {
        const livre = JSON.parse(readFileSync("prisma/databento-results.json", "utf8")) as {
          symbol: string; result: { top: { trades: number[][] }[] };
        }[];
        const sien = livre.find((x) => x.symbol === symbole)?.result.top[0];
        if (sien?.trades?.length) {
          const joursPlan = new Set(sien.trades.map((tr) => sessionDay(tr[0] * 60000)));
          collisions = tous.filter((x) => joursPlan.has(sessionDay(x.t))).length;
          // Les trades qui tombent une séance LIBRE : ceux-là s'ajoutent
          // vraiment, les autres remplacent un trade qui rapporte plus.
          libres = tous.filter((x) => !joursPlan.has(sessionDay(x.t)));
        }
      } catch {
        collisions = -1;
      }
      console.log(
        `${symbole.padEnd(3)} │ ${String(t.n).padStart(4)} tr (${(t.n / mois).toFixed(1).padStart(4)}/mois) │ ` +
          `${t.taux.toFixed(0).padStart(3)} % · ${t.tauxResolus.toFixed(0).padStart(3)} % résolus │ ` +
          `${t.mensuel.toFixed(0).padStart(6)} $/mois │ ${t.parTrade.toFixed(0).padStart(5)} $/tr │ ` +
          `moitiés ${h1.mensuel.toFixed(0).padStart(6)} → ${h2.mensuel.toFixed(0).padStart(6)} $/mois │ ` +
          `${String(collisions).padStart(3)} collisions (${((100 * collisions) / Math.max(t.n, 1)).toFixed(0)} %)`
      );
      const c = compte(tous);
      console.log(
        `    compte : drawdown EOD ${c.dd.toFixed(0)} $${c.dd > LIMITE_DD ? ` AU-DESSUS DE ${LIMITE_DD}` : ` (sur ${LIMITE_DD})`} · ` +
          `pire journée ${c.pire.toFixed(0)} $${c.pire + LIMITE_JOUR < 0 ? ` AU-DESSUS DE ${LIMITE_JOUR}` : ` (sur ${LIMITE_JOUR})`}` +
          (c.depasses ? ` · ${c.depasses} journée(s) sous la limite` : "") +
          ` · ${c.seances} séances tradées`
      );
      if (libres.length) {
        const l = bilan(libres);
        const l1 = bilan(libres.filter((x) => x.t < milieu));
        const l2 = bilan(libres.filter((x) => x.t >= milieu));
        console.log(
          `    séances libres seules : ${String(l.n).padStart(3)} tr · ${l.taux.toFixed(0).padStart(3)} % · ` +
            `${l.mensuel.toFixed(0).padStart(6)} $/mois · ${l.parTrade.toFixed(0).padStart(5)} $/tr · ` +
            `moitiés ${l1.mensuel.toFixed(0).padStart(6)} → ${l2.mensuel.toFixed(0).padStart(6)}`
        );
      }
      continue;
    }

    if (DETAIL) {
      console.log(`\n═══ ${symbole} · cinq premiers trades · 2 rebonds, 3× la moyenne, 1,5R ═══`);
      jouer({ nbRebonds: 2, fois: 3, rr: 1.5 }, DETAIL);
      continue;
    }

    console.log(`\n═══ ${symbole} · ${jouables.length} séances · ${mois.toFixed(0)} mois ═══`);
    console.log("  rebonds  volume      RR │ 1ʳᵉ moitié (choix)      │ 2ᵈᵉ moitié (juge)");
    console.log("  ─────────────────────────┼─────────────────────────┼──────────────────────────");
    const candidats: { r: Reglage; h1: ReturnType<typeof bilan>; h2: ReturnType<typeof bilan> }[] = [];
    for (const nbRebonds of [0, 2, 3, 4]) {
      for (const fois of [2, 3, 4]) {
        for (const rr of [1, 1.5, 2]) {
          const r = { nbRebonds, fois, rr };
          const tous = jouer(r);
          const h1 = bilan(tous.filter((x) => x.t < milieu));
          const h2 = bilan(tous.filter((x) => x.t >= milieu));
          candidats.push({ r, h1, h2 });
          console.log(
            `  ${String(nbRebonds || "brut").padStart(7)}  ${String(fois).padStart(2)}×  ${String(rr).padStart(4)}R │ ` +
              `${String(h1.n).padStart(4)} tr ${h1.taux.toFixed(0).padStart(3)} % ${h1.mensuel.toFixed(0).padStart(7)} $/m ${h1.parTrade.toFixed(0).padStart(6)} $/tr │ ` +
              `${String(h2.n).padStart(4)} tr ${h2.taux.toFixed(0).padStart(3)} % ${h2.mensuel.toFixed(0).padStart(7)} $/m ${h2.parTrade.toFixed(0).padStart(6)} $/tr`
          );
        }
      }
    }

    /*
      À quelle heure les trades tombent, et ce qu'ils rapportent heure par
      heure. C'est la question que le trader a posée en premier — « tu trades
      dans quelle séance ? » — et elle vient avant tout réglage : un edge qui
      n'existe qu'à une heure où il ne regarde pas l'écran n'en est pas un.
    */
    const ref = jouer({ nbRebonds: 2, fois: 4, rr: 1 });
    const parH = new Map<number, { n: number; d: number }>();
    for (const t of ref) {
      const e = parH.get(t.heure) ?? { n: 0, d: 0 };
      e.n++;
      e.d += t.dollars;
      parH.set(t.heure, e);
    }
    console.log(`\n  Par heure de Chicago (2 rebonds, 4×, 1R · ${ref.length} trades) :`);
    for (const [h, e] of [...parH.entries()].sort((x, y) => x[0] - y[0])) {
      console.log(
        `    ${String(h).padStart(2)}h │ ${String(e.n).padStart(3)} trades │ ${e.d.toFixed(0).padStart(7)} $ │ ` +
          `${(e.d / e.n).toFixed(0).padStart(5)} $/trade`
      );
    }

    // D'où vient l'argent, pour chaque réglage à 1R : de la cible, ou des
    // sorties à la clôture ?
    console.log("\n  Décomposition sur la 2ᵈᵉ moitié (cible 1R seulement) :");
    for (const c of candidats.filter((x) => x.r.rr === 1)) {
      const h = c.h2;
      console.log(
        `    ${String(c.r.nbRebonds || "brut").padStart(5)} ${c.r.fois}× · ${String(h.n).padStart(3)} tr · ` +
          `${h.taux.toFixed(0).padStart(3)} % sur tout · ${h.tauxResolus.toFixed(0).padStart(3)} % sur les résolus · ` +
          `total ${h.dollars.toFixed(0).padStart(6)} $ = ` +
          `${h.dollarsResolus.toFixed(0).padStart(6)} $ résolus + ${h.dollarsNonResolus.toFixed(0).padStart(5)} $ ` +
          `sur ${h.nonResolus} sorties à la clôture`
      );
    }

    /*
      Le second balayage, sur les trois fuites que les chiffres désignent :
      la sortie à la clôture, le nombre de clôtures de maintien, et l'endroit
      du stop. Tout le reste est FIXÉ au seul réglage qui survivait hors
      échantillon — 2 rebonds, 4× la moyenne, cible 1R — parce que multiplier
      les dimensions multiplie les faux positifs.
    */
    console.log("\n  ── Les trois fuites · 2 rebonds, 4×, 1R ──");
    console.log("  sortie  tenue  stop        │ 1ʳᵉ moitié            │ 2ᵈᵉ moitié (juge)");
    console.log("  ───────────────────────────┼───────────────────────┼───────────────────────");
    const fuites: { nom: string; h1: ReturnType<typeof bilan>; h2: ReturnType<typeof bilan> }[] = [];
    for (const sortieMin of [0, 30, 60, 120]) {
      for (const tenue of [1, 2, 3]) {
        for (const stop of ["plusbas", "gros", "fixe"] as const) {
          const tous = jouer({ nbRebonds: 2, fois: 4, rr: 1, sortieMin, tenue, stop });
          const h1 = bilan(tous.filter((x) => x.t < milieu));
          const h2 = bilan(tous.filter((x) => x.t >= milieu));
          const nom = `${sortieMin || "séance"} ${tenue} ${stop}`;
          fuites.push({ nom, h1, h2 });
          console.log(
            `  ${String(sortieMin || "séance").padStart(6)}  ${String(tenue).padStart(5)}  ${stop.padEnd(10)} │ ` +
              `${String(h1.n).padStart(4)} tr ${h1.taux.toFixed(0).padStart(3)} % ${h1.mensuel.toFixed(0).padStart(6)} $/m │ ` +
              `${String(h2.n).padStart(4)} tr ${h2.taux.toFixed(0).padStart(3)} % ${h2.mensuel.toFixed(0).padStart(6)} $/m`
          );
        }
      }
    }
    const survivants = fuites.filter((x) => x.h2.mensuel >= 200);
    console.log(
      `\n  Critère annoncé d'avance : plus de 200 $/mois sur la 2ᵈᵉ moitié. ` +
        `${survivants.length} sur ${fuites.length} y arrivent` +
        (survivants.length ? ` : ${survivants.map((x) => `${x.nom} (${x.h2.mensuel.toFixed(0)})`).join(", ")}` : ".")
    );

    const utiles = candidats.filter((c) => c.h1.n >= 10);
    const meilleur = utiles.length ? utiles.reduce((a, c) => (c.h1.mensuel > a.h1.mensuel ? c : a)) : null;
    if (meilleur) {
      console.log(
        `\n  Choisi sur la 1ʳᵉ moitié : ${meilleur.r.nbRebonds || "brut"} rebonds, ${meilleur.r.fois}×, ${meilleur.r.rr}R ` +
          `→ ${meilleur.h1.mensuel.toFixed(0)} $/mois\n` +
          `  Ce qu'il donne sur la 2ᵈᵉ, qu'il n'a pas vue : ${meilleur.h2.mensuel.toFixed(0)} $/mois ` +
          `sur ${meilleur.h2.n} trades, ${meilleur.h2.parTrade.toFixed(0)} $ par trade\n` +
          `  Le trade typique : stop ${meilleur.h2.slTicks.toFixed(0)} ticks · ${meilleur.h2.lots.toFixed(0)} lots · ` +
          `${meilleur.h2.slDollars.toFixed(0)} $ de risque · gain médian ${meilleur.h2.gainMed.toFixed(0)} $ · ` +
          `perte médiane ${meilleur.h2.perteMed.toFixed(0)} $`
      );
    }
  }

  console.log(`
Le réglage se CHOISIT sur la première moitié et se JUGE sur la seconde. Le
meilleur chiffre de la colonne de gauche est à peu près ce que le hasard donne
quand on essaie 36 combinaisons ; seule la colonne de droite dit quelque chose.

Réglages fixes : ${TENUE} clôtures de maintien, entrée ${AU_DELA} ticks au-delà du gros
volume, gros volume accepté jusqu'à ${DANS} ticks du bord, rebond cherché à ${AUTOUR} ticks
du bord brut, profil glissant sur ${FENETRE_JOURS} JOURS calendaires — une
vingtaine de séances, pas trente. TENUE= AU_DELA= DANS= AUTOUR= FENETRE_JOURS=
les règlent.`);
})();
