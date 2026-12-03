/**
 * Le réarmement de l'application dit-il la même chose que le backtest ?
 *
 *   npx tsx scripts/essai-rearmement.ts            # les 7 paires
 *   npx tsx scripts/essai-rearmement.ts 6E
 *
 * Les deux ne tiennent pas le même état, et c'est le trader qui l'a vu le
 * 02.12.2026 : « si pendant la nuit il touche la zone puis passe sous le SL,
 * la zone de réarmement n'est plus valable, non ? »
 *
 * LE BACKTEST (`findTouches`) garde un **côté armé**. Une bougie entièrement
 * à 30 ticks au-dessus de la ligne arme un ACHAT — le prix est au-dessus, il
 * redescendra dessus. Entièrement 30 ticks en dessous, elle arme une VENTE.
 * Et chaque touche **consomme** cet état : il faut repartir à 30 ticks pour
 * réarmer. Une ligne traversée ne se rejoue donc pas dans le même sens.
 *
 * L'APPLICATION (`releverZones`) garde une **distance maximale** depuis la
 * dernière touche, sans mémoire du côté. À 30 ticks, la zone est déclarée
 * jouable, et le sens est déduit de la position du prix au moment où l'ordre
 * se pose.
 *
 * Les deux coïncident dans les cas simples : touche, éloignement d'un côté,
 * retour. Ils divergent dès que le prix fait des allers-retours — la distance
 * maximale reste acquise alors que l'état armé a été consommé par une touche
 * intermédiaire.
 *
 * Ce script rejoue les mêmes bougies dans les deux modèles, minute par
 * minute, et compte les minutes où ils ne disent pas la même chose de la même
 * zone. Rien n'est supposé : s'ils s'accordent, il n'y a rien à corriger.
 */
import { bars } from "@/lib/databento/load";
import { CONTRACTS } from "@/lib/contracts";
import { MARGE_TICKS, REARME_TICKS } from "@/lib/tradingPlan";
import { ETAT_NEUF, avancer, jouable } from "@/lib/zoneArm";
import { PAIRS } from "./pairs-table";

type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

