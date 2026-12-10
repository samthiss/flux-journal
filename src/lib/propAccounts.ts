/**
 * Où en est chaque compte prop firm : ce qui reste à gagner pour le passer, et
 * ce qui reste à perdre avant de le perdre.
 *
 * POURQUOI C'EST SAISI À LA MAIN. La firme n'expose rien, et la base de
 * production n'est pas lisible depuis une session de travail. Ces chiffres
 * viennent donc du tableau de bord de la firme, recopiés quand ils changent —
 * exactement comme le drawdown restant, qui est dans le journal depuis le
 * début pour la même raison.
 *
 * POURQUOI UN SEUL FICHIER. L'état d'un compte se lit à deux endroits : la
 * tuile du haut du Trading Plan et le panneau qui liste les comptes. Deux
 * calculs, c'est deux chiffres qui finissent par ne plus s'accorder — le
 * défaut qui a coûté le plus de temps dans ce journal. Le calcul est donc ici,
 * et les deux vues l'appellent.
 *
 * CE QUE LE RYTHME VEUT DIRE. Profit réalisé divisé par les jours OUVRÉS
 * écoulés depuis la date de début, bornes incluses. C'est son rythme à lui, pas
 * celui du backtest : une date d'arrivée calculée sur les 4 745 $/mois du
 * carnet serait une promesse qu'il n'a pas gagnée. Tant qu'il y a moins de cinq
 * jours ouvrés, aucun rythme n'est rendu — un jour de chance donnerait sinon
 * une date d'arrivée absurde.
 */

/** Où la liste des comptes est gardée dans le navigateur. */
export const CLE_COMPTES = "trading-plan-comptes";

/** Au-dessous de ce nombre de jours ouvrés, le rythme ne veut rien dire. */
const JOURS_MIN_RYTHME = 5;

export type Compte = {
  /** Identifiant local, jamais affiché. */
  id: string;
  /** Le nom que le trader lui donne : « 50k master », « slave 2 »… */
  nom: string;
  /**
   * La prop firm : LMI, TopStep, Apex…
   *
   * Texte libre et pas une liste fermée : il en essaie, et une liste à tenir à
   * jour dans le code serait une modification à demander pour chaque nouvelle.
   * Vide est permis — un compte sans firme reste un compte.
   */
  firme: string;
  /** Premier jour du compte, `YYYY-MM-DD`. Vide tant qu'il ne l'a pas saisi. */
  debut: string;
  /** Le profit à atteindre pour passer le compte, en dollars. */
  objectif: number;
  /**
   * Le profit réalisé, saisi à la main, en dollars. Négatif est permis.
   *
   * `null` est le cas NORMAL : le journal connaît chaque trade, donc donner la
   * date de début suffit à calculer le profit, et le redemander serait
   * demander deux fois la même chose. Une valeur ici est une CORRECTION, et
   * elle prime — le chiffre de la firme est le seul qui décide si le compte
   * est passé, et il diffère du journal dès qu'un trade manque, qu'un frais
   * n'est pas compté ou qu'un slave copie dans une autre taille.
   */
  profit: number | null;
  /** Le drawdown restant lu chez la firme, en dollars. `null` si non saisi. */
  dd: number | null;
};

export type EtatCompte = {
  compte: Compte;
  /** Le profit retenu : celui saisi s'il y en a un, sinon celui du journal. */
  profit: number;
  /** Le profit vient du journal et non d'une saisie. */
  auto: boolean;
  /** Part de l'objectif atteinte, 0 à 1 et au-delà. `null` sans objectif. */
  part: number | null;
  /** Ce qu'il reste à gagner. Négatif ou nul quand l'objectif est atteint. */
  reste: number | null;
  /** Jours ouvrés depuis le début, bornes incluses. `null` sans date valide. */
  jours: number | null;
  /** Dollars par jour ouvré. `null` tant que l'échantillon est trop court. */
  rythme: number | null;
  /** Jours ouvrés restants à ce rythme. `null` si le rythme ne le permet pas. */
  joursRestants: number | null;
  /** L'objectif est atteint. */
  passe: boolean;
};

