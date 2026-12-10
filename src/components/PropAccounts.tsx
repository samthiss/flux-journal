"use client";

import { useState, type CSSProperties } from "react";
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
 * CHAQUE INFO S'ÉDITE SUR PLACE, et c'est son troisième essai. D'abord six
 * `window.prompt` à la file : impossible de voir ce qu'on vient de taper, de
 * revenir en arrière, ou de savoir combien il en reste. Puis un formulaire
 * pour le compte entier : mieux, mais corriger un seul chiffre demandait
 * d'ouvrir les six champs. Maintenant chaque valeur porte son propre bouton,
 * parce que ce qu'il fait vraiment, c'est recopier UN chiffre qui a changé.
 *
 * Ajouter un compte ne demande donc aucun formulaire : la ligne naît avec des
 * valeurs par défaut, et il corrige celles qui ne vont pas.
 *
 * LE PROFIT EST FACULTATIF, parce que le journal connaît les trades : donner
 * la date de début suffit. Le champ reste pour corriger, et la correction prime
 * — le chiffre de la firme est le seul qui décide si le compte est passé.
 *
 * LE MODE CHALLENGE EST ICI, en tête, et pas dans le panneau du BOT ni dans
 * les notifications : c'est un réglage qui n'existe que pour passer un compte,
 * donc il se lit à côté des comptes à passer. Les tailles et la mesure qui les
 * a choisies sont dans `src/lib/planSize.ts`.
 */

const ORANGE = accentColor;
const GAIN = winColor;
const LOSS = lossColor;
const DIM = "#8A8A8A";
const TXT = "#FFF";

const money = (n: number) => `${n < 0 ? "−" : ""}${Math.abs(Math.round(n)).toLocaleString("fr-FR")} $`;

/** La date en JJ.MM, comme partout ailleurs dans le journal. */
const jjmm = (iso: string) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : "—");

const bouton = (couleur = ORANGE): CSSProperties => ({
  fontSize: 11,
  fontWeight: 700,
  padding: "2px 8px",
  border: `1px solid ${couleur}`,
  background: "transparent",
  color: couleur,
  cursor: "pointer",
});

/**
 * Une valeur qui s'édite là où elle est affichée.
 *
 * `texte` est ce qu'on lit, `brut` ce qu'on retrouve dans le champ quand on
 * l'ouvre — les deux diffèrent dès qu'un nombre est mis en forme. `vide` est
 * ce que la valeur veut dire quand le champ est laissé vide, et c'est ce qui
 * rend un champ facultatif : rendre `null` demande au journal de le calculer.
 */
function Cellule<T>({
  texte,
  brut,
  type = "text",
  taille = 13,
  couleur = TXT,
  gras = false,
  lire,
  onSave,
}: {
  texte: string;
  brut: string;
  type?: "text" | "date" | "number";
  taille?: number;
  couleur?: string;
  gras?: boolean;
  lire: (v: string) => T;
  onSave: (v: T) => void;
}) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(brut);

  if (!edit)
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
        <span style={{ fontSize: taille, fontWeight: gras ? 700 : 400, color: couleur }}>{texte}</span>
        <button
          type="button"
          aria-label="Modifier"
          title="Modifier"
          onClick={() => {
            setV(brut);
            setEdit(true);
          }}
          style={{ ...bouton("#3A3A3A"), color: DIM, padding: "0 5px", fontSize: 10, lineHeight: 1.6 }}
        >
          ✎
        </button>
      </span>
    );

  const valider = () => {
    onSave(lire(v));
    setEdit(false);
  };

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
      <input
        autoFocus
        type={type === "number" ? "text" : type}
        inputMode={type === "number" ? "decimal" : undefined}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") valider();
          if (e.key === "Escape") setEdit(false);
        }}
        style={{
          width: type === "date" ? 128 : type === "number" ? 84 : 120,
          fontSize: 13,
          color: TXT,
          background: "#0A0A0A",
          border: `1px solid ${ORANGE}`,
          padding: "2px 5px",
        }}
      />
      <button type="button" onClick={valider} style={{ ...bouton(GAIN), padding: "1px 6px" }}>
        ✓
      </button>
      <button type="button" onClick={() => setEdit(false)} style={{ ...bouton("#3A3A3A"), color: DIM, padding: "1px 6px" }}>
        ✕
      </button>
    </span>
  );
}

/**
 * Un compte neuf, avec de quoi être lisible tout de suite.
 *
 * Hors du composant parce que l'horloge et l'identifiant ne sont pas des
 * valeurs de rendu : les lire pendant un rendu rendrait le composant impur.
 * Il naît avec un objectif de 3 000 $ — le cas courant d'un 50k — et sans
 * profit, c'est-à-dire que le journal le calcule.
 */
