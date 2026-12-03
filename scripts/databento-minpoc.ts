/**
 * Le prix le plus échangé de chaque minute, pour toute l'année.
 *
 *   npx tsx scripts/databento-minpoc.ts ZN       # une paire
 *   npx tsx scripts/databento-minpoc.ts          # les 7
 *
 * Écrit <SYM>.minpoc.bin dans le cache : pour chaque minute, son horodatage et
 * l'index de tick où il s'est le plus échangé.
 *
 * À quoi ça sert : la stratégie du trader entre « 1 à 2 ticks au-dessus du
 * gros volume ». Il faut donc le PRIX de ce gros volume, pas seulement sa
 * taille. La clôture de la bougie en serait une approximation — passable sur
 * un marché dont la minute médiane fait 2 ticks, fausse sur une minute agitée
 * — et une approximation à l'endroit exact où se décide l'entrée est ce qui
 * transforme une mesure en illusion.
 *
 * Deux passages sur l'archive, pas plus :
 *
 *  1. agrégé, pour savoir quel contrat mène chaque jour — aux jours de roll,
 *     mélanger deux échéances empilerait des prix qui n'ont rien à voir ;
 *  2. séquentiel, à mémoire constante : les fichiers Databento sont triés par
 *     temps, donc dès que la minute change son prix le plus échangé est connu
 *     et on n'a plus à le garder.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CONTRACTS } from "@/lib/contracts";
import { ARCHIVES, chargerTrades, contratDeTete, parcourirTrades } from "@/lib/databento/trades";

const CACHE = path.join(tmpdir(), "flux-databento");

const demandes = process.argv.slice(2).filter((a) => ARCHIVES[a.toUpperCase()]).map((a) => a.toUpperCase());
mkdirSync(CACHE, { recursive: true });

for (const symbole of demandes.length ? demandes : Object.keys(ARCHIVES)) {
  const tick = CONTRACTS[symbole].tickSize;
  const t0 = Date.now();

  const tete = contratDeTete(chargerTrades(ARCHIVES[symbole], tick));

  const minutes: number[] = [];
  const pocs: number[] = [];
  let courante = NaN;
  let compte = new Map<number, number>();
  const fermer = () => {
    if (!Number.isFinite(courante) || !compte.size) return;
    let meilleur = NaN;
    let vu = -1;
    for (const [k, v] of compte) {
      if (v > vu) {
        vu = v;
        meilleur = k;
      }
    }
    minutes.push(courante);
    pocs.push(meilleur);
  };

  parcourirTrades(ARCHIVES[symbole], (t, prix, taille, contrat) => {
    // Le contrat de tête de l'un des deux jours que la séance couvre.
    const j = Math.floor(t / 86400000);
    if (tete.get(j) !== contrat && tete.get(j - 1) !== contrat) return;
    const min = Math.floor(t / 60000) * 60000;
    if (min !== courante) {
      fermer();
      courante = min;
      compte = new Map();
    }
    const k = Math.round(prix / tick);
    compte.set(k, (compte.get(k) ?? 0) + taille);
  });
  fermer();

  // Même forme que .vol.bin : n, puis les n horodatages, puis les n valeurs.
  const a = new Float64Array(1 + 2 * minutes.length);
  a[0] = minutes.length;
  for (let i = 0; i < minutes.length; i++) {
    a[1 + i] = minutes[i];
    a[1 + minutes.length + i] = pocs[i];
  }
  writeFileSync(path.join(CACHE, `${symbole}.minpoc.bin`), Buffer.from(a.buffer));
  console.log(`${symbole} ${minutes.length} minutes en ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