/** Un nombre tel que le trader l'a tapé : espaces et virgule décimale admis. */
export function nombreSaisi(v: string | null | undefined): number | null {
  if (v === null || v === undefined || v.trim() === "") return null;
  const n = Number(v.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/**
 * Les comptes tels qu'ils sortent du navigateur.
 *
 * Tolérant exprès : un stockage qu'on ne sait plus lire ne doit pas effacer la
 * page, il doit rendre une liste vide. Chaque champ est ramené à son type, et
 * un compte sans nom est ignoré — c'est le seul champ sans valeur de repli.
 */
export function lireComptes(brut: string | null): Compte[] {
  if (!brut) return [];
  let data: unknown;
  try {
    data = JSON.parse(brut);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: Compte[] = [];
  for (const x of data) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    const nom = typeof o.nom === "string" ? o.nom.trim() : "";
    if (!nom) continue;
    out.push({
      id: typeof o.id === "string" && o.id ? o.id : `${Date.now()}-${out.length}`,
      nom,
      firme: typeof o.firme === "string" ? o.firme.trim() : "",
      debut: typeof o.debut === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.debut) ? o.debut : "",
      objectif: typeof o.objectif === "number" && Number.isFinite(o.objectif) ? o.objectif : 0,
      profit: typeof o.profit === "number" && Number.isFinite(o.profit) ? o.profit : null,
      dd: typeof o.dd === "number" && Number.isFinite(o.dd) ? o.dd : null,
    });
  }
  return out;
}

export const ecrireComptes = (c: Compte[]) => JSON.stringify(c);

/**
 * Les jours ouvrés de `debut` à `jour`, bornes incluses.
 *
 * Les dates sont des jours civils, pas des instants : comparées en UTC pour
 * que le fuseau du navigateur ne décale pas le compte d'un jour.
 */
export function joursOuvres(debut: string, jour: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(debut) || !/^\d{4}-\d{2}-\d{2}$/.test(jour)) return null;
  const [ad, md, jd] = debut.split("-").map(Number);
  const [ay, my, jy] = jour.split("-").map(Number);
  const fin = Date.UTC(ay, my - 1, jy);
  let t = Date.UTC(ad, md - 1, jd);
  if (t > fin) return null;
  let n = 0;
  for (; t <= fin; t += 864e5) {
    const j = new Date(t).getUTCDay();
    if (j !== 0 && j !== 6) n++;
  }
  return n;
}

/**
 * Le profit du journal entre la date de début du compte et aujourd'hui.
 *
 * Bornes incluses, et les jours sans trade valent zéro plutôt que de manquer.
 * Rend `null` sans date de début : il n'y a alors pas de période à sommer.
 */
export function profitDuJournal(debut: string, jour: string, parJour: Record<string, number>): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(debut) || !/^\d{4}-\d{2}-\d{2}$/.test(jour)) return null;
  let n = 0;
  for (const [k, v] of Object.entries(parJour)) if (k >= debut && k <= jour) n += v;
  return n;
}

/**
 * Tout ce qu'une vue a besoin de savoir d'un compte, calculé une seule fois.
 *
 * `parJour` est le P&L réalisé du journal, par jour (`src/lib/realizedPnl.ts`).
 * Il sert quand le profit n'a pas été saisi, ce qui est le cas normal.
 */
export function etatCompte(compte: Compte, jour: string, parJour: Record<string, number> = {}): EtatCompte {
  const duJournal = compte.debut ? profitDuJournal(compte.debut, jour, parJour) : null;
  const auto = compte.profit === null;
  const profit = compte.profit ?? duJournal ?? 0;
  const part = compte.objectif > 0 ? profit / compte.objectif : null;
  const reste = compte.objectif > 0 ? compte.objectif - profit : null;
  const jours = compte.debut ? joursOuvres(compte.debut, jour) : null;
  const rythme = jours !== null && jours >= JOURS_MIN_RYTHME ? profit / jours : null;
  const joursRestants = rythme !== null && rythme > 0 && reste !== null && reste > 0 ? Math.ceil(reste / rythme) : null;
  return { compte, profit, auto, part, reste, jours, rythme, joursRestants, passe: compte.objectif > 0 && profit >= compte.objectif };
}

/**
 * Le résumé de tous les comptes, tel que la tuile du haut l'affiche.
 *
 * `part` est le profit cumulé sur l'objectif cumulé et non la moyenne des
 * parts : deux comptes de tailles différentes ne pèsent pas pareil dans ce
 * qu'il lui reste à faire.
 *
 * `dd` est le MINIMUM et non la somme : c'est le compte le plus proche de sa
 * limite qui décide, puisque le perdre suffit à casser la série master/slave.
 */
export function resumeComptes(etats: EtatCompte[]): {
  part: number | null;
  profit: number;
  objectif: number;
  passes: number;
  total: number;
  dd: { valeur: number; nom: string } | null;
  joursRestants: number | null;
} {
  const profit = etats.reduce((a, e) => a + e.profit, 0);
  const objectif = etats.reduce((a, e) => a + e.compte.objectif, 0);
  const avecDd = etats.filter((e) => e.compte.dd !== null);
  const pire = avecDd.length ? avecDd.reduce((a, e) => (e.compte.dd! < a.compte.dd! ? e : a)) : null;
  // Le plus lent décide : la série n'est finie que quand le dernier est passé.
  const restants = etats.map((e) => e.joursRestants).filter((j): j is number => j !== null);
  return {
    part: objectif > 0 ? profit / objectif : null,
    profit,
    objectif,
    passes: etats.filter((e) => e.passe).length,
    total: etats.length,
    dd: pire ? { valeur: pire.compte.dd!, nom: pire.compte.nom } : null,
    joursRestants: restants.length === etats.length && restants.length > 0 ? Math.max(...restants) : null,
  };
}
