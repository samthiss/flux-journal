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
/**
 * De combien il faut redescendre d'un sommet, en part du plus haut, pour que
 * ce soit une autre montagne et non une bosse sur le même flanc.
 * Réglable : `RELIEF=0.1 npx tsx scripts/profil-30j.ts ZW` en voit davantage.
 */
const prominence = Number(process.env.RELIEF) || 0.2;
/**
 * Et jusqu'où le fond du col doit descendre, en part du plus petit des deux
 * sommets qu'il sépare. Au-dessus, les deux sommets sont du même massif.
 * Réglable : `CREUX=0.7` accepte des cols plus plats.
 */
const creuxMax = Number(process.env.CREUX) || 0.5;
/** La largeur de la barre la plus longue, en caractères. */
const LARGEUR = 46;

const jourEnDate = (j: number) => new Date(j * 86400000).toISOString().slice(0, 10);

/**
 * Les montagnes du profil, et les cols entre elles.
 *
 * Un profil n'est pas une bosse mais plusieurs : chaque fois que le marché
 * s'arrête à un prix et y traite, il construit une distribution. Entre deux
 * distributions, il y a un col — un prix qu'il a traversé sans s'y arrêter,
 * parce que personne n'était d'accord pour traiter là. C'est le creux que le
 * trader cherche : le prix y repasse vite, dans les deux sens.
 *
 * Le piège, c'est de prendre pour une montagne la moindre bosse sur un flanc.
 * La mesure qui tranche est la PROÉMINENCE, celle des topographes : de combien
 * faut-il descendre depuis un sommet avant de pouvoir remonter vers un sommet
 * plus haut ? Une bosse sur le flanc du POC a une proéminence minuscule, parce
 * qu'on atteint le POC sans vraiment redescendre. Une vraie seconde
 * distribution oblige à traverser son col, donc elle est proéminente.
 *
 * `seuil` est cette proéminence, en part du sommet le plus haut. 0,2 veut dire
 * qu'il faut redescendre d'au moins 20 % du maximum du profil pour qu'on parle
 * de deux montagnes et non d'une.
 */
