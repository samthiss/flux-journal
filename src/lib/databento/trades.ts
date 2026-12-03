/**
 * Le volume échangé à chaque tick, lu dans les archives de trades Databento.
 *
 * Une ligne par transaction : un horodatage, un prix, une taille. C'est la
 * seule source qui permette un vrai profil de volume — les bougies d'1 min du
 * cache ne gardent qu'un total par minute, et répartir ce total sur la
 * fourchette de la minute serait une invention.
 *
 * Le module est partagé par `scripts/databento-profil.ts` (un profil par
 * séance) et `scripts/profil-30j.ts` (le composite sur N séances), pour que
 * les deux comptent le même volume aux mêmes prix. Deux lecteurs qui dérivent,
 * ce sont deux profils qu'on ne peut plus comparer.
 */
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { sessionDay } from "./engine";

export const DOWNLOADS = path.join(homedir(), "Downloads");

/**
 * Les archives de trades par marché — les mêmes téléchargements que le
 * backtest, mais c'est le `.trades.csv` qu'on y lit et non le CSV de bougies.
 */
export const ARCHIVES: Record<string, string> = {
  "6B": "GLBX-20261113-578Q94WBNM",
  "6E": "GLBX-20261113-ULHBVEC84B",
  "6N": "GLBX-20261113-6B8HPAQ9AC",
  "6C": "GLBX-20261114-XT3UQKQJN8",
  ZN: "GLBX-20261114-5455U3L7DB",
  ZS: "GLBX-20261113-JL6JCCMRCH.zip",
  ZW: "GLBX-20261113-P985XH3AXW.zip",
};

export type Compteurs = {
  /** volume par (contrat, séance, index de tick) */
  profils: Map<string, Map<number, number>>;
  /** volume par (jour calendaire, contrat), pour choisir le contrat de tête */
  parJour: Map<string, number>;
  /** la première et la dernière transaction vues, en ms */
  de: number;
  a: number;
};

export const compteursNeufs = (): Compteurs => ({ profils: new Map(), parJour: new Map(), de: Infinity, a: -Infinity });

/** Lit un CSV de trades et ajoute son volume aux compteurs. */
export function lireTrades(texte: string, tick: number, c: Compteurs) {
  const saut = texte.indexOf("\n");
  const entete = texte.slice(0, saut < 0 ? texte.length : saut).replace(/^﻿/, "").trim().toLowerCase().split(",");
  const col = (n: string) => entete.indexOf(n);
  const iT = ["ts_event", "ts_recv", "timestamp", "time"].map(col).find((i) => i >= 0) ?? -1;
  const iP = col("price");
  const iV = col("size") >= 0 ? col("size") : col("volume");
  const iS = col("symbol");
  const iA = col("action");
  if (iT < 0 || iP < 0 || iS < 0) throw new Error(`Colonnes manquantes : ${entete.join(", ")}`);

  let echelle = 0;
  let pos = saut < 0 ? texte.length : saut + 1;
  while (pos < texte.length) {
    let fin = texte.indexOf("\n", pos);
    if (fin < 0) fin = texte.length;
    const ligne = texte.slice(pos, fin);
    pos = fin + 1;
    if (ligne.length < 5) continue;
    const f = ligne.split(",");
    if (iA >= 0 && f[iA] !== "T") continue;
    const contrat = f[iS];
    // Les spreads entre échéances ne font pas partie du profil du contrat.
    if (!contrat || contrat.includes("-") || contrat.includes(" ")) continue;
    const brut = f[iP];
    if (echelle === 0) echelle = !brut.includes(".") && Math.abs(Number(brut)) > 1e6 ? 1e-9 : 1;
    const prix = Number(brut) * echelle;
    if (!Number.isFinite(prix) || prix <= 0) continue;
    const ts = f[iT];
    // Nanosecondes entières ou ISO, comme le parseur du journal les lit.
    const t = /^\d+$/.test(ts)
      ? ts.length >= 16
        ? Number(ts.slice(0, -6))
        : ts.length >= 13
          ? Number(ts)
          : Number(ts) * 1000
      : Date.parse(ts.replace(" ", "T").replace(/\.(\d{3})\d*/, ".$1"));
    if (!Number.isFinite(t)) continue;
    const taille = iV >= 0 ? Number(f[iV]) || 0 : 1;
    if (taille <= 0) continue;

    if (t < c.de) c.de = t;
    if (t > c.a) c.a = t;

    const jour = Math.floor(t / 86400000);
    const kJour = `${jour}|${contrat}`;
    c.parJour.set(kJour, (c.parJour.get(kJour) ?? 0) + taille);

    const kProfil = `${contrat}|${sessionDay(t)}`;
    let m = c.profils.get(kProfil);
    if (!m) c.profils.set(kProfil, (m = new Map()));
    const k = Math.round(prix / tick);
    m.set(k, (m.get(k) ?? 0) + taille);
  }
}

