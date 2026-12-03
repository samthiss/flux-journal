/**
 * Les séries par minute mises en cache, lues de la même façon.
 *
 * Deux fichiers ont la même forme — le nombre de minutes, puis les
 * horodatages, puis les valeurs — et avaient deux lecteurs :
 *
 *   <SYM>.vol.bin     le volume de chaque minute (`scripts/databento-volume.ts`)
 *   <SYM>.minpoc.bin  le prix le plus échangé de chaque minute, en index de
 *                     tick (`scripts/databento-minpoc.ts`)
 *
 * Un seul lecteur, pour que le jour où la forme change il n'y ait qu'un
 * endroit à corriger.
 */
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const CACHE = path.join(tmpdir(), "flux-databento");

/** La série `<SYM>.<suffixe>.bin` : horodatage → valeur, ou `null` si absente. */
export function serie(symbol: string, suffixe: string): Map<number, number> | null {
  const f = path.join(CACHE, `${symbol}.${suffixe}.bin`);
  if (!existsSync(f)) return null;
  const a = new Float64Array(readFileSync(f).buffer.slice(0));
  const n = a[0];
  const m = new Map<number, number>();
  for (let i = 0; i < n; i++) m.set(a[1 + i], a[1 + n + i]);
  return m;
}
