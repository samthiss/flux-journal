/**
 * Le volume par tick dans les bougies d'1 minute.
 *
 *   npx tsx scripts/volume-minute.ts ZW                       # le résumé sur l'année
 *   npx tsx scripts/volume-minute.ts ZW 2026-11-12 08:30 09:00  # le détail, minute par minute
 *
 * Deux questions différentes, deux sources :
 *
 *   LE RÉSUMÉ part des bougies. `<SYM>.vol.bin` donne le volume de chaque
 *   minute et la bougie donne sa fourchette, donc on sait combien de contrats
 *   par tick de déplacement — la densité. C'est gratuit et ça porte sur
 *   l'année entière, mais ça ne dit rien de la RÉPARTITION dans la minute : une
 *   minute qui échange tout à un seul prix et une minute qui étale son volume
 *   sur dix ticks ont la même densité.
 *
 *   LE DÉTAIL part des trades et donne la vraie répartition, prix par prix.
 *   Il faut une fenêtre de temps : une année au tick et à la minute ne tient
 *   pas en mémoire.
 *
 * Les heures sont celles de Chicago, comme partout dans le plan.
 */
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { volumes } from "@/lib/databento/vwap";
import { ARCHIVES, footprint } from "@/lib/databento/trades";
import { PAIRS } from "./pairs-table";

type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

/** Le quantile d'une liste triée. */
const q = (tri: number[], p: number) => (tri.length ? tri[Math.min(tri.length - 1, Math.floor(p * tri.length))] : NaN);

/** Un horodatage en heure de Chicago, « 08:34 ». */
const heureCT = (t: number) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(t);

(async () => {
  const [brutSym, jour, de, a] = process.argv.slice(2);
  const symbole = (brutSym ?? "").toUpperCase();
  if (!ARCHIVES[symbole]) {
    console.log(`Marchés connus : ${Object.keys(ARCHIVES).join(" ")}`);
    return;
  }
  const spec = CONTRACTS[symbole];
  const tick = spec.tickSize;
  const dec = tick < 0.001 ? 5 : tick < 0.1 ? 4 : 2;
  const fmt = (x: number) => x.toFixed(dec);

  /* ───────────────────────── le détail ───────────────────────── */
  if (jour) {
    // Les bornes sont données en heure de Chicago ; on passe par un décalage
    // mesuré sur la journée plutôt que de le supposer (l'heure d'été change).
    const minuitUTC = Date.parse(`${jour}T00:00:00Z`);
    if (!Number.isFinite(minuitUTC)) {
      console.log("La date s'écrit 2026-11-12.");
      return;
    }
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", hourCycle: "h23" })
        .formatToParts(minuitUTC + 12 * 3600000)
        .map((x) => [x.type, x.value])
    );
    const decalage = (12 - Number(p.hour)) * 3600000;
    const [h1, m1] = (de ?? "00:00").split(":").map(Number);
    const [h2, m2] = (a ?? "23:59").split(":").map(Number);
    const t0 = minuitUTC + decalage + (h1 * 60 + m1) * 60000;
    const t1 = minuitUTC + decalage + (h2 * 60 + m2) * 60000;

    console.log(`Lecture des trades ${symbole}…`);
    const fp = footprint(ARCHIVES[symbole], tick, t0, t1);
    const minutes = [...fp.keys()].sort((x, y) => x - y);
    if (!minutes.length) {
      console.log(`Aucune transaction entre ${de} et ${a} le ${jour}. Les données s'arrêtent peut-être avant.`);
      return;
    }

    console.log(`\n═══ ${symbole} · ${jour} · ${heureCT(minutes[0])} → ${heureCT(minutes[minutes.length - 1])} CT ═══`);
    console.log("Le volume à chaque prix, dans chaque minute. Les prix du haut en premier.\n");

    for (const min of minutes) {
      const m = fp.get(min)!;
      const ks = [...m.keys()].sort((x, y) => y - x);
      const tot = [...m.values()].reduce((x, y) => x + y, 0);
      const max = Math.max(...m.values());
      // L'étendue en ticks compte les prix NON touchés : c'est elle qui dit si
      // la minute a traité en bloc ou s'est promenée.
      const etendue = ks[0] - ks[ks.length - 1] + 1;
      console.log(
        `  ${heureCT(min)} · ${tot} contrats · ${ks.length} prix touchés sur ${etendue} ticks · ` +
          `${(tot / ks.length).toFixed(0)} par prix · ${((100 * max) / tot).toFixed(0)} % au prix le plus chargé`
      );
      for (const k of ks) {
        const v = m.get(k)!;
        console.log(
          `       ${fmt(k * tick).padStart(10)} │${"█".repeat(Math.max(1, Math.round((28 * v) / max))).padEnd(28)} ` +
            `${String(v).padStart(6)}  ${((100 * v) / tot).toFixed(0).padStart(3)} %`
        );
      }
      console.log("");
    }
    return;
  }

  /* ───────────────────────── le résumé ───────────────────────── */
  const b = bars(symbole, PAIRS[symbole].source) as unknown as Barres;
  const vol = volumes(symbole);
  if (!vol) {
    console.log(`Pas de ${symbole}.vol.bin — lance d'abord : npx tsx scripts/databento-volume.ts ${symbole}`);
    return;
  }

  const densites: number[] = [];
  const parMinute: number[] = [];
  const etendues: number[] = [];
  let minutesSansVolume = 0;
  for (let i = 0; i < b.t.length; i++) {
    const v = vol.get(b.t[i]);
    if (v === undefined || v <= 0) {
      minutesSansVolume++;
      continue;
    }
    const etendue = Math.max(1, Math.round((b.h[i] - b.l[i]) / tick) + 1);
    densites.push(v / etendue);
    parMinute.push(v);
    etendues.push(etendue);
  }
  const triD = [...densites].sort((x, y) => x - y);
  const triV = [...parMinute].sort((x, y) => x - y);
  const triE = [...etendues].sort((x, y) => x - y);
  const moy = (l: number[]) => l.reduce((x, y) => x + y, 0) / Math.max(l.length, 1);

  console.log(`\n═══ ${symbole} · ${parMinute.length} minutes avec du volume · ${minutesSansVolume} sans ═══\n`);
  console.log("                             médiane      moyenne       q90        q99        max");
  const ligne = (nom: string, tri: number[], l: number[], d = 0) =>
    console.log(
      `  ${nom.padEnd(25)} ${q(tri, 0.5).toFixed(d).padStart(8)} ${moy(l).toFixed(1).padStart(12)} ` +
        `${q(tri, 0.9).toFixed(d).padStart(10)} ${q(tri, 0.99).toFixed(d).padStart(10)} ${tri[tri.length - 1].toFixed(d).padStart(10)}`
    );
  ligne("contrats par minute", triV, parMinute);
  ligne("étendue en ticks", triE, etendues);
  ligne("contrats par tick", triD, densites, 1);

  console.log(`
  « contrats par tick » = le volume de la minute divisé par son étendue. C'est
  une DENSITÉ, pas une répartition : une minute qui échange tout à un seul prix
  et une minute qui étale son volume sur toute sa fourchette donnent le même
  chiffre. Pour la vraie répartition il faut les trades :

    npx tsx scripts/volume-minute.ts ${symbole} 2026-11-12 08:30 09:00`);
})();