/** Lit une archive entière — dossier décompressé ou .zip — d'un seul tenant. */
export function chargerTrades(source: string, tick: number): Compteurs {
  const c = compteursNeufs();
  const chemin = path.isAbsolute(source) ? source : path.join(DOWNLOADS, source);
  if (chemin.endsWith(".zip")) {
    const liste = execFileSync("unzip", ["-Z1", chemin], { maxBuffer: 1e7 })
      .toString()
      .split("\n")
      .filter((f) => f.endsWith(".trades.csv"))
      .sort();
    for (const f of liste) lireTrades(execFileSync("unzip", ["-p", chemin, f], { maxBuffer: 2e9 }).toString(), tick, c);
  } else {
    for (const f of readdirSync(chemin).filter((f) => f.endsWith(".trades.csv")).sort()) {
      lireTrades(readFileSync(path.join(chemin, f), "utf8"), tick, c);
    }
  }
  return c;
}

/**
 * Le volume par tick, minute par minute, sur une fenêtre de temps.
 *
 * Ce que les bougies ne peuvent pas donner : `<SYM>.vol.bin` ne garde qu'un
 * total par minute, et le répartir sur la fourchette de la minute serait une
 * invention. Ici chaque transaction est comptée à son prix.
 *
 * La fenêtre est obligatoire parce qu'une année entière au tick et à la minute
 * ne tient pas en mémoire : un an de 6E, c'est 370 000 minutes et plusieurs
 * centaines de prix par minute.
 *
 * Rend, par minute (en ms), le volume à chaque index de tick.
 */
export function footprint(source: string, tick: number, de: number, a: number): Map<number, Map<number, number>> {
  const brut: { t: number; prix: number; taille: number; contrat: string }[] = [];
  parcourirTrades(source, (t, prix, taille, contrat) => {
    if (t >= de && t <= a) brut.push({ t, prix, taille, contrat });
  });
  // Le contrat le plus échangé de la fenêtre : aux jours de roll, mélanger
  // deux échéances empilerait des prix qui n'ont rien à voir.
  const parContrat = new Map<string, number>();
  for (const l of brut) parContrat.set(l.contrat, (parContrat.get(l.contrat) ?? 0) + l.taille);
  let tete = "";
  for (const [c, v] of parContrat) if (v > (parContrat.get(tete) ?? -1)) tete = c;

  const out = new Map<number, Map<number, number>>();
  for (const l of brut) {
    if (l.contrat !== tete) continue;
    const min = Math.floor(l.t / 60000) * 60000;
    let m = out.get(min);
    if (!m) out.set(min, (m = new Map()));
    const k = Math.round(l.prix / tick);
    m.set(k, (m.get(k) ?? 0) + l.taille);
  }
  return out;
}

/**
 * Parcourt les transactions d'une archive dans l'ordre, en appelant `cb` sur
 * chacune. Rien n'est accumulé ici.
 *
 * C'est ce qui permet de traiter une année à mémoire constante : les fichiers
 * Databento sont déjà triés par temps, donc un calcul qui n'a besoin que de la
 * minute en cours — le prix le plus échangé de chaque minute, par exemple —
 * n'a jamais à garder l'année entière.
 */
