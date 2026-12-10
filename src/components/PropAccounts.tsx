"use client";

import { accentColor, lossColor, winColor } from "@/lib/theme";
import { nombreSaisi, type Compte, type EtatCompte } from "@/lib/propAccounts";

/**
 * Les comptes prop firm : où en est chacun de son objectif, et ce qui lui
 * reste avant sa limite.
 *
 * Il en a plusieurs à la fois — un master et ses slaves — donc c'est une liste
 * et pas un chiffre. Le calcul n'est PAS ici : il est dans
 * `src/lib/propAccounts.ts`, lu aussi par la tuile du haut du Trading Plan.
 * Ce fichier ne fait que dessiner ce que ce calcul rend.
 *
 * La saisie passe par `window.prompt`, comme le drawdown restant juste
 * au-dessus. Ce n'est pas joli, mais c'est ce que le reste de cette page fait
 * déjà, et un formulaire de plus à maintenir pour cinq champs recopiés d'un
 * tableau de bord n'achèterait rien.
 */

const ORANGE = accentColor;
const GAIN = winColor;
const LOSS = lossColor;
const DIM = "#8A8A8A";
const TXT = "#FFF";

const money = (n: number) => `${n < 0 ? "−" : ""}${Math.abs(Math.round(n)).toLocaleString("fr-FR")} $`;

/** La date en JJ.MM, comme partout ailleurs dans le journal. */
const jjmm = (iso: string) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : "—");

/**
 * Demande les champs d'un compte, l'un après l'autre, chacun prérempli.
 *
 * Rend `null` si le trader annule le nom — le seul champ sans valeur de repli.
 * Annuler un autre champ garde la valeur d'avant, ce qui permet de n'en
 * corriger qu'un sans retaper les autres.
 */
function demander(base: Compte | null): Compte | null {
  const nom = window.prompt("Nom du compte (ex. « 50k master ») :", base?.nom ?? "");
  if (nom === null || nom.trim() === "") return null;
  const firme = window.prompt("Prop firm (LMI, TopStep, Apex…) :", base?.firme ?? "");
  const debut = window.prompt("Date de début, AAAA-MM-JJ :", base?.debut ?? new Date().toISOString().slice(0, 10));
  const objectif = window.prompt("Objectif à atteindre pour passer le compte, en $ :", base ? String(base.objectif) : "3000");
  const profit = window.prompt("Profit réalisé à ce jour, en $ :", base ? String(base.profit) : "0");
  const dd = window.prompt("Drawdown restant lu chez la firme, en $ (vide si tu ne l'as pas) :", base?.dd !== null && base?.dd !== undefined ? String(base.dd) : "");
  return {
    id: base?.id ?? `${Date.now()}`,
    nom: nom.trim(),
    firme: (firme ?? base?.firme ?? "").trim(),
    debut: debut && /^\d{4}-\d{2}-\d{2}$/.test(debut.trim()) ? debut.trim() : (base?.debut ?? ""),
    objectif: nombreSaisi(objectif) ?? base?.objectif ?? 0,
    profit: nombreSaisi(profit) ?? base?.profit ?? 0,
    dd: dd === null ? (base?.dd ?? null) : nombreSaisi(dd),
  };
}

