/**
 * Le profil de volume composite des N dernières séances.
 *
 *   npx tsx scripts/profil-30j.ts ZW             # 30 séances
 *   npx tsx scripts/profil-30j.ts ZW 60          # 60 séances
 *   npx tsx scripts/profil-30j.ts                # les 7 paires
 *
 * Un profil de volume ne dépend PAS de l'unité de temps du graphique. En H1
 * comme en M1, c'est le même volume aux mêmes prix : l'unité de temps ne
 * change que la finesse avec laquelle on le reconstitue quand on part de
 * bougies. Ici on part des trades eux-mêmes, donc il n'y a rien à
 * reconstituer — c'est le profil exact, plus fin que ce qu'un H1 peut montrer.
 *
 * Ce qui sort :
 *
 *   - POC, VAH, VAL du composite, et son étendue ;
 *   - l'histogramme, une ligne par palier de prix, du plus haut au plus bas ;
 *   - les HVN et LVN : les paliers où le volume fait un maximum ou un minimum
 *     local, c'est-à-dire les prix que le marché a acceptés et ceux qu'il a
 *     refusés ;
 *   - la position des niveaux tracés à la main, pour voir lesquels tombent sur
 *     un nœud de volume et lesquels tombent dans un creux.
 *
 * Les paliers sont calculés pour qu'il y en ait une cinquantaine : un
 * histogramme au tick ferait des centaines de lignes illisibles, et le
 * regroupement ne change ni le POC ni la Value Area, qui sont calculés au tick
 * avant regroupement.
 */
import { CONTRACTS } from "@/lib/contracts";
import { ARCHIVES, chargerTrades, contratDeTete, valueArea } from "@/lib/databento/trades";
import { PAIRS } from "./pairs-table";

/** Combien de lignes d'histogramme on veut à l'écran, à peu près. */
const PALIERS = 48;
/** La largeur de la barre la plus longue, en caractères. */
const LARGEUR = 46;

const jourEnDate = (j: number) => new Date(j * 86400000).toISOString().slice(0, 10);