function nouveauCompte(rang: number): Compte {
  return {
    id: `${Date.now()}`,
    nom: `Compte ${rang}`,
    firme: "",
    debut: new Date().toISOString().slice(0, 10),
    objectif: 3000,
    profit: null,
    dd: null,
  };
}

/**
 * L'interrupteur du mode challenge.
 *
 * Il dit la taille des DEUX modes, et pas seulement celle du mode courant :
 * ce qu'on veut savoir avant de cliquer, c'est ce qui va changer. La taille du
 * mode actif est en blanc, l'autre en gris.
 *
 * Écrit en orange quand il est allumé, comme tout ce qui demande un geste dans
 * ce journal : le mode porte le risque par trade à 1000 $, donc un perdant
 * termine la journée, et ça ne doit pas s'oublier allumé sur un compte financé.
 */
function ModeChallenge({
  actif,
  tailles,
  pending,
  onChange,
}: {
  actif: boolean;
  tailles: { plan: string; challenge: string };
  pending: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div style={{ borderBottom: "1px solid #141414" }}>
      <button
        type="button"
        aria-pressed={actif}
        disabled={pending}
        className="term-row"
        onClick={() => onChange(!actif)}
        style={{ cursor: "pointer", display: "flex", gap: 10, alignItems: "flex-start", width: "100%", textAlign: "left", padding: "8px 10px", border: 0, background: "transparent", fontFamily: "inherit", fontSize: "inherit", color: "inherit" }}
      >
        <span
          style={{
            width: 16,
            height: 16,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 12,
            fontWeight: 700,
            ...(actif ? { background: ORANGE, color: "#000" } : { border: "1px solid #666" }),
          }}
        >
          {actif ? "✓" : ""}
        </span>
        <span style={{ flex: 1 }}>
          <span style={{ color: actif ? ORANGE : TXT, fontWeight: 700 }}>MODE CHALLENGE</span>
          <span style={{ display: "block", color: DIM, fontSize: 11, marginTop: 3, lineHeight: 1.5 }}>
            La taille montée pour passer un compte : 8 journées au lieu de 10 pour atteindre +3000 $, et un départ sur 134 qui casse
            au lieu d&apos;aucun. Le risque par trade passe à 1000 $ — un seul perdant termine la journée.
          </span>
          <span style={{ display: "block", fontSize: 11, marginTop: 4, lineHeight: 1.5 }}>
            <span style={{ color: actif ? TXT : DIM, fontWeight: actif ? 700 : 400 }}>challenge · {tailles.challenge}</span>
            <span style={{ color: DIM }}> │ </span>
            <span style={{ color: actif ? DIM : TXT, fontWeight: actif ? 400 : 700 }}>plan · {tailles.plan}</span>
          </span>
        </span>
      </button>
      {actif && (
        <div style={{ color: ORANGE, fontSize: 11, padding: "0 10px 8px 36px", lineHeight: 1.5 }}>
          À éteindre dès qu&apos;un compte est passé : cette taille sert à passer un compte, pas à en tenir un.
        </div>
      )}
    </div>
  );
}