export default function PropAccounts({ etats, onChange }: { etats: EtatCompte[]; onChange: (c: Compte[]) => void }) {
  const comptes = etats.map((e) => e.compte);

  const ajouter = () => {
    const c = demander(null);
    if (c) onChange([...comptes, c]);
  };
  const modifier = (id: string) => {
    const base = comptes.find((c) => c.id === id);
    if (!base) return;
    const c = demander(base);
    if (c) onChange(comptes.map((x) => (x.id === id ? c : x)));
  };
  const retirer = (id: string) => {
    const base = comptes.find((c) => c.id === id);
    if (!base) return;
    if (!window.confirm(`Retirer « ${base.nom} » de la liste ?`)) return;
    onChange(comptes.filter((x) => x.id !== id));
  };

  const bouton = {
    fontSize: 11,
    fontWeight: 700,
    padding: "4px 10px",
    border: `1px solid ${ORANGE}`,
    background: "transparent",
    color: ORANGE,
    cursor: "pointer",
  } as const;

  if (!etats.length)
    return (
      <div style={{ padding: "12px 10px", color: DIM, lineHeight: 1.6 }}>
        Aucun compte. Ajoute-en un pour suivre où tu en es de l&apos;objectif, et ce qui reste avant la limite.
        <div style={{ marginTop: 10 }}>
          <button type="button" onClick={ajouter} style={bouton}>
            AJOUTER UN COMPTE
          </button>
        </div>
      </div>
    );

  return (
    <div>
      {etats.map((e) => {
        const c = e.compte;
        /* La barre est bornée à 100 % pour ne pas sortir de la carte, mais le
           pourcentage écrit, lui, dépasse : un compte à 140 % de son objectif
           doit se lire comme tel. */
        const pct = e.part === null ? null : Math.round(e.part * 100);
        const largeur = e.part === null ? 0 : Math.max(0, Math.min(1, e.part)) * 100;
        const couleur = e.passe ? GAIN : e.compte.profit < 0 ? LOSS : ORANGE;
        return (
          <article key={c.id} style={{ padding: "9px 10px", borderBottom: "1px solid #141414" }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              <span style={{ color: TXT, fontWeight: 700, fontSize: 13.5 }}>{c.nom}</span>
              {c.firme && <span style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 6px", background: "#1C1C1C", color: DIM }}>{c.firme.toUpperCase()}</span>}
              {e.passe && <span style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 6px", background: GAIN, color: "#000" }}>OBJECTIF ATTEINT</span>}
              <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                <button type="button" onClick={() => modifier(c.id)} style={{ ...bouton, padding: "2px 8px" }}>
                  MODIFIER
                </button>
                <button type="button" onClick={() => retirer(c.id)} style={{ ...bouton, padding: "2px 8px", borderColor: "#3A3A3A", color: DIM }}>
                  ×
                </button>
              </span>
            </div>

            <div style={{ marginTop: 5, display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 18, fontWeight: 700, color: couleur }}>
                {money(c.profit)} / {money(c.objectif)}
              </span>
              {pct !== null && <span style={{ fontSize: 14, fontWeight: 700, color: couleur }}>{pct} %</span>}
              {c.dd !== null && (
                <span style={{ fontSize: 11.5, color: DIM }}>
                  · <span style={{ color: c.dd <= 500 ? LOSS : TXT, fontWeight: 700 }}>{money(c.dd)}</span> de drawdown restant
                </span>
              )}
            </div>

            {e.part !== null && (
              <div style={{ marginTop: 5, height: 4, background: "#1C1C1C" }}>
                <div style={{ width: `${largeur}%`, height: "100%", background: couleur }} />
              </div>
            )}

            <div style={{ marginTop: 5, fontSize: 11, color: DIM, lineHeight: 1.5 }}>
              {c.debut ? `Depuis le ${jjmm(c.debut)}` : "Pas de date de début"}
              {e.jours !== null ? ` · ${e.jours} jour${e.jours > 1 ? "s" : ""} ouvré${e.jours > 1 ? "s" : ""}` : ""}
              {e.rythme !== null ? ` · ${money(e.rythme)} par jour` : e.jours !== null ? " · trop tôt pour un rythme" : ""}
              {e.passe
                ? " · à faire valider chez la firme"
                : e.joursRestants !== null
                  ? ` · il reste ${money(e.reste ?? 0)}, soit ≈ ${e.joursRestants} jour${e.joursRestants > 1 ? "s" : ""} à ce rythme`
                  : e.reste !== null
                    ? ` · il reste ${money(e.reste)}`
                    : ""}
            </div>
          </article>
        );
      })}
      <div style={{ padding: "9px 10px" }}>
        <button type="button" onClick={ajouter} style={bouton}>
          AJOUTER UN COMPTE
        </button>
      </div>
    </div>
  );
}
