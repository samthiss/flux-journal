"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { accentColor, glassCard } from "@/lib/theme";
import { DEFAULT_MARKETS, loadMarket, loadMarkets, saveMarket, saveMarkets } from "@/lib/markets";
import ChecklistClient from "@/components/ChecklistClient";
import VolumeChecklist from "@/components/VolumeChecklist";
import ColorCode from "@/components/ColorCode";

/**
 * La checklist : la routine avant-marché, le Trading Plan, le mindset et le
 * bilan.
 *
 * Elle avait disparu de deux façons, et aucune n'était une suppression. Le
 * 16.11.2026 les onglets ont été retirés d'ici, la page `/checklist` gardant
 * les news ; le 30.11 cette page est devenue une redirection vers le Trading
 * Plan. **Rien n'a jamais été supprimé** : `ChecklistClient` est toujours là
 * avec ses 1 500 lignes, et les `ChecklistItem` du trader sont intacts en base.
 * Remise le 04.12.2026 à sa demande, pour la stratégie « Backtest reverse »
 * dont la section existait déjà dans l'onglet Trading Plan.
 *
 * Ce qui n'est PAS remis, et c'est volontaire : l'onglet « Calendrier
 * économique ». Les news vivent maintenant dans le Trading Plan, à côté des
 * heures qu'elles bloquent, et les redonner ici en ferait deux endroits à lire
 * pour une même question. Il est dans l'historique s'il manque.
 *
 * Les « Lignes de volumes » sont remises le 04.12.2026 à sa demande : la
 * procédure qui dit quoi tracer selon le jour de la semaine, et le code
 * couleur qui va avec. Rien de ce qu'elle contient ne vient de la base —
 * c'est une procédure écrite, pas une liste modifiable.
 *
 * Ce qui est remis est exactement ce qui y était : les quatre listes, leurs
 * groupes, leurs catégories et leurs setups viennent de la base, pas d'ici.
 * Une section se crée et se supprime comme une ligne.
 */

/**
 * Une ligne de checklist, telle que `ChecklistClient` l'attend, PLUS le `tab`
 * qui sert à savoir dans quel onglet elle va.
 *
 * Les champs comptent tous, et en avoir oublié quatre en remontant la page
 * (04.12.2026) a fait disparaître sans bruit les idées de trade, les
 * catégories et les listes de choix : la ligne s'affichait, ses options non.
 * Passer la ligne entière plutôt qu'une sélection évite de refaire le même
 * oubli le jour où un champ s'ajoute.
 */
type ChecklistItem = {
  id: string;
  group: string;
  label: string;
  tab?: string | null;
  category?: string | null;
  options?: string | null;
  allowsIdeas?: boolean;
  setup?: string | null;
};

/** Où l'onglet lu la dernière fois est gardé. */
const TAB_KEY = "checklist-tab";

const TABS = [
  { key: "volume", label: "Lignes de volumes" },
  { key: "premarket", label: "Pre-Market Analyse" },
  { key: "pretrade", label: "Trading Plan" },
  { key: "mindset", label: "Trading: Mindset & Discipline" },
  { key: "postmarket", label: "Post-Market Analyse" },
] as const;

const POSTMARKET_GROUP = "Bilan";
const PRETRADE = "pretrade";
const MINDSET = "mindset";

/**
 * Les cartes s'étiraient à la largeur de la fenêtre, ce qui laissait sur un
 * grand écran une ligne de checklist finissant au tiers et beaucoup de carte
 * vide à sa droite. Bornées à la largeur que la page des notes lit déjà.
 */
const CONTENT_WIDTH = 900;

type TabKey = (typeof TABS)[number]["key"];

const marketPillStyle = (active: boolean): CSSProperties => ({
  padding: "5px 10px",
  borderRadius: 6,
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
  background: active ? accentColor : "transparent",
  color: active ? "oklch(0.04 0 0)" : "oklch(0.7 0 0)",
  border: `1px solid ${active ? accentColor : "oklch(0.4 0 0)"}`,
});

const tabStyle = (active: boolean): CSSProperties => ({
  padding: "10px 18px",
  borderRadius: 8,
  fontSize: 14,
  fontWeight: 600,
  cursor: "pointer",
  background: active ? accentColor : "transparent",
  color: active ? "oklch(0.04 0 0)" : "oklch(0.7 0 0)",
  border: `1px solid ${active ? accentColor : "oklch(0.4 0 0)"}`,
});

