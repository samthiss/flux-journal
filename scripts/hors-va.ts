/**
 * Quand le marché sort de la Value Area de la veille.
 *
 *   npx tsx scripts/hors-va.ts            # les 7 paires
 *   npx tsx scripts/hors-va.ts ZW 6E
 *
 * Il faut d'abord les profils par séance :
 *
 *   npx tsx scripts/databento-profil.ts
 *
 * La Value Area est la fourchette de prix où 70 % du volume de la séance s'est
 * échangé. En sortir, c'est quitter la zone où les deux camps étaient d'accord
 * — et c'est l'événement que Market Profile regarde depuis cinquante ans.
 *
 * Ce qui est compté, par séance, sans jouer aucune stratégie :
 *
 *   - où le marché OUVRE par rapport à la VA de la veille : dedans, au-dessus,
 *     en dessous ;
 *   - s'il SORT, à quelle heure la première fois, et de combien il va au-delà ;
 *   - s'il REVIENT dedans avant la fin de la séance ;
 *   - et s'il revient, s'il traverse jusqu'au bord opposé.
 *
 * Ce dernier point est la « règle des 80 % », déjà mesurée le 28.11.2026 et
 * écartée : le bord opposé n'est atteint que 40 % du temps. Il est reporté ici
 * pour que le tableau soit complet, pas comme une piste neuve.
 *
 * La VA employée est celle de la séance PRÉCÉDENTE. Celle du jour n'est connue
 * qu'à sa clôture : s'en servir serait connaître l'avenir.
 */
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { sessionDay } from "@/lib/databento/engine";
import { PAIRS } from "./pairs-table";

type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

const CACHE = path.join(tmpdir(), "flux-databento");

/** L'heure de Chicago de chaque bougie, décalage mesuré une fois par jour. */
function heuresCT(t: Float64Array) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  const out = new Int8Array(t.length);
  const dec = new Map<number, number>();
  for (let i = 0; i < t.length; i++) {
    const j = Math.floor(t[i] / 86400000);
    let d = dec.get(j);
    if (d === undefined) {
      const p = Object.fromEntries(fmt.formatToParts(t[i]).map((x) => [x.type, x.value]));
      d = (((Number(p.hour) * 60 + Number(p.minute) - Math.floor((t[i] % 86400000) / 60000)) % 1440) + 1440) % 1440;
      dec.set(j, d);
    }
    out[i] = Math.floor(((Math.floor(t[i] / 60000) + d) % 1440) / 60);
  }
  return out;
}

/**
 * Combien de minutes d'affilée entièrement au-delà du bord pour parler
 * d'acceptation. Market Profile demande deux périodes de trente minutes ;
 * trente minutes est le seuil bas, et ACCEPT= le règle.
 */
