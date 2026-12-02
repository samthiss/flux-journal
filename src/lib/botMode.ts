/**
 * Jusqu'où le bot d'exécution travaille.
 *
 * Il y avait une case à cocher, « poser l'ordre tout seul », et elle cachait
 * une troisième position : couper le bot sans rien casser dans le journal. Les
 * trois niveaux sont donc nommés une fois pour toutes ici.
 *
 * - `complete` : le journal pose l'ordre dès que le prix approche d'une zone,
 *   dans les fenêtres, et le bot l'exécute. Des ordres réels partent sans que
 *   personne ne regarde.
 * - `semi` : le journal propose, rien ne part avant un clic sur POSÉ ou
 *   ANNULER. Le défaut.
 * - `off` : le bot ne reçoit plus rien. Le journal propose et tient les
 *   comptes comme avant, mais c'est le trader qui clique dans VolFix.
 *
 * Module pur, et il doit le rester : l'affichage l'importe, donc il part dans
 * le navigateur.
 */
export const MODES_BOT = ["complete", "semi", "off"] as const;
export type ModeBot = (typeof MODES_BOT)[number];

/** Le réglage prudent : le bot n'agit que sur un clic. */
export const MODE_BOT_DEFAUT: ModeBot = "semi";

/** Une valeur venue de la base ou du réseau, ramenée à un mode connu. */
export const modeBot = (v: unknown): ModeBot => (MODES_BOT as readonly string[]).includes(String(v)) ? (String(v) as ModeBot) : MODE_BOT_DEFAUT;

/** Le journal pose les ordres lui-même. */
export const poseSeul = (m: ModeBot) => m === "complete";

/** Le bot a le droit de toucher à VolFix. */
export const botActif = (m: ModeBot) => m !== "off";

/** Ce qu'on en montre : le mot du bouton, et ce que le niveau fait. */
export const ETIQUETTES_BOT: Record<ModeBot, { titre: string; quoi: string }> = {
  complete: {
    titre: "COMPLÈTE",
    quoi: "Le journal pose l'ordre tout seul quand le marché approche d'une zone, et le bot l'exécute. Des ordres réels partent sans que tu regardes.",
  },
  semi: {
    titre: "SEMI",
    quoi: "Le journal propose, le bot exécute ton clic : POSÉ, ANNULER, SORTIR. Rien ne part sans toi.",
  },
  off: {
    titre: "OFF",
    quoi: "Le bot ne reçoit plus rien. Le journal continue de proposer et de tenir les comptes, à toi de cliquer dans VolFix.",
  },
};