export default function ChecklistTabs({ items }: { items: ChecklistItem[] }) {
  /*
    L'onglet est retenu entre deux visites. Recharger la page est la façon dont
    ce journal se lit — un trade est pris, la page revient — et revenir
    toujours sur le premier onglet mettait le lecteur à trois clics de là où il
    était. Gardé dans le navigateur plutôt que dans l'URL, puisque la checklist
    n'a qu'une adresse.
  */
  const [tab, setTab] = useState<TabKey>("pretrade");
  const choisirTab = (suivant: TabKey) => {
    setTab(suivant);
    try {
      window.localStorage.setItem(TAB_KEY, suivant);
    } catch {}
  };
  const [markets, setMarkets] = useState<string[]>(DEFAULT_MARKETS);
  const [market, setMarket] = useState(DEFAULT_MARKETS[0]);
  const [editMarkets, setEditMarkets] = useState(false);
  const [newMarketDraft, setNewMarketDraft] = useState("");

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- relu du navigateur après le montage, pour ne pas casser le rendu serveur
    setMarkets(loadMarkets());
    // Celui lu la dernière fois, pas le premier de la liste : la bande de news
    // montre les publications de ce marché, et les deux doivent s'accorder.
    setMarket(loadMarket());
    try {
      const t = window.localStorage.getItem(TAB_KEY);
      if (t && TABS.some((x) => x.key === t)) setTab(t as TabKey);
    } catch {}
  }, []);

  // Choisi ici, relu ailleurs — donc écrit dans le navigateur.
  const choisirMarche = (m: string) => {
    setMarket(m);
    saveMarket(m);
  };

  const ajouterMarche = () => {
    const v = newMarketDraft.trim().toUpperCase();
    if (!v || markets.includes(v)) return;
    const next = [...markets, v];
    setMarkets(next);
    saveMarkets(next);
    setNewMarketDraft("");
  };

  const retirerMarche = (m: string) => {
    // Jamais zéro : une liste sans marché ne se rattrape qu'en vidant le
    // stockage du navigateur.
    if (markets.length <= 1) return;
    const next = markets.filter((x) => x !== m);
    setMarkets(next);
    saveMarkets(next);
    if (market === m) choisirMarche(next[0]);
  };

  return (
    <div style={{ maxWidth: CONTENT_WIDTH, margin: "0 auto" }}>
      {/* Le marché, en haut comme avant : les listes de volumes et les idées de
          trade en dépendent, et il se lit aussi ailleurs dans le journal. */}
      <div style={{ ...glassCard, marginBottom: 24 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: editMarkets ? 12 : 0 }}>
          <div style={{ fontSize: 13, color: "oklch(0.62 0 0)", textTransform: "uppercase", letterSpacing: "0.06em" }}>Marché</div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {markets.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => choisirMarche(m)}
                style={{ ...marketPillStyle(m === market), display: "flex", alignItems: "center", gap: 6 }}
              >
                {m}
                {editMarkets && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      retirerMarche(m);
                    }}
                    style={{ fontSize: 12, lineHeight: 1 }}
                  >
                    ×
                  </span>
                )}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setEditMarkets((v) => !v)}
              style={{
                fontSize: 12,
                padding: "5px 10px",
                borderRadius: 6,
                border: `1px solid ${editMarkets ? accentColor : "oklch(0.4 0 0)"}`,
                background: editMarkets ? accentColor : "transparent",
                color: editMarkets ? "oklch(0.04 0 0)" : "oklch(0.75 0 0)",
                cursor: "pointer",
              }}
            >
              {editMarkets ? "Terminé" : "Modifier les marchés"}
            </button>
          </div>
        </div>
        {editMarkets && (
          <div style={{ display: "flex", gap: 8 }}>
            <input
              placeholder="Ajouter un marché… (ex. SI)"
              value={newMarketDraft}
              onChange={(e) => setNewMarketDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") ajouterMarche();
              }}
              style={{
                flex: "1 1 160px",
                fontSize: 14,
                color: "oklch(0.88 0 0)",
                background: "transparent",
                border: "1px dashed oklch(0.4 0 0)",
                borderRadius: 6,
                padding: "6px 8px",
              }}
            />
            <button
              type="button"
              onClick={ajouterMarche}
              style={{ fontSize: 12, padding: "6px 12px", borderRadius: 6, border: `1px solid ${accentColor}`, background: "transparent", color: accentColor, cursor: "pointer" }}
            >
              Ajouter
            </button>
          </div>
        )}
      </div>

      <div className="checklist-tabs" style={{ display: "flex", gap: 10, marginBottom: 24, flexWrap: "wrap" }}>
        {TABS.map((t) => (
          <button key={t.key} type="button" onClick={() => choisirTab(t.key)} style={tabStyle(tab === t.key)}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === "volume" && (
        <div>
          <VolumeChecklist market={market} />
          <ColorCode />
        </div>
      )}
      {tab === "premarket" && (
        <ChecklistClient items={items.filter((i) => i.group !== POSTMARKET_GROUP && !i.tab)} market={market} />
      )}
      {tab === "pretrade" && (
        <ChecklistClient
          items={items.filter((i) => i.tab === PRETRADE)}
          market={market}
          title="Trading Plan"
          subtitle="À cocher avant d'entrer, selon la stratégie"
          tab={PRETRADE}
          builder
        />
      )}
      {tab === "mindset" && (
        <ChecklistClient
          items={items.filter((i) => i.tab === MINDSET)}
          market={market}
          title="Trading: Mindset & Discipline"
          subtitle="Ce qui dépend de toi, pas du marché"
          tab={MINDSET}
          builder
          positions
        />
      )}
      {tab === "postmarket" && (
        <ChecklistClient
          items={items.filter((i) => i.group === POSTMARKET_GROUP)}
          market={market}
          title="Post-Market Analyse"
          subtitle="Les positions à écrire dans le journal"
          closes
          sansListe
        />
      )}

    </div>
  );
}