(async () => {
  const symboles = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PAIRS)).map((s) => s.toUpperCase());
  console.log("marché │ zone        │ minutes jouables  │ désaccords        │ dont app jouable, backtest non");
  console.log("───────┼─────────────┼───────────────────┼───────────────────┼───────────────────────────────");

  for (const symbole of symboles) {
    const pair = PAIRS[symbole];
    const spec = CONTRACTS[symbole];
    const b = bars(symbole, pair.source) as unknown as Barres;
    const tick = spec.tickSize;
    const offset = Math.abs(pair.offset ?? 1);

    let totalDes = 0, totalMin = 0, totalAppSeule = 0, totalBtSeule = 0, totalOrdres = 0;
    const exclues = new Set(pair.excludeHours);
    // L'heure de Chicago de chaque bougie, pour savoir si un ordre pourrait se poser.
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "numeric", hourCycle: "h23" });
    const heures = new Int8Array(b.t.length);
    const dec = new Map<number, number>();
    for (let i = 0; i < b.t.length; i++) {
      const j = Math.floor(b.t[i] / 86400000);
      let d = dec.get(j);
      if (d === undefined) {
        const p = Object.fromEntries(fmt.formatToParts(b.t[i]).map((x) => [x.type, x.value]));
        d = (((Number(p.hour) * 60 + Number(p.minute) - Math.floor((b.t[i] % 86400000) / 60000)) % 1440) + 1440) % 1440;
        dec.set(j, d);
      }
      heures[i] = Math.floor(((Math.floor(b.t[i] / 60000) + d) % 1440) / 60);
    }

    for (const L of pair.levels) {
      /*
        1. Le modèle du backtest : les intervalles où une touche est ouverte,
        c'est-à-dire où la zone a été jouée. Entre deux touches, l'état armé
        dit si la zone est jouable. On reconstruit ici le même automate que
        `findTouches`, pour avoir l'état minute par minute plutôt que la liste
        des touches.
      */
      const eps = tick * 1e-3;
      const rearm = REARME_TICKS * tick;
      const reach = offset * tick;
      const btJouable = new Uint8Array(b.t.length);
      let armed: 0 | 1 | -1 = 0;
      let ouverte = false;
      for (let i = 0; i < b.t.length; i++) {
        const lo = b.l[i], hi = b.h[i];
        const side: 0 | 1 | -1 = lo >= L + rearm - eps ? 1 : hi <= L - rearm + eps ? -1 : 0;
        if (side) {
          ouverte = false;
          armed = side;
        } else if (armed && !ouverte) {
          const touched = armed === 1 ? lo <= L + reach + eps : hi >= L - reach - eps;
          if (touched) {
            ouverte = true;
            armed = 0;
          }
        }
        // Jouable = un côté est armé et aucune touche n'est en cours.
        btJouable[i] = armed && !ouverte ? 1 : 0;
      }

      /*
        2. Le modèle de l'application, pris dans `src/lib/zoneArm.ts` — le
        module que `releverZones` utilise. La comparaison n'est donc pas
        circulaire : on confronte le code qui tourne en production à celui du
        moteur, et la touche est donnée comme le moteur la définit.
      */
      const appJouable = new Uint8Array(b.t.length);
      let etat = ETAT_NEUF;
      for (let i = 0; i < b.t.length; i++) {
        const c = { t: b.t[i], h: b.h[i], l: b.l[i] };
        const touche = etat.arme === 1 ? c.l <= L + reach + eps : etat.arme === -1 ? c.h >= L - reach - eps : false;
        etat = avancer(etat, c, L, tick, REARME_TICKS, touche);
        appJouable[i] = jouable(etat) ? 1 : 0;
      }

      /*
        Une minute de désaccord ne coûte que si l'appli y poserait vraiment :
        il faut que le prix soit à portée (MARGE_TICKS de la zone) et dans une
        fenêtre d'ordres. Le reste du temps le désaccord est invisible.

        Et on ne compte qu'UN ordre par séance et par zone, comme le plan :
        sinon on compterait les minutes d'une même occasion.
      */
      let des = 0, mins = 0, appSeule = 0, btSeule = 0;
      const seancesEnTrop = new Set<number>();
      for (let i = 0; i < b.t.length; i++) {
        if (appJouable[i] || btJouable[i]) mins++;
        if (appJouable[i] === btJouable[i]) continue;
        des++;
        if (appJouable[i]) {
          appSeule++;
          const h = heures[i];
          const aPortee = Math.min(Math.abs(b.h[i] - L), Math.abs(b.l[i] - L)) / tick <= MARGE_TICKS;
          if (aPortee && h >= 2 && h < 14 && !exclues.has(h)) seancesEnTrop.add(Math.floor((b.t[i] + 2 * 3600000) / 86400000));
        } else btSeule++;
      }
      totalOrdres += seancesEnTrop.size;
      totalDes += des;
      totalMin += mins;
      totalAppSeule += appSeule;
      totalBtSeule += btSeule;
      console.log(
        `${symbole.padEnd(6)} │ ${L.toString().padEnd(11)} │ ${String(mins).padStart(9)} min      │ ` +
          `${String(des).padStart(9)} (${((100 * des) / Math.max(mins, 1)).toFixed(0).padStart(2)} %) │ ${String(appSeule).padStart(9)}`
      );
    }
    console.log(
      `${symbole.padEnd(6)} │ TOTAL       │ ${String(totalMin).padStart(9)} min      │ ` +
        `${String(totalDes).padStart(9)} (${((100 * totalDes) / Math.max(totalMin, 1)).toFixed(0).padStart(2)} %) │ ` +
        `${String(totalAppSeule).padStart(9)} · backtest seul ${totalBtSeule}`
    );
    console.log(`       │ ORDRES      │ ${totalOrdres} séance(s) par an où l'appli poserait un ordre que le backtest refuse`);
    console.log("───────┼─────────────┼───────────────────┼───────────────────┼───────────────────────────────");
  }

  console.log(`
« app jouable, backtest non » est la colonne qui coûte de l'argent : l'appli
propose un ordre que le backtest n'aurait jamais pris, donc un trade qui n'est
pas dans les chiffres du plan. L'inverse — backtest jouable, appli non — fait
seulement manquer un trade, ce qui est l'erreur que le plan préfère.
`);
})();
