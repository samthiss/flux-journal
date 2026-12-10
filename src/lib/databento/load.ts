/**
 * Lire les barres d'une paire depuis les téléchargements Databento.
 *
 * Sorti du script d'analyse pour qu'un second script — l'essai des zones
 * supply/demand — lise exactement les mêmes barres, par le même chemin et le
 * même cache. Deux chargeurs qui divergent, c'est une comparaison qui ne
 * compare plus rien.
 *
 * Le cache est un `.bin` dans le dossier temporaire : les fichiers d'origine
 * font des centaines de mégaoctets et se reparsent en minutes, le cache en
 * millisecondes. Il se reconstruit tout seul s'il manque.
 *
 * LE CACHE PORTE SUR LE SYMBOLE **ET SA SOURCE**, et il a fallu se faire
 * prendre pour le comprendre. Il ne portait que sur le symbole : le
 * 10.12.2026, après avoir téléchargé trois mois de ZS pour un essai récent,
 * une mesure demandant l'année du plan a reçu les trois mois — sans erreur,
 * sans avertissement, avec des chiffres parfaitement crédibles sur la mauvaise
 * période. C'est le défaut le plus coûteux qu'un cache puisse avoir, et aucune
 * discipline d'appel n'en protège : la source demandée doit décider du fichier
 * rendu.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { parseDatabentoCsv, mergeDatasets, type Dataset } from "@/lib/databento/parse";

export const DOWNLOADS = path.join(homedir(), "Downloads");
export const CACHE = path.join(tmpdir(), "flux-databento");

/**
 * Le fichier de cache d'un couple symbole/source.
 *
 * Le nom de la source est haché parce qu'il contient des barres obliques et
 * des points — un chemin, pas un nom de fichier. Les huit premiers caractères
 * suffisent : il n'y a qu'une poignée de sources par symbole, et une collision
 * demanderait de les choisir exprès.
 */
export const cheminCache = (symbol: string, source: string) =>
  path.join(CACHE, `${symbol}-${createHash("sha256").update(source).digest("hex").slice(0, 8)}.bin`);

export function bars(symbol: string, source: string): Dataset {
  mkdirSync(CACHE, { recursive: true });
  const cached = cheminCache(symbol, source);
  if (existsSync(cached)) {
    const a = new Float64Array(readFileSync(cached).buffer.slice(0));
    const n = a[0];
    const g = (k: number) => a.slice(1 + k * n, 1 + (k + 1) * n);
    return { symbol, t: g(0), o: g(1), h: g(2), l: g(3), c: g(4), n, from: a[1], to: a[n], importedAt: 0 };
  }
  const full = path.join(DOWNLOADS, source);
  /*
    Les deux schémas Databento que le journal sait lire. `trades` est celui des
    7 paires du carnet : une ligne par transaction, des centaines de Mo par an
    et par marché, et le volume par minute se recalcule (scripts/databento-volume.ts).
    `ohlcv-1m` donne directement les bougies ET leur volume pour quelques
    dizaines de Mo : c'est le schéma à prendre pour un marché qu'on essaie, ou
    pour un historique long.
  */
  const lisible = (f: string) => f.endsWith(".trades.csv") || f.endsWith(".ohlcv-1m.csv");
  let parts: Dataset[] = [];
  if (source.endsWith(".csv")) parts = parseDatabentoCsv(readFileSync(full, "utf8"), null);
  else if (source.endsWith(".zip")) {
    const list = execFileSync("unzip", ["-Z1", full], { maxBuffer: 1e7 }).toString().split("\n").filter(lisible).sort();
    for (const f of list) parts.push(...parseDatabentoCsv(execFileSync("unzip", ["-p", full, f], { maxBuffer: 2e9 }).toString(), null));
  } else
    for (const f of readdirSync(full).filter(lisible).sort())
      parts.push(...parseDatabentoCsv(readFileSync(path.join(full, f), "utf8"), null));
  const d = mergeDatasets(parts.filter((p) => p.symbol === symbol));
  const buf = new Float64Array(1 + 5 * d.n);
  buf[0] = d.n;
  [d.t, d.o, d.h, d.l, d.c].forEach((x, k) => buf.set(x, 1 + k * d.n));
  writeFileSync(cached, Buffer.from(buf.buffer));
  return d;
}
