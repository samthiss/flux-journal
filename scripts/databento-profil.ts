/**
 * Le profil de volume de chaque séance : POC, VAH et VAL.
 *
 *   npx tsx scripts/databento-profil.ts          # les 7 paires
 *   npx tsx scripts/databento-profil.ts 6E ZN    # celles-là seulement
 *
 * Lit les fichiers de trades Databento — une ligne par transaction, un prix et
 * une taille — et compte le volume échangé à chaque tick. Les bougies d'1 min
 * du cache ne peuvent pas répondre : elles ne gardent qu'un total par minute,
 * et le répartir sur la fourchette serait une invention. Ici c'est le vrai
 * profil.
 *
 * La lecture elle-même est dans `src/lib/databento/trades.ts`, partagée avec
 * `scripts/profil-30j.ts` : deux lecteurs qui dérivent, ce sont deux profils
 * qu'on ne peut plus comparer.
 *
 * Écrit deux fichiers dans le cache :
 *
 *   <SYM>.profil.json  par séance, [POC, VAH, VAL] en prix.
 *   <SYM>.ticks.json   par séance, le volume à chaque index de tick.
 *
 * Le second est ce qui permet de recomposer un profil sur n'importe quelle
 * fenêtre de séances sans relire les archives — notamment un composite
 * GLISSANT, recalculé séance après séance, qui est la seule forme honnête :
 * prendre le composite d'aujourd'hui pour trader l'année serait connaître
 * l'avenir.
 *
 * Le découpage des séances est celui du moteur, 17h Chicago à 17h.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CONTRACTS } from "@/lib/contracts";
import { ARCHIVES, chargerTrades, contratDeTete, valueArea } from "@/lib/databento/trades";

const CACHE = path.join(tmpdir(), "flux-databento");

const demandes = process.argv.slice(2).filter((a) => ARCHIVES[a]);
mkdirSync(CACHE, { recursive: true });

for (const symbol of demandes.length ? demandes : Object.keys(ARCHIVES)) {
  const tick = CONTRACTS[symbol].tickSize;
  const t0 = Date.now();
  const c = chargerTrades(ARCHIVES[symbol], tick);
  const tete = contratDeTete(c);

  const out: Record<string, [number, number, number]> = {};
  const ticks: Record<string, Record<string, number>> = {};
  for (const [k, m] of c.profils) {
    const [contrat, jour] = k.split("|");
    const d = Number(jour);
    // La séance commence la veille à 17h Chicago : le contrat de tête est
    // celui de l'un des deux jours calendaires qu'elle couvre.
    if (tete.get(d) !== contrat && tete.get(d - 1) !== contrat) continue;
    const va = valueArea(m);
    if (!va) continue;
    // Deux contrats sur la même séance (jour de roll) : on garde le plus échangé.
    if (out[jour]) {
      const volAncien = [...(c.profils.get(`${tete.get(d)}|${jour}`) ?? new Map<number, number>()).values()].reduce((a, b) => a + b, 0);
      const volCe = [...m.values()].reduce((a, b) => a + b, 0);
      if (volCe < volAncien) continue;
    }
    out[jour] = [va[0] * tick, va[1] * tick, va[2] * tick];
    ticks[jour] = Object.fromEntries([...m].map(([k, v]) => [String(k), v]));
  }

  writeFileSync(path.join(CACHE, `${symbol}.profil.json`), JSON.stringify(out));
  writeFileSync(path.join(CACHE, `${symbol}.ticks.json`), JSON.stringify(ticks));
  const jours = Object.keys(out);
  const ex = jours.length ? out[jours[jours.length - 1]] : null;
  console.log(
    `${symbol} ${jours.length} séances en ${((Date.now() - t0) / 1000).toFixed(0)} s` +
      (ex ? ` · dernière : POC ${ex[0].toFixed(5)} VAH ${ex[1].toFixed(5)} VAL ${ex[2].toFixed(5)}` : "")
  );
}
