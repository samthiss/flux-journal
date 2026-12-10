/**
 * Starts the phone reminders with the server: one pass a minute, on the one
 * instance Railway runs. Not during the build, and not on the edge.
 *
 * Le flux de prix en direct démarre ici pour la même raison : c'est le seul
 * endroit qui tourne une fois, dans le processus Node, et une connexion TCP
 * tenue ouverte a besoin d'exactement ça. Il ne démarre que si le journal est
 * réglé sur Databento ; sinon les relevés de Yahoo continuent comme avant.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { remindersTick } = await import("@/lib/reminders");
  const run = () => remindersTick().catch((e) => console.error("reminders:", e));
  console.log("reminders: started, one pass a minute");
  setInterval(run, 60000);
  setTimeout(run, 15000);

  const { demarrerFluxLive } = await import("@/lib/databento/live");
  demarrerFluxLive();
}