(async () => {
  const args = process.argv.slice(2);
  const nbSeances = Number(args.find((a) => /^\d+$/.test(a))) || 30;
  const demandes = args.filter((a) => ARCHIVES[a.toUpperCase()]).map((a) => a.toUpperCase());

  for (const symbole of demandes.length ? demandes : Object.keys(ARCHIVES)) {
    const tick = CONTRACTS[symbole].tickSize;
    const c = chargerTrades(ARCHIVES[symbole], tick);
    const tete = contratDeTete(c);

    /*
      Le volume par tick, séance par séance, en ne gardant que le contrat de
      tête — sans quoi un jour de roll empilerait deux échéances dont les prix
      ne sont pas les mêmes.
    */
    const parSeance = new Map<number, Map<number, number>>();
    for (const [k, m] of c.profils) {
      const [contrat, jour] = k.split("|");
      const d = Number(jour);
      if (tete.get(d) !== contrat && tete.get(d - 1) !== contrat) continue;
      const vol = [...m.values()].reduce((a, b) => a + b, 0);
      const ancien = parSeance.get(d);
      if (ancien && [...ancien.values()].reduce((a, b) => a + b, 0) >= vol) continue;
      parSeance.set(d, m);
    }

    const seances = [...parSeance.keys()].sort((a, b) => a - b).slice(-nbSeances);
    if (!seances.length) {
      console.log(`${symbole} : aucune séance lisible.`);
      continue;
    }

    // Le composite : on additionne les séances retenues, tick par tick.
    const composite = new Map<number, number>();
    for (const d of seances) {
      for (const [k, v] of parSeance.get(d)!) composite.set(k, (composite.get(k) ?? 0) + v);
    }

    const va = valueArea(composite);
    if (!va) continue;
    const [pocTk, vahTk, valTk] = va;
    const ticks = [...composite.keys()].sort((a, b) => a - b);
    const bas = ticks[0];
    const haut = ticks[ticks.length - 1];
    const total = [...composite.values()].reduce((a, b) => a + b, 0);

    /*
      Le regroupement en paliers, pour l'affichage seul. Le POC et la Value
      Area restent ceux du tick : regrouper d'abord déplacerait le POC vers le
      palier le plus large, ce qui n'est pas la même chose.
    */
    const parPalier = Math.max(1, Math.round((haut - bas + 1) / PALIERS));
    const paliers = new Map<number, number>();
    for (const [k, v] of composite) {
      const p = Math.floor((k - bas) / parPalier);
      paliers.set(p, (paliers.get(p) ?? 0) + v);
    }
    const max = Math.max(...paliers.values());
    const prixDe = (p: number) => (bas + p * parPalier) * tick;

    const dec = tick < 0.001 ? 5 : tick < 0.1 ? 4 : 2;
    const fmt = (x: number) => x.toFixed(dec);
    console.log(
      `\n═══ ${symbole} · profil composite de ${seances.length} séances · ` +
        `${jourEnDate(seances[0])} → ${jourEnDate(seances[seances.length - 1])} ═══`
    );
    console.log(
      `    POC ${fmt(pocTk * tick)} · VA ${fmt(valTk * tick)} – ${fmt(vahTk * tick)} ` +
        `(${vahTk - valTk} ticks) · étendue ${fmt(bas * tick)} – ${fmt(haut * tick)} ` +
        `(${haut - bas} ticks) · ${(total / 1000).toFixed(0)} k contrats\n`
    );

    const niveaux = PAIRS[symbole]?.levels ?? [];
    for (let p = Math.floor((haut - bas) / parPalier); p >= 0; p--) {
      const v = paliers.get(p) ?? 0;
      const prix = prixDe(p);
      const prixHaut = prix + parPalier * tick;
      const barre = "█".repeat(Math.round((LARGEUR * v) / max));
      // Les repères, dans l'ordre où ils comptent : le POC d'abord.
      const dans = (x: number) => x >= prix - tick / 2 && x < prixHaut - tick / 2;
      const marques: string[] = [];
      if (dans(pocTk * tick)) marques.push("◀ POC");
      if (dans(vahTk * tick)) marques.push("◀ VAH");
      if (dans(valTk * tick)) marques.push("◀ VAL");
      for (const L of niveaux) if (dans(L)) marques.push(`◀ ta ligne ${fmt(L)}`);
      // La ligne porte l'étendue du palier, pas son bas seul : sinon le POC,
      // qui est un tick et non un palier, a l'air posé sur la mauvaise ligne.
      const etiquette = `${fmt(prix)}–${fmt(prixHaut - tick)}`;
      console.log(
        `  ${etiquette.padStart(21)} │${barre.padEnd(LARGEUR)} ${((100 * v) / total).toFixed(1).padStart(4)} %  ${marques.join("  ")}`
      );
    }

    /*
      HVN et LVN sur les paliers : un maximum local est un prix que le marché a
      accepté, un minimum local un prix qu'il a traversé sans y traiter. On ne
      regarde que les paliers non vides et on exige d'être au-dessus (ou en
      dessous) des deux voisins, sinon le moindre bruit compte pour un nœud.
      Les extrêmes sont écartés : ils n'ont pas deux voisins.
    */
    const liste = [...paliers.keys()].sort((a, b) => a - b);
    const hvn: number[] = [];
    const lvn: number[] = [];
    for (let i = 1; i < liste.length - 1; i++) {
      const v = paliers.get(liste[i])!;
      const g = paliers.get(liste[i - 1])!;
      const d = paliers.get(liste[i + 1])!;
      if (v > g && v > d && v > max * 0.25) hvn.push(liste[i]);
      if (v < g && v < d && v < max * 0.15) lvn.push(liste[i]);
    }
    const dire = (l: number[]) => (l.length ? l.sort((a, b) => b - a).map((p) => fmt(prixDe(p))).join("  ") : "aucun");
    console.log(`\n  HVN (volume accepté) : ${dire(hvn)}`);
    console.log(`  LVN (volume refusé)  : ${dire(lvn)}`);

    // Où tombent les lignes tracées à la main, en part du volume du palier.
    if (niveaux.length) {
      console.log("\n  Tes lignes dans ce profil :");
      for (const L of [...niveaux].sort((a, b) => b - a)) {
        const k = Math.round(L / tick);
        if (k < bas || k > haut) {
          console.log(`    ${fmt(L)} · hors de l'étendue des ${seances.length} séances`);
          continue;
        }
        const p = Math.floor((k - bas) / parPalier);
        const v = paliers.get(p) ?? 0;
        const part = (100 * v) / total;
        const rang = [...paliers.values()].filter((x) => x > v).length + 1;
        const quoi = v > max * 0.25 ? "nœud de volume" : v < max * 0.15 ? "creux de volume" : "ni l'un ni l'autre";
        console.log(`    ${fmt(L)} · ${part.toFixed(1)} % du volume · ${rang}ᵉ palier sur ${paliers.size} · ${quoi}`);
      }
    }
  }

  console.log(`
Comment lire :

  POC   le prix le plus échangé du composite. C'est l'aimant : le marché y
        revient parce que c'est là que les deux camps se sont mis d'accord.
  VA    les 70 % du volume autour du POC. Au-dessus du VAH ou sous le VAL, le
        prix est hors de la zone où il a passé l'essentiel de son temps.
  HVN   un palier plus échangé que ses deux voisins : un prix accepté, donc un
        endroit où le prix ralentit et fait des allers-retours.
  LVN   un palier moins échangé que ses deux voisins : un prix refusé, traversé
        vite. C'est là que les mouvements s'accélèrent.

  L'unité de temps du graphique n'entre pas là-dedans : le profil est construit
  sur les transactions, pas sur des bougies.`);
})();