export function parcourirTrades(source: string, cb: (t: number, prix: number, taille: number, contrat: string) => void): void {
  const chemin = path.isAbsolute(source) ? source : path.join(DOWNLOADS, source);
  const lire = (texte: string) => {
    const saut = texte.indexOf("\n");
    const entete = texte.slice(0, saut < 0 ? texte.length : saut).replace(/^﻿/, "").trim().toLowerCase().split(",");
    const col = (n: string) => entete.indexOf(n);
    const iT = ["ts_event", "ts_recv", "timestamp", "time"].map(col).find((i) => i >= 0) ?? -1;
    const iP = col("price");
    const iV = col("size") >= 0 ? col("size") : col("volume");
    const iS = col("symbol");
    const iA = col("action");
    if (iT < 0 || iP < 0 || iS < 0) throw new Error(`Colonnes manquantes : ${entete.join(", ")}`);
    let echelle = 0;
    let pos = saut < 0 ? texte.length : saut + 1;
    while (pos < texte.length) {
      let fin = texte.indexOf("\n", pos);
      if (fin < 0) fin = texte.length;
      const ligne = texte.slice(pos, fin);
      pos = fin + 1;
      if (ligne.length < 5) continue;
      const f = ligne.split(",");
      if (iA >= 0 && f[iA] !== "T") continue;
      const contrat = f[iS];
      if (!contrat || contrat.includes("-") || contrat.includes(" ")) continue;
      const brutPrix = f[iP];
      if (echelle === 0) echelle = !brutPrix.includes(".") && Math.abs(Number(brutPrix)) > 1e6 ? 1e-9 : 1;
      const prix = Number(brutPrix) * echelle;
      if (!Number.isFinite(prix) || prix <= 0) continue;
      const ts = f[iT];
      const t = /^\d+$/.test(ts)
        ? ts.length >= 16
          ? Number(ts.slice(0, -6))
          : ts.length >= 13
            ? Number(ts)
            : Number(ts) * 1000
        : Date.parse(ts.replace(" ", "T").replace(/\.(\d{3})\d*/, ".$1"));
      if (!Number.isFinite(t)) continue;
      const taille = iV >= 0 ? Number(f[iV]) || 0 : 1;
      if (taille <= 0) continue;
      cb(t, prix, taille, contrat);
    }
  };
  if (chemin.endsWith(".zip")) {
    const liste = execFileSync("unzip", ["-Z1", chemin], { maxBuffer: 1e7 })
      .toString()
      .split("\n")
      .filter((f) => f.endsWith(".trades.csv"))
      .sort();
    for (const f of liste) lire(execFileSync("unzip", ["-p", chemin, f], { maxBuffer: 2e9 }).toString());
  } else {
    for (const f of readdirSync(chemin).filter((f) => f.endsWith(".trades.csv")).sort()) {
      lire(readFileSync(path.join(chemin, f), "utf8"));
    }
  }
}

/**
 * Le contrat de tête de chaque jour calendaire : celui qui a le plus échangé,
 * comme le parseur du journal le choisit. Aux jours de roll, c'est ce qui
 * évite de mélanger deux échéances dans un même profil.
 */
export function contratDeTete(c: Compteurs): Map<number, string> {
  const tete = new Map<number, string>();
  const mieux = new Map<number, number>();
  for (const [k, v] of c.parJour) {
    const [jour, contrat] = k.split("|");
    const d = Number(jour);
    if (v > (mieux.get(d) ?? -1)) {
      mieux.set(d, v);
      tete.set(d, contrat);
    }
  }
  return tete;
}

/**
 * POC, VAH et VAL d'un profil, en index de ticks.
 *
 * On élargit du POC vers l'extérieur, toujours du côté qui a le plus échangé,
 * jusqu'à contenir `part` du volume. C'est la définition de Market Profile, et
 * elle vaut pour une séance comme pour un composite de trente.
 */
export function valueArea(m: Map<number, number>, part = 0.7): [number, number, number] | null {
  const ticks = [...m.keys()].sort((a, b) => a - b);
  if (!ticks.length) return null;
  let total = 0;
  let poc = ticks[0];
  for (const k of ticks) {
    const v = m.get(k)!;
    total += v;
    if (v > m.get(poc)!) poc = k;
  }
  const cible = total * part;
  const i = ticks.indexOf(poc);
  let lo = i;
  let hi = i;
  let somme = m.get(poc)!;
  while (somme < cible && (lo > 0 || hi < ticks.length - 1)) {
    const dessus = hi < ticks.length - 1 ? m.get(ticks[hi + 1])! : -1;
    const dessous = lo > 0 ? m.get(ticks[lo - 1])! : -1;
    if (dessus >= dessous) somme += m.get(ticks[++hi])!;
    else somme += m.get(ticks[--lo])!;
  }
  return [poc, ticks[hi], ticks[lo]];
}
