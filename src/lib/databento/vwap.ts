/**
 * La VWAP de séance, minute par minute, alignée sur les bougies du cache.
 *
 * Le prix pondéré par ce qui s'y est échangé depuis l'ouverture de 17h
 * Chicago, remis à zéro à chaque séance — le même découpage que le moteur
 * (`sessionDay`), pour qu'une VWAP et un trade parlent de la même journée.
 *
 * Le volume vient de `<SYM>.vol.bin`, écrit par `scripts/databento-volume.ts`,
 * parce que le cache de bougies ne garde pas le volume. Une minute sans volume
 * connu ne casse pas la série : elle n'ajoute rien et la VWAP reste celle de
 * la minute d'avant. Les minutes avant le premier échange de la séance valent
 * NaN — il n'y a pas encore de moyenne, et c'est au lecteur de ne rien en
 * conclure.
 */
import { sessionDay } from "@/lib/databento/engine";
import { serie } from "@/lib/databento/cache";
import type { Bars } from "@/lib/databento/parse";

/** Le volume par minute : horodatage → taille échangée. */
export const volumes = (symbol: string) => serie(symbol, "vol");

/**
 * La VWAP de séance pour chaque bougie de `b`, ou `null` si le volume de la
 * paire n'a pas encore été relu.
 */
export function vwapSeance(symbol: string, b: Bars): Float64Array | null {
  const vol = volumes(symbol);
  if (!vol) return null;
  const out = new Float64Array(b.t.length);
  let jour = NaN;
  let pv = 0;
  let v = 0;
  for (let i = 0; i < b.t.length; i++) {
    const j = sessionDay(b.t[i]);
    if (j !== jour) {
      jour = j;
      pv = 0;
      v = 0;
    }
    const q = vol.get(b.t[i]) ?? 0;
    if (q > 0) {
      // Le prix typique de la minute, la convention de la VWAP : une minute
      // n'a pas échangé qu'à sa clôture.
      pv += ((b.h[i] + b.l[i] + b.c[i]) / 3) * q;
      v += q;
    }
    out[i] = v > 0 ? pv / v : NaN;
  }
  return out;
}