function montagnes(composite: Map<number, number>, bas: number, haut: number, tick: number, seuil: number, creuxMax: number) {
  /*
    Une grille fine, puis un lissage sur trois cases. Sans lissage, un tick
    plus échangé que ses voisins par hasard crée un sommet ; sans grille fine,
    un col de quelques ticks disparaît dans un palier. Le lissage ne déplace
    pas les sommets, il enlève le grain.
  */
  const pas = Math.max(1, Math.round((haut - bas + 1) / 160));
  const n = Math.floor((haut - bas) / pas) + 1;
  const brut = new Float64Array(n);
  for (const [k, v] of composite) brut[Math.floor((k - bas) / pas)] += v;
  const h = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const g = brut[i - 1] ?? 0;
    const d = brut[i + 1] ?? 0;
    h[i] = (g + 2 * brut[i] + d) / 4;
  }
  const total = brut.reduce((a, b) => a + b, 0);
  const maxH = Math.max(...h);
  const prix = (i: number) => (bas + i * pas) * tick;

  // Les maxima locaux, du plus haut au plus bas.
  const pics: number[] = [];
  for (let i = 1; i < n - 1; i++) if (h[i] > h[i - 1] && h[i] >= h[i + 1]) pics.push(i);
  pics.sort((a, b) => h[b] - h[a]);

  /*
    La proéminence d'un pic : on s'éloigne des deux côtés jusqu'à rencontrer
    plus haut que soi (ou le bord), en retenant le point le plus bas franchi.
    La proéminence est la hauteur au-dessus du plus HAUT de ces deux creux —
    c'est celui-là qu'il faut franchir pour rejoindre un sommet plus élevé.
  */
  const gardes: number[] = [];
  for (const p of pics) {
    let creuxG = h[p];
    let i = p - 1;
    for (; i >= 0 && h[i] <= h[p]; i--) creuxG = Math.min(creuxG, h[i]);
    const bordG = i < 0;
    let creuxD = h[p];
    let j = p + 1;
    for (; j < n && h[j] <= h[p]; j++) creuxD = Math.min(creuxD, h[j]);
    const bordD = j >= n;
    // Un pic qui n'est borné que par le bord du profil est le sommet principal
    // de ce côté : sa proéminence est sa hauteur au-dessus du creux trouvé.
    const col = bordG && bordD ? Math.min(creuxG, creuxD) : bordG ? creuxD : bordD ? creuxG : Math.max(creuxG, creuxD);
    if (h[p] - col >= seuil * maxH) gardes.push(p);
  }
  gardes.sort((a, b) => a - b);

  /*
    La proéminence ne suffit pas, et la première version s'est fait prendre :
    sur 6C elle annonçait neuf montagnes séparées par des cols à 73 % de leurs
    voisins. Un col à 73 %, ce n'est pas un creux, c'est une encoche entre deux
    bosses de la même distribution — sur un marché où le volume est concentré,
    une encoche peu profonde pèse quand même 20 % du maximum, donc elle passe.

    Le second critère est RELATIF : il faut que le fond du col descende sous
    `creuxMax` du plus petit des deux sommets. Sinon les deux sommets sont du
    même massif et on garde le plus haut. On recommence jusqu'à ce que plus
    rien ne fusionne, parce qu'une fusion change les voisins.
  */
  const creuxEntre = (a: number, b: number) => {
    let c = a;
    for (let i = a; i <= b; i++) if (h[i] < h[c]) c = i;
    return c;
  };
  for (let encore = true; encore && gardes.length > 1; ) {
    encore = false;
    for (let g = 0; g + 1 < gardes.length; g++) {
      const a = gardes[g];
      const b = gardes[g + 1];
      const c = creuxEntre(a, b);
      if (h[c] > creuxMax * Math.min(h[a], h[b])) {
        gardes.splice(h[a] < h[b] ? g : g + 1, 1);
        encore = true;
        break;
      }
    }
  }

  /*
    Chaque montagne est ensuite bornée par les cols qui l'encadrent, et par les
    extrêmes du profil pour les deux du bout.
  */
  const cols: { bas: number; haut: number; ticks: number; creux: number; de: number; a: number }[] = [];
  for (let g = 0; g + 1 < gardes.length; g++) {
    const a = gardes[g];
    const b = gardes[g + 1];
    const creux = creuxEntre(a, b);
    /*
      Le col n'est pas un point mais une zone : toutes les cases contiguës qui
      restent sous la moitié du plus petit des deux sommets. C'est cette zone
      qu'on trace sur le graphique, pas une ligne.
    */
    const plafond = Math.min(h[a], h[b]) * 0.5;
    let de = creux;
    let fin = creux;
    while (de > a && h[de - 1] <= plafond) de--;
    while (fin < b && h[fin + 1] <= plafond) fin++;
    cols.push({
      bas: prix(de),
      haut: prix(fin) + pas * tick,
      ticks: (fin - de + 1) * pas,
      creux: (100 * h[creux]) / Math.min(h[a], h[b]),
      de,
      a: fin,
    });
  }

  /*
    Une montagne s'étend d'un bord de col à l'autre, pas jusqu'au point le plus
    bas : sinon elle empiéterait sur le col qui la sépare de sa voisine, et on
    lirait un sommet qui commence dans un creux.
  */
  const sommets = gardes.map((p, g) => {
    const de = g === 0 ? 0 : cols[g - 1].a + 1;
    const a = g === cols.length ? n - 1 : cols[g].de - 1;
    let vol = 0;
    for (let i = de; i <= a; i++) vol += brut[i];
    return { sommet: prix(p), de: prix(de), a: prix(a) + pas * tick, part: (100 * vol) / total };
  });

  return { sommets, cols };
}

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

    // Le relief avant l'histogramme : les cols y sont marqués au passage.
    const relief = montagnes(composite, bas, haut, tick, prominence, creuxMax);

    const niveaux = PAIRS[symbole]?.levels ?? [];
    for (let p = Math.floor((haut - bas) / parPalier); p >= 0; p--) {
      const v = paliers.get(p) ?? 0;
      const prix = prixDe(p);
      const prixHaut = prix + parPalier * tick;
      const barre = "█".repeat(Math.round((LARGEUR * v) / max));
      // Les repères, dans l'ordre où ils comptent : le POC d'abord.
      const dans = (x: number) => x >= prix - tick / 2 && x < prixHaut - tick / 2;
      const marques: string[] = [];
      // Un col chevauche plusieurs paliers : on marque ceux dont le MILIEU
      // tombe dedans. Marquer au moindre chevauchement rallongeait le col d'un
      // palier à chaque bout, et donnait un col qui mord sur sa montagne.
      const milieu = prix + (parPalier * tick) / 2;
      if (relief.cols.some((c) => milieu >= c.bas && milieu < c.haut)) marques.push("◀ COL");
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
      Les montagnes et les cols entre elles, sur une grille plus fine que
      l'affichage. Mesurer le relief sur 48 paliers raterait les cols étroits,
      qui sont justement ceux qui comptent.
    */
    console.log(`\n  ── Le relief : ${relief.sommets.length} montagne(s), ${relief.cols.length} col(s) ──\n`);
    for (let i = relief.sommets.length - 1; i >= 0; i--) {
      const s = relief.sommets[i];
      console.log(
        `  montagne ${i + 1} · sommet ${fmt(s.sommet)} · de ${fmt(s.de)} à ${fmt(s.a)} · ` +
          `${s.part.toFixed(0)} % du volume`
      );
      const col = relief.cols[i - 1];
      if (col) {
        console.log(
          `      ↕ col ${fmt(col.bas)} – ${fmt(col.haut)} (${col.ticks} ticks) · ` +
            `creux à ${col.creux.toFixed(0)} % du plus petit des deux sommets`
        );
      }
    }
    if (!relief.cols.length) {
      console.log("  Une seule distribution : pas de col, le volume fait un seul bloc.");
    }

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
        /*
          Le classement vient du RELIEF, pas d'un seuil sur le volume du
          palier. Un seuil absolu disait n'importe quoi : la ligne ZS 1199,00,
          40ᵉ palier sur 51, passait pour un « nœud de volume » parce qu'elle
          dépassait 25 % du maximum. Ce qui compte est l'endroit où elle tombe
          dans la forme du profil.
        */
        const col = relief.cols.find((c) => L >= c.bas && L < c.haut);
        const mont = relief.sommets.findIndex((s) => L >= s.de && L < s.a);
        const ou = col
          ? `DANS LE COL ${fmt(col.bas)}–${fmt(col.haut)} · creux à ${col.creux.toFixed(0)} %`
          : mont >= 0
            ? `montagne ${mont + 1} · à ${Math.round(Math.abs(L - relief.sommets[mont].sommet) / tick)} ticks du sommet`
            : "entre deux, ni col ni montagne";
        console.log(`    ${fmt(L)} · ${part.toFixed(1)} % du volume · ${rang}ᵉ palier sur ${paliers.size} · ${ou}`);
      }
    }
  }

  console.log(`
Comment lire :

  POC   le prix le plus échangé du composite. C'est l'aimant : le marché y
        revient parce que c'est là que les deux camps se sont mis d'accord.
  VA    les 70 % du volume autour du POC. Au-dessus du VAH ou sous le VAL, le
        prix est hors de la zone où il a passé l'essentiel de son temps.
  montagne  une distribution : un prix autour duquel le marché s'est arrêté et
            a traité. Le prix y ralentit et fait des allers-retours.
  col       entre deux montagnes, un prix traversé sans qu'on y traite, parce
            que personne n'était d'accord pour traiter là. C'est le creux :
            le prix le repasse vite, dans les deux sens. « creux à 4 % » veut
            dire qu'il ne s'y est échangé que 4 % de ce qui s'échange au plus
            petit des deux sommets voisins — un vide franc.

  Deux conditions pour qu'on parle de deux montagnes et non d'une :

    - la PROÉMINENCE, celle des topographes : il faut redescendre d'au moins
      20 % du plus haut sommet du profil avant de pouvoir remonter plus haut.
      Une bosse sur le flanc du POC n'en a presque aucune. RELIEF= la règle.
    - la PROFONDEUR du col, qui est relative : son fond doit descendre sous la
      moitié du plus petit des deux sommets. Sans elle, sur un marché où le
      volume est concentré, une encoche à 73 % de ses voisins pesait quand même
      20 % du maximum et passait pour un col — 6C annonçait neuf montagnes au
      lieu de cinq. CREUX= la règle.

  L'unité de temps du graphique n'entre pas là-dedans : le profil est construit
  sur les transactions, pas sur des bougies.`);
})();