const ACCEPT = Number(process.env.ACCEPT) || 30;

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(0)} %` : "—");

(async () => {
  const demandes = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PAIRS)).map((s) => s.toUpperCase());

  for (const symbole of demandes) {
    const pair = PAIRS[symbole];
    const spec = CONTRACTS[symbole];
    if (!pair || !spec) {
      console.log(`${symbole} : pas dans le carnet.`);
      continue;
    }
    const f = path.join(CACHE, `${symbole}.profil.json`);
    if (!existsSync(f)) {
      console.log(`${symbole} : pas de profil par séance. Lance : npx tsx scripts/databento-profil.ts ${symbole}`);
      continue;
    }
    const profils = JSON.parse(readFileSync(f, "utf8")) as Record<string, [number, number, number]>;
    const b = bars(symbole, pair.source) as unknown as Barres;
    const heures = heuresCT(b.t);
    const tick = spec.tickSize;

    // Les bornes de chaque séance dans les bougies.
    const bornes = new Map<number, { de: number; a: number }>();
    for (let i = 0; i < b.t.length; i++) {
      const d = sessionDay(b.t[i]);
      const e = bornes.get(d);
      if (e) e.a = i;
      else bornes.set(d, { de: i, a: i });
    }

    type Cas = {
      jour: number;
      ouverture: "dedans" | "dessus" | "dessous";
      sortie: { sens: 1 | -1; heure: number; au_dela: number; revenu: boolean; oppose: boolean } | null;
      /*
        L'ACCEPTATION, qui est la vraie question. Toucher hors de la VA arrive
        presque chaque séance — mesuré : 95 à 100 % des cas, et le retour
        dedans aussi. Ce qui distingue une séance, c'est que le marché RESTE
        dehors : `ACCEPT` minutes d'affilée entièrement au-delà du bord, sans
        repasser dedans. C'est le critère de Market Profile — deux périodes de
        trente minutes hors de la valeur — ramené à la minute.
      */
      accepte: { sens: 1 | -1; idx: number; heure: number; au_dela: number; revenu: boolean } | null;
    };
    const cas: Cas[] = [];

    for (const [d, { de, a }] of [...bornes.entries()].sort((x, y) => x[0] - y[0])) {
      const veille = profils[String(d - 1)];
      if (!veille) continue;
      const [, vah, val] = veille;
      if (!(vah > val)) continue;

      const o = b.o[de];
      const ouverture = o > vah ? "dessus" : o < val ? "dessous" : "dedans";

      /*
        La première sortie : une bougie dont l'extrême dépasse un bord. On part
        de l'état d'ouverture — un marché qui ouvre déjà dehors n'a pas
        « sorti », il était dehors, et c'est un cas différent qu'on compte à
        part.
      */
      let sortie: Cas["sortie"] = null;
      if (ouverture === "dedans") {
        for (let i = de; i <= a; i++) {
          const sens: 1 | -1 | 0 = b.h[i] > vah ? 1 : b.l[i] < val ? -1 : 0;
          if (!sens) continue;
          // Jusqu'où il va au-delà, et s'il revient dans la VA ensuite.
          let auDela = sens === 1 ? b.h[i] - vah : val - b.l[i];
          let revenu = false;
          let oppose = false;
          for (let j = i; j <= a; j++) {
            auDela = Math.max(auDela, sens === 1 ? b.h[j] - vah : val - b.l[j]);
            if (!revenu && (sens === 1 ? b.l[j] < vah : b.h[j] > val)) revenu = true;
            if (revenu && (sens === 1 ? b.l[j] <= val : b.h[j] >= vah)) oppose = true;
          }
          sortie = { sens, heure: heures[i], au_dela: auDela / tick, revenu, oppose };
          break;
        }
      }

      /*
        L'acceptation : la première suite de `ACCEPT` minutes dont la bougie est
        ENTIÈREMENT au-delà du bord. « Entièrement » est ce qui fait la
        différence avec la sortie : une bougie qui dépasse de la mèche mais
        dont le corps est dedans n'est pas une acceptation.
      */
      let accepte: Cas["accepte"] = null;
      if (ouverture === "dedans") {
        for (const sens of [1, -1] as const) {
          let suite = 0;
          for (let i = de; i <= a; i++) {
            const dehors = sens === 1 ? b.l[i] > vah : b.h[i] < val;
            suite = dehors ? suite + 1 : 0;
            if (suite < ACCEPT) continue;
            const debut = i - ACCEPT + 1;
            let auDela = 0;
            let revenu = false;
            for (let j = debut; j <= a; j++) {
              auDela = Math.max(auDela, sens === 1 ? b.h[j] - vah : val - b.l[j]);
              // Revenu DANS la VA, pas au bord opposé : c'est la cassure qui
              // échoue, et c'est elle qui coûte de l'argent à qui l'a suivie.
              if (sens === 1 ? b.l[j] < vah : b.h[j] > val) revenu = true;
            }
            const cand = { sens, idx: debut, heure: heures[debut], au_dela: auDela / tick, revenu };
            // Le premier des deux sens DANS LA SÉANCE : on compare les index de
            // bougie, pas les heures — une séance va de 17h à 17h, donc 2h y
            // vient après 20h et un tri sur l'heure se tromperait.
            if (!accepte || debut < accepte.idx) accepte = cand;
            break;
          }
        }
      }
      cas.push({ jour: d, ouverture, sortie, accepte });
    }

    if (!cas.length) {
      console.log(`${symbole} : aucune séance utilisable.`);
      continue;
    }

    const dedans = cas.filter((c) => c.ouverture === "dedans");
    const sorties = dedans.filter((c) => c.sortie).map((c) => c.sortie!);
    const revenus = sorties.filter((s) => s.revenu);
    const opposes = revenus.filter((s) => s.oppose);
    const auDela = sorties.map((s) => s.au_dela).sort((x, y) => x - y);
    const med = auDela.length ? auDela[Math.floor(auDela.length / 2)] : NaN;

    console.log(`\n═══ ${symbole} · ${cas.length} séances avec une VA de la veille ═══`);
    console.log(
      `  ouverture : ${pct(dedans.length, cas.length)} dedans · ` +
        `${pct(cas.filter((c) => c.ouverture === "dessus").length, cas.length)} au-dessus · ` +
        `${pct(cas.filter((c) => c.ouverture === "dessous").length, cas.length)} en dessous`
    );
    console.log(
      `  parmi celles qui ouvrent DEDANS (${dedans.length}) : ` +
        `${pct(sorties.length, dedans.length)} sortent de la VA dans la séance`
    );
    if (sorties.length) {
      console.log(
        `      sens : ${pct(sorties.filter((s) => s.sens === 1).length, sorties.length)} par le haut · ` +
          `au-delà médian ${med.toFixed(0)} ticks (q90 ${auDela[Math.floor(0.9 * auDela.length)].toFixed(0)})`
      );
      console.log(
        `      puis : ${pct(revenus.length, sorties.length)} reviennent dans la VA · ` +
          `et parmi eux ${pct(opposes.length, revenus.length)} atteignent le bord opposé`
      );
      // L'heure de la première sortie : si elle se concentre, c'est exploitable.
      const parHeure = new Map<number, number>();
      for (const s of sorties) parHeure.set(s.heure, (parHeure.get(s.heure) ?? 0) + 1);
      const top = [...parHeure.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5);
      console.log(`      heure de la première sortie : ${top.map(([h, n]) => `${h}h ${pct(n, sorties.length)}`).join(" · ")}`);
    }

    /*
      L'acceptation, la mesure qui reste quand la sortie ne dit rien : rester
      ACCEPT minutes entières au-delà du bord.
    */
    const acc = dedans.filter((c) => c.accepte).map((c) => c.accepte!);
    const accRev = acc.filter((s) => s.revenu);
    const accLoin = acc.map((s) => s.au_dela).sort((x, y) => x - y);
    console.log(
      `  ACCEPTÉ dehors (${ACCEPT} min entières au-delà) : ${pct(acc.length, dedans.length)} des séances ouvertes dedans`
    );
    if (acc.length) {
      console.log(
        `      au-delà médian ${accLoin[Math.floor(accLoin.length / 2)].toFixed(0)} ticks ` +
          `(q90 ${accLoin[Math.floor(0.9 * accLoin.length)].toFixed(0)}) · ` +
          `${pct(accRev.length, acc.length)} finissent par revenir dans la VA`
      );
      const parH = new Map<number, number>();
      for (const s of acc) parH.set(s.heure, (parH.get(s.heure) ?? 0) + 1);
      const t2 = [...parH.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5);
      console.log(`      heure de l'acceptation : ${t2.map(([h, n]) => `${h}h ${pct(n, acc.length)}`).join(" · ")}`);
    }
  }

  console.log(`
La VA employée est celle de la VEILLE : celle du jour n'est connue qu'à sa
clôture, s'en servir serait connaître l'avenir.

Les séances qui OUVRENT déjà hors de la VA sont comptées à part et n'entrent
pas dans « sortent de la VA » : elles n'ont pas sorti, elles étaient dehors.
C'est un autre setup, et le mélanger gonflerait le taux de sortie.

« atteignent le bord opposé » est la règle des 80 %, mesurée le 28.11.2026 et
écartée. Elle est là pour que le tableau soit complet, pas comme une piste
neuve.`);
})();