export default function PropAccounts({
  etats,
  onChange,
  challenge,
  tailles,
  pending = false,
  onChallenge,
}: {
  etats: EtatCompte[];
  onChange: (c: Compte[]) => void;
  challenge: boolean;
  tailles: { plan: string; challenge: string };
  pending?: boolean;
  onChallenge: (v: boolean) => void;
}) {
  const comptes = etats.map((e) => e.compte);
  const interrupteur = <ModeChallenge actif={challenge} tailles={tailles} pending={pending} onChange={onChallenge} />;

  /** Une seule voie d'écriture : un champ d'un compte, remplacé. */
  const patch = (id: string, p: Partial<Compte>) => onChange(comptes.map((c) => (c.id === id ? { ...c, ...p } : c)));

  const ajouter = () => onChange([...comptes, nouveauCompte(comptes.length + 1)]);

  const retirer = (id: string) => {
    const base = comptes.find((c) => c.id === id);
    if (!base) return;
    if (!window.confirm(`Retirer « ${base.nom} » de la liste ?`)) return;
    onChange(comptes.filter((x) => x.id !== id));
  };

  const boutonAjouter = (
    <div style={{ padding: "9px 10px" }}>
      <button type="button" onClick={ajouter} style={{ ...bouton(), padding: "4px 10px" }}>
        AJOUTER UN COMPTE
      </button>
    </div>
  );

  if (!etats.length)
    return (
      <div>
        {interrupteur}
        <div style={{ padding: "12px 10px 0", color: DIM, lineHeight: 1.6 }}>
          Aucun compte. Ajoute-en un pour suivre où tu en es de l&apos;objectif, et ce qui reste avant la limite.
        </div>
        {boutonAjouter}
      </div>
    );

  return (
    <div>
      {interrupteur}
      {etats.map((e) => {
        const c = e.compte;
        /* La barre est bornée à 100 % pour ne pas sortir de la carte, mais le
           pourcentage écrit, lui, dépasse : un compte à 140 % de son objectif
           doit se lire comme tel. */
        const pct = e.part === null ? null : Math.round(e.part * 100);
        const largeur = e.part === null ? 0 : Math.max(0, Math.min(1, e.part)) * 100;
        const couleur = e.passe ? GAIN : e.profit < 0 ? LOSS : ORANGE;
        return (
          <article key={c.id} style={{ padding: "9px 10px", borderBottom: "1px solid #141414" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Cellule texte={c.nom} brut={c.nom} taille={13.5} gras lire={(v) => v.trim() || c.nom} onSave={(nom) => patch(c.id, { nom })} />
              <Cellule
                texte={c.firme ? c.firme.toUpperCase() : "sans firme"}
                brut={c.firme}
                taille={10.5}
                couleur={c.firme ? DIM : "#5A5A5A"}
                gras
                lire={(v) => v.trim()}
                onSave={(firme) => patch(c.id, { firme })}
              />
              {e.passe && <span style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 6px", background: GAIN, color: "#000" }}>OBJECTIF ATTEINT</span>}
              <button type="button" onClick={() => retirer(c.id)} style={{ ...bouton("#3A3A3A"), color: DIM, marginLeft: "auto" }}>
                ×
              </button>
            </div>

            <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Cellule
                texte={money(e.profit)}
                brut={c.profit === null ? "" : String(c.profit)}
                type="number"
                taille={18}
                couleur={couleur}
                gras
                // Vide veut dire « calcule-le » et non « zéro » : c'est ce qui
                // rend la saisie du profit facultative.
                lire={(v) => (v.trim() === "" ? null : nombreSaisi(v))}
                onSave={(profit) => patch(c.id, { profit })}
              />
              <span style={{ fontSize: 18, fontWeight: 700, color: DIM }}>/</span>
              <Cellule
                texte={money(c.objectif)}
                brut={String(c.objectif)}
                type="number"
                taille={18}
                couleur={couleur}
                gras
                lire={(v) => nombreSaisi(v) ?? c.objectif}
                onSave={(objectif) => patch(c.id, { objectif })}
              />
              {pct !== null && <span style={{ fontSize: 14, fontWeight: 700, color: couleur }}>{pct} %</span>}
            </div>

            {e.part !== null && (
              <div style={{ marginTop: 6, height: 4, background: "#1C1C1C" }}>
                <div style={{ width: `${largeur}%`, height: "100%", background: couleur }} />
              </div>
            )}

            <div style={{ marginTop: 7, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 11, color: DIM }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                DD restant
                <Cellule
                  texte={c.dd === null ? "—" : money(c.dd)}
                  brut={c.dd === null ? "" : String(c.dd)}
                  type="number"
                  taille={12}
                  couleur={c.dd !== null && c.dd <= 500 ? LOSS : TXT}
                  gras
                  lire={(v) => (v.trim() === "" ? null : nombreSaisi(v))}
                  onSave={(dd) => patch(c.id, { dd })}
                />
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                Depuis le
                <Cellule
                  texte={jjmm(c.debut)}
                  brut={c.debut}
                  type="date"
                  taille={12}
                  couleur={TXT}
                  gras
                  lire={(v) => (/^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : c.debut)}
                  onSave={(debut) => patch(c.id, { debut })}
                />
              </span>
            </div>

            <div style={{ marginTop: 5, fontSize: 11, color: DIM, lineHeight: 1.5 }}>
              {e.jours !== null ? `${e.jours} jour${e.jours > 1 ? "s" : ""} ouvré${e.jours > 1 ? "s" : ""}` : "Pas de date de début"}
              {e.rythme !== null ? ` · ${money(e.rythme)} par jour` : e.jours !== null ? " · trop tôt pour un rythme" : ""}
              {e.passe
                ? " · à faire valider chez la firme"
                : e.joursRestants !== null
                  ? ` · il reste ${money(e.reste ?? 0)}, soit ≈ ${e.joursRestants} jour${e.joursRestants > 1 ? "s" : ""} à ce rythme`
                  : e.reste !== null
                    ? ` · il reste ${money(e.reste)}`
                    : ""}
              {e.auto ? " · profit additionné depuis le journal" : " · profit saisi à la main"}
            </div>
          </article>
        );
      })}
      {boutonAjouter}
    </div>
  );
}
