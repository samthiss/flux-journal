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
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { parseDatabentoCsv, mergeDatasets, type Dataset } from "@/lib/databento/parse";

export const DOWNLOADS = path.join(homedir(), "Downloads");
export const CACHE = path.join(tmpdir(), "flux-databento");

export function bars(symbol: string, source: string): Dataset {
  mkdirSync(CACHE, { recursive: true });
  const cached = path.join(CACHE, `${symbol}.bin`);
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
