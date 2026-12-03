/**
 * Le relief d'un profil de volume : ses montagnes et les cols entre elles.
 *
 * Partagé par `scripts/profil-30j.ts`, qui le montre, et par les essais, qui
 * s'en servent pour tracer des zones. Une seule implémentation : deux
 * détections qui dérivent, ce sont deux jeux de zones qu'on ne peut plus
 * comparer.
 */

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
export function montagnes(composite: Map<number, number>, bas: number, haut: number, tick: number, seuil: number, creuxMax: number) {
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
