"use client";

import { APPROX } from "@/lib/quoteApprox";
import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { accentColor, lossColor, winColor } from "@/lib/theme";
import { fmtPrice } from "@/lib/databento/format";
import { chicago, chicagoInstant } from "@/lib/databento/clock";
import { exitAt } from "@/lib/exitTime";
import {
  BLACKOUT_MS,
  afterMs,
  isBigRelease,
  DAY_LIMIT,
  MAX_CONTRACTS,
  MAX_POSITIONS,
  OUTCOME_TEXT,
  berClock,
  blocksFor,
  ctClock,
  orderWindows,
  parseDay,
  pnlOf,
  windowEndReason,
  type Blocking,
  type Outcome,
  type PairPlan,
  MARGE_TICKS,
  RESTE_MIN,
  ECART_OUVERTURE_TICKS,
  REARME_TICKS,
  consommee,
  ecarteeParLOuverture,
  ligneFinie,
} from "@/lib/tradingPlan";
import { TEINTES, NOMS, couleurDuNiveau, couleurSuivante, type Choisies, type Couleur } from "@/lib/lineColors";
import { ETIQUETTES_BOT, MODES_BOT, botActif, poseSeul, type ModeBot } from "@/lib/botMode";
import { MAX_CONTRATS, RISQUE_CHALLENGE, lotsDuPlan } from "@/lib/planSize";
import { SOURCE_COTATION } from "@/lib/quoteSource";
import { CLE_COMPTES, ecrireComptes, etatCompte, lireComptes, resumeComptes, type Compte } from "@/lib/propAccounts";
import PropAccounts from "@/components/PropAccounts";
import { setLevelColor, confirmPlanOrder, refusePlanOrder, addPlanOrder, closePlanOrder, fillPlanOrder, markPlanOrderPlaced, markPlanOrderPulled, removePlanOrder, resendPlanOrder, setPushPrefs, unfillPlanOrder } from "@/lib/actions/planOrders";
import { addPushDevice, pushPublicKey, removePushDevice, sendTestPush } from "@/lib/actions/reminders";

const ORANGE = accentColor;
const GAIN = winColor;
const LOSS = lossColor;
const BUY = "#4FC3F7";
const SELL = "#E879F9";
const DIM = "#8A8A8A";
/** Le gris des titres de rubrique du gabarit : plus sourd que DIM, pour que le titre passe derrière la ligne qu'il annonce. */
const FAINT = "#5E5E5E";
const TXT = "#FFF";

export type DayNews = { at: string | null; currency: string; title: string; impact: "high" | "medium" | "low"; kind: "release" | "holiday" };
export type PlanOrderRow = {
  id: string;
  day: string;
  symbol: string;
  side: string;
  level: number;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number | null;
  status: string;
  /** Les contrats de cet ordre : 2 d'habitude, plus quand la place était libre. */
  lots: number;
  filledAt: string | null;
  outcome: string | null;
  pnl: number | null;
  tradeId: string | null;
  cancelReason: string | null;
  /** Ce que le bot Telegram a reçu : l'ordre, son annulation, ou l'échec. */
  botSentAt: string | null;
  botCancelAt: string | null;
  botError: string | null;
  /** La couleur du trait à tracer sur la chart pour que le bot pose dessus. */
  lineColor: string | null;
};
type Prefs = { exit: boolean; news: boolean; pull: boolean; bot: boolean; approche: boolean; botMode: ModeBot; challenge: boolean };

// ---- A small store over localStorage: the checklist and the drawdown, kept in the browser ----
const LS_EVENT = "trading-plan-store";
const lsSubscribe = (cb: () => void) => {
  window.addEventListener(LS_EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(LS_EVENT, cb);
    window.removeEventListener("storage", cb);
  };
};
function useLocal(key: string): [string | null, (v: string) => void] {
  const v = useSyncExternalStore(
    lsSubscribe,
    () => window.localStorage.getItem(key),
    () => null
  );
  const set = (next: string) => {
    window.localStorage.setItem(key, next);
    window.dispatchEvent(new Event(LS_EVENT));
  };
  return [v, set];
}

// ---- Web push on this device ----
type Support = "server" | "none" | "ios-browser" | "ok";
const noop = () => () => {};
function support(): Support {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
    return ios && !window.matchMedia("(display-mode: standalone)").matches ? "ios-browser" : "none";
  }
  return "ok";
}
function toKey(base64: string) {
  const s = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

/** What a test send came to, in words: delivered to the push services, or refused and why. */
const testText = (r: { devices: number; sent: number; failed: string[] }) =>
  r.devices === 0
    ? "aucun appareil enregistré côté serveur."
    : `test envoyé à ${r.sent}/${r.devices} appareil${r.devices > 1 ? "s" : ""}${r.failed.length ? ` · refusé : ${r.failed.join(" | ")}` : ""}.`;

const hh = (h: number) => `${String(((h % 24) + 24) % 24).padStart(2, "0")}h`;
const money = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.round(Math.abs(v)).toLocaleString("fr-FR")} $`;
const sideText = (side: string) => (side === "Long" ? "ACHAT" : "VENTE");

/** Today at a Berlin wall-clock time ("05:00"), as an instant; later than now means yesterday's. */
function berlinToday(hhmm: string, now: number) {
  const [h, m] = hhmm.split(":").map(Number);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(now);
  const [y, mo, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, m);
  const shown = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(guess);
  const [sh, sm] = shown.split(":").map(Number);
  let t = guess - ((sh * 60 + sm - (h * 60 + m) + 1440) % 1440) * 60000;
  if (t > now + 60000) t -= 86400000;
  return t;
}

/**
 * Un panneau repliable.
 *
 * L'en-tête est le bouton : un clic cache le contenu, un autre le rend. Ce qui
 * est replié le reste d'une visite à l'autre, par titre — la page en compte
 * une dizaine, et redéplier chaque matin ce qu'on ne lit jamais est un travail
 * qu'on fait une fois pour toutes.
 *
 * `right` reste visible replié : c'est souvent le chiffre qui dit s'il vaut la
 * peine d'ouvrir — le nombre d'événements du fil, le drawdown, les ordres du
 * jour.
 */
function Panel({ title, right, children, style, id }: { title: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; style?: React.CSSProperties; id?: string }) {
  const cle = `trading-plan-plie-${id ?? (typeof title === "string" ? title : "")}`;
  const [plieRaw, setPlie] = useLocal(cle);
  const plie = plieRaw === "1";
  return (
    <section style={{ border: "1px solid #2E2E2E", background: "#000", minWidth: 0, ...style }}>
      {/*
        Le bouton ne couvre que le titre, pas la barre entière : `right` porte
        parfois des commandes — le filtre étoiles des news — et un bouton dans
        un bouton n'est pas du HTML valide, en plus d'envoyer le clic au
        mauvais.
      */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, background: "#1A1A1A", color: ORANGE, fontWeight: 700, fontSize: 11, letterSpacing: "0.04em" }}>
        <button
          type="button"
          onClick={() => setPlie(plie ? "0" : "1")}
          aria-expanded={!plie}
          style={{ flex: 1, minWidth: 0, textAlign: "left", border: 0, cursor: "pointer", padding: "4px 10px", background: "transparent", color: "inherit", fontFamily: "inherit", fontWeight: "inherit", fontSize: "inherit", letterSpacing: "inherit" }}
        >
          <span style={{ color: DIM, marginRight: 6 }}>{plie ? "▸" : "▾"}</span>
          {title}
        </button>
        {right && <span style={{ color: DIM, fontWeight: 500, padding: "4px 10px 4px 0" }}>{right}</span>}
      </div>
      {!plie && children}
    </section>
  );
}

const btn = (color: string, filled = false): React.CSSProperties => ({
  cursor: "pointer",
  fontFamily: "inherit",
  fontSize: 11,
  fontWeight: 700,
  padding: "3px 10px",
  border: `1px solid ${color}`,
  background: filled ? color : "transparent",
  color: filled ? "#000" : color,
});
const input: React.CSSProperties = { fontFamily: "inherit", fontSize: 12, background: "#000", color: TXT, border: "1px solid #444", padding: "2px 5px", colorScheme: "dark" };

/** Les préférences qui sont une case à cocher. Le mode du bot a son propre panneau. */
type PrefBool = "exit" | "news" | "pull" | "bot" | "approche";

const PREF_ROWS: [PrefBool, string, string][] = [
  ["exit", "Sortie max", "15 min avant puis à la sortie : 4 h après le remplissage, au plus tard 16:00 CT · 23:00 Berlin."],
  ["news", "News 3★", "15 min avant chaque news 3★ des devises de tes paires, pendant tes heures d'ordres."],
  ["pull", "Retrait d'ordre", "1 min avant chaque blackout, news 3★ ou fin des ordres : retire les ordres posés concernés."],
  ["bot", "Bot d'exécution", "Quand le bot confirme qu'il a passé ou retiré un ordre, avec son prix d'entrée."],
  ["approche", "Approche d'une zone", "Quand le prix arrive à moins d'un stop d'une de tes zones, pendant tes heures d'ordres. Prix gratuit, différé d'environ 10 min."],
];

export default function TradingPlan({
  day,
  serverNow,
  pnlJours,
  pairs: pairsBrutes,
  news,
  newsOk,
  orders,
  quotes: quotesServeur,
  fil,
  couleurs,
  ouvertures,
  amplitudes,
  touchees,
  prefs,
  pushInfo,
}: {
  /** The Chicago session date, YYYY-MM-DD. */
  day: string;
  serverNow: number;
  /**
   * Le P&L réalisé du journal, par jour (`YYYY-MM-DD` → dollars).
   *
   * Sert au profit des comptes prop firm : leur date de début suffit, le profit
   * est la somme des trades depuis. Un jour sans trade n'y est pas.
   */
  pnlJours: Record<string, number>;
  pairs: PairPlan[];
  news: DayNews[];
  newsOk: boolean;
  orders: PlanOrderRow[];
  /**
   * Où est le marché par paire au moment du rendu : prix différé, son âge en
   * minutes, la zone la plus proche.
   *
   * Point de départ seulement : la page les rafraîchit ensuite toute seule.
   * Un chiffre de distance qui ne bouge plus devient faux sans le dire.
   */
  quotes: Record<string, { price: number; age: number; niveau: number; ticks: number; perimee: boolean }>;
  /** Le fil de la séance, le plus récent d'abord. */
  fil: { at: string; symbol: string; kind: string; message: string; warn: string | null }[];
  /**
   * Les couleurs de trait choisies à la main, par paire puis par niveau.
   *
   * Vide pour un niveau laissé au tour de rôle. Le trait vit sur la chart de
   * VolFix bien avant l'ordre : le trader doit pouvoir dire de quelle couleur
   * est le sien plutôt que de redessiner ses niveaux.
   */
  couleurs: Record<string, Choisies>;
  /**
   * Le prix d'ouverture de 17h par paire, quand il a pu être relevé.
   *
   * Une zone à moins de 15 ticks de l'ouverture est écartée pour la journée :
   * la séance a commencé dessus, il n'y a pas eu d'approche. Absent pour une
   * paire dont l'ouverture n'a pas été lue — rien n'est alors écarté.
   */
  ouvertures: Record<string, number>;
  /**
   * L'amplitude d'une séance typique par paire, en ticks : la médiane des
   * trois derniers mois.
   *
   * Sert à séparer « loin » de « hors de portée ». Absente pour une paire
   * dont le relevé n'a pas abouti — ses zones lointaines restent alors
   * simplement lointaines.
   */
  amplitudes: Record<string, number>;
  /**
   * Les zones que le prix a déjà travaillées aujourd'hui, par paire puis par
   * niveau — la nuit, à une heure écartée, ou pendant la fenêtre quand le prix
   * de l'ordre a été traversé.
   *
   * `arme` est le côté armé : 1 achat, −1 vente, **0 pas armé, donc la zone
   * n'est pas jouable**. C'est lui qui décide. `ecart` n'est que la
   * progression vers le réarmement, pour la jauge. Absente d'ici, une zone n'a
   * pas été touchée — ou rien n'a pu être relevé, et alors rien n'est écarté.
   */
  touchees: Record<string, Record<string, { ecart: number; at: string; arme: number; coteTouche: number }>>;
  prefs: Prefs;
  /** What the server holds: the devices signed up, and the last reminders sent. */
  pushInfo: { devices: number; recent: { key: string; at: string }[] };
}) {
  /**
   * Les paires dans l'ordre de la liste de VolFix, et non par symbole.
   *
   * C'est cet ordre-là que le trader a sous les yeux quand il bascule d'un
   * marché à l'autre ; lire le plan dans un ordre et cliquer dans un autre
   * est une source d'erreur gratuite. Une paire absente de la liste passe à
   * la fin plutôt que de disparaître.
   */
  const ORDRE_VOLFIX = ["ZS", "ZW", "ZC", "ZM", "ZL", "6E", "6B", "6N", "6J", "6C", "6A", "6S", "ZN", "TN", "MES", "MNQ", "MYM", "M2K", "MGC", "MCL", "NG", "FDXM", "FESX", "FGBL"];
  const pairs = useMemo(() => {
    const rang = (s: string) => {
      const i = ORDRE_VOLFIX.indexOf(s);
      return i < 0 ? ORDRE_VOLFIX.length : i;
    };
    return [...pairsBrutes].sort((a, b) => rang(a.symbol) - rang(b.symbol) || a.symbol.localeCompare(b.symbol));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairsBrutes]);

  // ---- The clock, ticking ----
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 20000);
    return () => clearInterval(id);
  }, []);
  const [pending, start] = useTransition();
  const [open, setOpen] = useState<string | null>(null);
  const [whyOpen, setWhyOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [closing, setClosing] = useState<string | null>(null);
  /**
   * L'ordre dont on est en train de saisir l'heure de remplissage.
   *
   * Le champ d'heure était affiché en permanence sur chaque ordre posé, alors
   * qu'il ne sert qu'au moment du remplissage — et il occupait la place d'un
   * geste qu'on ne fait qu'une fois. Maintenant on clique REMPLI, et l'heure
   * est demandée ensuite.
   */
  const [filling, setFilling] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { time?: string; trail?: string; other?: string; lots?: string }>>({});
  const draft = (id: string) => drafts[id] ?? {};
  const setDraft = (id: string, patch: { time?: string; trail?: string; other?: string; lots?: string }) => setDrafts((d) => ({ ...d, [id]: { ...d[id], ...patch } }));

  const { y, m, d } = parseDay(day);
  const blocking: Blocking[] = useMemo(
    () => news.filter((n) => n.kind === "release" && n.impact === "high" && n.at).map((n) => ({ at: new Date(n.at!).getTime(), currency: n.currency, title: n.title })),
    [news]
  );
  const windows = useMemo(() => Object.fromEntries(pairs.map((p) => [p.symbol, orderWindows(p, day, blocking)])), [pairs, day, blocking]);
  const pairOf = (s: string) => pairs.find((p) => p.symbol === s);
  const px = (v: number, s: string) => fmtPrice(v, s, pairOf(s)?.tick);

  const first = pairs.length ? Math.min(...pairs.map((p) => p.hours[0])) : 2;
  const last = pairs.length ? Math.max(...pairs.map((p) => p.hours[1])) : 14;
  const hours = Array.from({ length: last - first }, (_, i) => first + i);
  const hourAt = (h: number) => chicagoInstant(y, m, d, h);
  const nowCt = chicago(now);
  const isToday = nowCt.y === y && nowCt.m === m && nowCt.d === d;
  const dateLabel = new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("fr-FR", { timeZone: "UTC", weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }).replace(".", "").toUpperCase();

  /**
   * Les cotations, relues sans recharger la page.
   *
   * Toutes les 60 secondes : la source n'est relevée côté serveur que toutes
   * les quelques minutes, donc interroger plus souvent ne donnerait rien de
   * neuf.
   */
  type Cote = { price: number; age: number; niveau: number; ticks: number; perimee: boolean };
  const [quotes, setQuotes] = useState<Record<string, Cote>>(quotesServeur);
  useEffect(() => {
    let vivant = true;
    const lire = async () => {
      try {
        const r = await fetch("/api/quotes", { cache: "no-store" });
        if (!r.ok) return;
        const j = (await r.json()) as { quotes: Record<string, Cote> };
        if (!vivant) return;
        setQuotes(j.quotes);
      } catch {
        // Sans conséquence : le tour suivant réessaiera, et l'âge affiché à
        // côté du prix dit déjà si la donnée a vieilli.
      }
    };
    const id = setInterval(lire, 60000);
    lire();
    return () => {
      vivant = false;
      clearInterval(id);
    };
  }, []);

  /*
    L'état du serveur, relu sur le même rythme que les prix.

    Sans ça la page avait l'air vivante en étant périmée : les prix se
    rafraîchissaient toutes les 60 s et les distances se recalculaient, mais
    les ORDRES, les zones consommées et les ouvertures restaient ceux du rendu
    initial. Une page ouverte depuis le matin montrait donc une paire comme
    jouable alors que son trade était enregistré depuis des heures — c'est ce
    qui est arrivé sur ZW le 02.12.2026.

    `router.refresh()` rejoue le composant serveur sans recharger la page :
    les saisies en cours et le défilement sont conservés. Rien n'est demandé
    pendant qu'une action est en vol, elle rafraîchira elle-même en finissant.
  */
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) router.refresh();
    }, 60000);
    return () => clearInterval(id);
  }, [router]);

  // ---- Orders ----
  const closedToday = orders.filter((o) => o.status === "closed" && o.day === day);
  const dayPnl = closedToday.reduce((a, o) => a + (o.pnl ?? 0), 0);
  const dayOver = dayPnl <= DAY_LIMIT;
  const live = orders.filter((o) => o.status === "filled");
  const posed = orders.filter((o) => o.status === "pending");
  /** Les ordres préparés par le journal, qui attendent un CONFIRMER et n'engagent rien. */
  const proposes = orders.filter((o) => o.status === "proposed" && o.day === day);
  const contracts = live.reduce((a, o) => a + (pairOf(o.symbol)?.lots ?? 2), 0);
  const worstStop = Math.max(0, ...pairs.map((p) => p.sl * p.tickValue * p.lots));

  /** Where a posed order stands: when to pull it, or that it should not be there. */
  const pullOf = (o: PlanOrderRow) => {
    const p = pairOf(o.symbol);
    if (!p) return null;
    const w = windows[o.symbol]?.find(([a, b]) => now >= a && now < b);
    if (w) return { at: w[1] - 60000, why: windowEndReason(p, w[1], day, blocking), next: false };
    const next = windows[o.symbol]?.find(([a]) => a > now);
    return next ? { at: next[0], why: "", next: true } : null;
  };

  // ---- Pairs' status ----
  const statusOf = (s: string) => {
    const w = windows[s] ?? [];
    const cur = w.find(([a, b]) => now >= a && now < b);
    if (cur) return { text: `OUVERT → ${ctClock(cur[1])}`, kind: cur[1] - now <= 15 * 60000 ? "soon" : "open" };
    const next = w.find(([a]) => a > now);
    if (next) return { text: `PAUSE → ${ctClock(next[0])}`, kind: "pause" };
    return { text: "TERMINÉ", kind: "done" };
  };
  const openNow = pairs.filter((p) => statusOf(p.symbol).kind === "open" || statusOf(p.symbol).kind === "soon").length;

  // ---- News ----
  // Which stars the news list shows: the three-star only, or the two-star as well. Kept in the browser.
  // Each a switch of its own: a second click turns it off.
  const [starsRaw, setStars] = useLocal("trading-plan-news-stars");
  const stars = { three: (starsRaw ?? "23").includes("3"), two: (starsRaw ?? "23").includes("2") };
  const toggleStars = (k: "two" | "three") => {
    const next = { ...stars, [k]: !stars[k] };
    setStars(`${next.two ? "2" : ""}${next.three ? "3" : ""}`);
  };
  const relevant = news
    .filter((n) => n.kind === "release" && ((stars.three && n.impact === "high") || (stars.two && n.impact === "medium")))
    .filter((n) => pairs.some((p) => blocksFor(p.symbol, [{ at: 0, currency: n.currency, title: "" }]).length))
    // The two-star ones once they are out tell nothing more: only the three-star stay all day.
    .filter((n) => n.impact === "high" || !n.at || new Date(n.at).getTime() >= now);
  const pairsHit = (currency: string) => pairs.filter((p) => blocksFor(p.symbol, [{ at: 0, currency, title: "" }]).length).map((p) => p.symbol);
  const whoText = (currency: string) => {
    const hit = pairsHit(currency);
    return hit.length === pairs.length ? "TOUTES TES PAIRES" : hit.join(" · ");
  };
  const nextBlock = blocking.filter((b) => b.at > now).sort((a, b) => a.at - b.at)[0];
  const inHours = (t: number) => t >= hourAt(first) - BLACKOUT_MS && t <= hourAt(last) + BLACKOUT_MS;

  // ---- Summary, worked out from the rules and the day's releases ----
  /**
   * L'état de chaque paire, en une ligne : où est le marché, et ce que le plan
   * en fait aujourd'hui.
   *
   * Remplace l'ancien résumé, qui redisait les news — déjà listées dans leur
   * propre panneau — et rappelait au trader de vérifier à la main des choses
   * que l'appli sait lire depuis qu'elle dépouille les bougies d'une minute :
   * l'ouverture de 17h et les zones déjà touchées.
   *
   * L'ordre est celui de l'urgence : ce qui est à portée d'abord, le reste
   * ensuite. Une ligne qui ne dit rien d'actionnable doit se lire vite et se
   * sauter des yeux.
   */
  type Statut = {
    p: PairPlan;
    /** L'urgence : 0 ce qui bouge, 5 ce dont il n'y a rien à tirer. */
    rang: number;
    /** La zone la plus proche, écrite, et la distance en ticks. */
    zone: string;
    /** Le même niveau en nombre : l'écrit ne se compare pas à un prix. */
    niveau: number;
    ticks: number;
    /** « 7/30 ticks » quand la zone attend son réarmement, et l'écart seul pour la jauge. */
    attente: string | null;
    ecart: number | null;
    /** Quand le prix a travaillé la zone : c'est ce qui permet d'y reconnaître son propre trade. */
    touchee: number | null;
    /**
     * De quel côté le prix arrivait à la touche : 1 d'en haut, −1 d'en bas.
     * Comparé à l'endroit où le prix se trouve maintenant, il dit si la zone a
     * été simplement touchée ou bien TRAVERSÉE.
     */
    cote: number;
    /** « posé 106.46875 » quand un ordre vit déjà. */
    ordre: string | null;
    /** Pourquoi il n'y a rien à en tirer, le cas échéant. */
    dormant: string | null;
  };
  const statuts: Statut[] = pairs.map((p) => {
    const q = quotes[p.symbol];
    const siens = orders.filter((o) => o.day === day && o.symbol === p.symbol);
    /*
      `filled` n'est PAS fini : c'est une position ouverte. Les deux étaient
      traités ensemble, et une paire en position se retrouvait dans « RIEN À EN
      TIRER » avec « a déjà tradé aujourd'hui » — alors qu'elle est la chose la
      plus importante de l'écran, et qu'elle s'affiche déjà en haut dans EN
      POSITION. Elle y apparaissait donc deux fois, dont une fois à tort.
    */
    const ouverte = siens.find((o) => o.status === "filled");
    const fini = siens.find((o) => o.status === "closed");
    const vivant = siens.find((o) => o.status === "pending" || o.status === "proposed");
    const vide = { p, zone: "", niveau: NaN, ticks: 0, attente: null, ecart: null, touchee: null, cote: 0, ordre: null, dormant: null };

    if (vivant)
      return { ...vide, rang: 0, zone: px(vivant.level, p.symbol), niveau: vivant.level, ordre: `${vivant.status === "proposed" ? "préparé" : "posé"} ${px(vivant.level, p.symbol)}` };
    /*
      Rang 6 : rien ne le rend. La carte de la position dit déjà tout, et la
      répéter dans une rubrique « rien à en tirer » serait faux deux fois — ni
      « rien », ni « fini ».
    */
    if (ouverte) return { ...vide, rang: 6, dormant: "en position" };
    if (fini) return { ...vide, rang: 4, dormant: "a déjà tradé aujourd'hui" };
    if (!q) return { ...vide, rang: 5, dormant: "aucune cotation" };

    // La zone la plus proche décide : c'est la seule qui puisse donner un
    // ordre dans les heures qui viennent.
    const L = q.niveau;
    const zone = px(L, p.symbol);
    const ticks = Math.abs(q.ticks);
    const usee = touchees[p.symbol]?.[String(L)];

    if (ecarteeParLOuverture(ouvertures[p.symbol], L, p.tick)) return { ...vide, rang: 3, zone, niveau: L, ticks };
    if (consommee(usee?.arme))
      return {
        ...vide, rang: 1, zone, niveau: L, ticks,
        attente: `${Math.round(usee!.ecart)}/${REARME_TICKS} ticks`,
        ecart: Math.round(usee!.ecart),
        touchee: Date.parse(usee!.at) || null,
        cote: usee!.coteTouche,
      };
    if (q.perimee) return { ...vide, rang: 4, zone, niveau: L, ticks, dormant: `prix figé, à ${ticks} ticks de ${zone}` };
    if (ticks <= p.sl) return { ...vide, rang: ticks <= MARGE_TICKS ? 0 : 1, zone, niveau: L, ticks };
    return { ...vide, rang: 2, zone, niveau: L, ticks };
  });
  statuts.sort((a, b) => a.rang - b.rang || a.p.symbol.localeCompare(b.p.symbol));

  /**
   * Les paires rangées par ce qui leur arrive, pour que LIVE puisse les
   * afficher dans l'ordre de l'urgence.
   *
   * `par(rang)` donne un groupe, et les deux calculs qui suivent séparent ce
   * qu'une séance typique peut atteindre de ce qui est hors de portée — c'est
   * la différence entre une ligne à surveiller et une ligne à oublier.
   */
  const par = (rang: number) => statuts.filter((s) => s.rang === rang);
  const loin = par(2);
  const atteignable = (s: Statut) => {
    const a = amplitudes[s.p.symbol];
    return a !== undefined && s.ticks <= a;
  };
  const potentiels = loin.filter(atteignable);
  const horsPortee = loin.filter((s) => !atteignable(s));

  // ---- LIVE : ce qu'il y a à faire, dans l'ordre où ça se fait ----

  const section = (titre: string, couleur: string) => (
    <div key={`s${titre}`} style={{ padding: "8px 10px 3px", fontSize: 10, fontWeight: 700, letterSpacing: 0.6, color: couleur }}>
      {titre}
    </div>
  );
  const ligne = (contenu: React.ReactNode, cle: string, fond?: string, liseré?: string) => (
    <div
      key={cle}
      style={{
        display: "grid",
        gridTemplateColumns: "40px minmax(0, 1fr)",
        gap: 10,
        alignItems: "start",
        padding: "9px 10px",
        borderBottom: "1px solid #141414",
        fontSize: 12.5,
        background: fond,
        boxShadow: liseré ? `inset 3px 0 0 ${liseré}` : undefined,
      }}
    >
      {contenu}
    </div>
  );
  const etiquette = (texte: string, fond: string, couleur = "#000", clignote = false) => (
    <span className={clignote ? "tp-blink" : undefined} style={{ display: "inline-block", fontSize: 10.5, fontWeight: 700, padding: "1px 6px", background: fond, color: couleur }}>
      {texte}
    </span>
  );
  const jauge = (part: number, couleur: string) => (
    <span style={{ display: "inline-block", width: 110, height: 6, background: "#1A1A1A", position: "relative", verticalAlign: "middle" }}>
      <span style={{ position: "absolute", inset: "0 auto 0 0", width: `${Math.max(2, Math.min(100, part))}%`, background: couleur, height: "100%" }} />
    </span>
  );
  /**
   * La rangée compacte du gabarit : la paire, ce qu'on en dit, et la jauge.
   *
   * Une ligne par paire, et non plus toutes les paires d'une rubrique collées
   * sur une seule ligne de texte. Le gabarit a raison : « 6N · 301 tk » se
   * retrouve d'un coup d'œil, « 6N 301 tk · ZS 122 tk · 6B 1,3045 » se relit
   * mot à mot. Et une rangée peut porter sa jauge, ce qu'un texte ne peut pas.
   */
  const rangee = (cle: string, code: string, milieu: React.ReactNode, droite?: React.ReactNode, faible = false) => (
    <div
      key={cle}
      style={{
        display: "grid",
        gridTemplateColumns: "40px minmax(0, 1fr) 124px",
        gap: 10,
        alignItems: "center",
        padding: "7px 10px",
        borderBottom: "1px solid #141414",
        fontSize: 12.5,
        opacity: faible ? 0.75 : 1,
      }}
    >
      <span style={{ color: TXT, fontWeight: 700, fontSize: 13.5 }}>{code}</span>
      <span style={{ minWidth: 0 }}>{milieu}</span>
      <span style={{ display: "flex", flexDirection: "column", gap: 5, alignItems: "flex-end", textAlign: "right" }}>{droite}</span>
    </div>
  );
  /** « 122 tk » du gabarit : le nombre en gras, l'unité en gris. */
  const enTicks = (n: number) => (
    <>
      <b style={{ color: TXT }}>{n}</b> <span style={{ color: DIM }}>tk</span>
    </>
  );

  /**
   * Le panneau LIVE : les positions d'abord, puis ce qui peut être posé, puis
   * ce qui est déjà chez le courtier, puis ce qui ne se fera pas aujourd'hui.
   *
   * L'ordre est celui de l'urgence et il ne change pas, pour qu'on sache où
   * regarder sans lire les titres. Une section sans rien dedans ne s'affiche
   * pas : une page qui montre des rubriques vides apprend à être survolée.
   */
  /**
   * L'en-tête du gabarit : le point orange, puis depuis quand le prix est lu.
   *
   * « RELU CHAQUE MINUTE » était une promesse, pas une mesure — et une
   * promesse ne dit pas qu'une source s'est tue. L'âge affiché est celui de la
   * cotation la plus fraîche, la même que les distances en dessous.
   *
   * LE RETARD VIENT DU PROFIL DE LA SOURCE et n'est plus écrit en dur : il
   * annonçait « différé ~10 min » quoi qu'il arrive, donc il aurait continué à
   * le dire sur un flux en direct. Une étiquette qui ne peut pas se tromper
   * vaut mieux qu'une étiquette qu'il faut penser à changer.
   */
  const enTeteLive = (() => {
    // La plus fraîche des cotations, et son propre verdict : c'est le serveur
    // qui décide à partir de quand une cotation est périmée, le point ne fait
    // que le montrer.
    const cotes = Object.values(quotes);
    const frais = cotes.length ? cotes.reduce((a, c) => (c.age < a.age ? c : a)) : null;
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 7, height: 7, borderRadius: "50%", background: !frais || frais.perimee ? LOSS : ORANGE }} />
        {!frais
          ? "AUCUN PRIX LU"
          : `${frais.age === 0 ? "À L'INSTANT" : `LU IL Y A ${frais.age} MIN`} · ${SOURCE_COTATION.live ? "EN DIRECT" : "DIFFÉRÉ ~10 MIN"}`}
      </span>
    );
  })();

  const listeStatuts = (compact: boolean) => {
    const blocs: React.ReactNode[] = [];

    // ---- En position ----
    const enPosition = live.filter((o) => pairOf(o.symbol));
    if (enPosition.length) {
      blocs.push(section(`EN POSITION · ${enPosition.length} / ${MAX_POSITIONS}`, GAIN));
      for (const o of enPosition) blocs.push(<div key={`pos${o.id}`}>{carteOrdre(o)}</div>);
    }

    // ---- À poser maintenant : les zones à portée, et ce que le journal en a fait ----
    const aPoser = statuts.filter((s) => s.rang === 0 && !s.ordre && s.ticks <= MARGE_TICKS);
    const prets = proposes.filter((o) => pairOf(o.symbol));
    // Ce que compte la bande de pastilles : une zone à portée pendant sa
    // fenêtre se pose, hors fenêtre elle attend — et c'est une news ou une
    // heure écartée qui ferme la fenêtre, jamais la distance.
    const dansSaFenetre = (sym: string) => (windows[sym] ?? []).some(([a2, b2]) => now >= a2 && now < b2);
    const posables = prets.length + aPoser.filter((s) => dansSaFenetre(s.p.symbol)).length;
    const bloquees = aPoser.filter((s) => !dansSaFenetre(s.p.symbol)).length;
    /*
      Le groupe a son propre conteneur pour une raison : la limite du jour
      atteinte, le gabarit le passe en gris inerte. Une section qui garde ses
      couleurs vives sous une bannière rouge invite à enfreindre le plan.
    */
    const aPoserBlocs: React.ReactNode[] = [];
    if (aPoser.length || prets.length) {
      aPoserBlocs.push(section(`À POSER MAINTENANT · PRIX À MOINS DE ${MARGE_TICKS} TK`, GAIN));
      aPoserBlocs.push(
        <div key="avert" style={{ margin: "2px 10px 6px", padding: "6px 8px", border: "1px solid #4A3410", background: "#140F05", color: "#E6C79A", fontSize: 11, lineHeight: 1.45 }}>
          ⚠ Prix différé d&apos;une dizaine de minutes : vérifie le prix réel dans VolFix avant de poser, la zone a peut-être déjà été touchée.
        </div>
      );
      // La carte complète, avec ses boutons : LIVE a remplacé ORDRES DU JOUR,
      // donc c'est ici que tout se décide. Une seconde écriture des mêmes
      // actions finirait par diverger de celle-ci.
      for (const o of prets) aPoserBlocs.push(<div key={`prep${o.id}`}>{carteOrdre(o)}</div>);

      for (const s of aPoser) {
        const m = marcheView(s.p);
        /**
         * Poser maintenant, ou attendre ?
         *
         * Les fenêtres d'ordres ont déjà retiré les news et les heures
         * écartées : être hors fenêtre, c'est être interdit. Le dire en rouge
         * et retirer le bouton — une zone à portée affichée en vert pendant un
         * blackout est une invitation à enfreindre le plan.
         */
        const fenetre = (windows[s.p.symbol] ?? []).find(([a2, b2]) => now >= a2 && now < b2);
        const ouverte = !!fenetre;
        const apres = (windows[s.p.symbol] ?? []).find(([a2]) => a2 > now);
        const news = blocksFor(s.p.symbol, blocking).find((n) => n.at - BLACKOUT_MS <= now && now < n.at + afterMs(n));
        aPoserBlocs.push(
          ligne(
            <>
              <span style={{ color: TXT, fontWeight: 700, fontSize: 13.5 }}>{s.p.symbol}</span>
              <span>
                <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span style={{ color: TXT, fontWeight: 700 }}>zone {s.zone}</span>
                  <span style={{ fontWeight: 700, fontSize: 14, color: ouverte ? GAIN : LOSS }}>à {s.ticks} tk</span>
                  {/*
                    L'étiquette ET la jauge, comme le gabarit : l'étiquette dit
                    quoi faire, la jauge dit où en est le prix. N'afficher que
                    l'une des deux faisait disparaître la mesure au moment où
                    elle compte le plus.
                  */}
                  <span style={{ marginLeft: "auto", display: "flex", flexDirection: "column", gap: 5, alignItems: "flex-end" }}>
                    {ouverte ? etiquette("● À POSER", GAIN) : etiquette("ATTENDRE", LOSS, "#FFF")}
                    {jauge(100 - (s.ticks / MARGE_TICKS) * 70, ouverte ? GAIN : "#666")}
                  </span>
                </span>
                {/*
                  Jusqu'à quand c'est posable, ou à partir de quand : la ligne
                  en gras du gabarit, verte quand la fenêtre est ouverte.
                */}
                {ouverte ? (
                  <span style={{ display: "block", fontSize: 11.5, fontWeight: 700, marginTop: 7, color: GAIN }}>
                    ✓ Posable jusqu&apos;à {ctClock(fenetre[1])} CT · {berClock(fenetre[1])} BER ({windowEndReason(s.p, fenetre[1], day, blocking)})
                  </span>
                ) : (
                  <span style={{ display: "block", fontSize: 11.5, fontWeight: 700, marginTop: 7, color: LOSS }}>
                    ⚠ {news ? `${news.currency} ${news.title} : ` : ""}
                    {apres ? `pas d'ordre avant ${ctClock(apres[0])} CT · ${berClock(apres[0])} BER` : "plus de fenêtre aujourd'hui"}
                  </span>
                )}
                {ouverte && m?.poser && (
                  <span style={{ display: "flex", gap: 6, marginTop: 8 }}>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => act(() => addPlanOrder(day, s.p.symbol, m.poser!.niveau, m.poser!.side))}
                      style={{ ...btn(m.poser.side === "Long" ? BUY : SELL, true), fontSize: 11.5, padding: "5px 12px" }}
                    >
                      {m.poser.libelle}
                    </button>
                  </span>
                )}
              </span>
            </>,
            `chaud${s.p.symbol}`,
            ouverte ? "#0E1F14" : "#1A0B0B",
            ouverte ? GAIN : LOSS
          )
        );
      }
    }

    if (aPoserBlocs.length) blocs.push(<div key="gr-poser" className={dayOver ? "tp-off" : undefined}>{aPoserBlocs}</div>);

    // ---- Ordres posés, chez le courtier ----
    const chezLeCourtier = posed.filter((o) => o.day === day && pairOf(o.symbol));
    if (chezLeCourtier.length) {
      blocs.push(section(dayOver ? "ORDRES POSÉS · À RETIRER" : "ORDRES POSÉS", dayOver ? LOSS : FAINT));
      for (const o of chezLeCourtier) blocs.push(<div key={`pose${o.id}`}>{carteOrdre(o)}</div>);
    }

    // ---- Ce qui ne se fera pas, ou pas maintenant ----
    // Une rangée par paire, comme le gabarit : un titre de rubrique, puis les
    // paires l'une sous l'autre avec leur jauge. Le tout dans un conteneur,
    // pour pouvoir le griser d'un coup quand la journée est finie.
    const rubriques: React.ReactNode[] = [];
    /*
      Deux rubriques et non une, parce que ces deux situations ne se jouent pas
      pareil et portaient le même titre :

        TOUCHÉE     le prix est reparti du côté d'où il venait. La zone se
                    réarmera dans le sens du trade qu'on a manqué.
        TRAVERSÉE   le prix est passé de l'autre côté. Elle se réarmera dans le
                    sens INVERSE — la ligne a changé de camp.

      Le côté d'où le prix arrivait vient de `coteTouche` ; celui où il est
      maintenant, de la cotation. Sans cotation fraîche on ne tranche pas, et
      la zone reste dans « touchée » : ne rien affirmer vaut mieux qu'affirmer
      sur un prix d'il y a une heure.
    */
    const traverseeDe = (s: Statut) => {
      const q = quotes[s.p.symbol];
      if (!q || q.perimee || !s.cote) return false;
      return s.cote === 1 ? q.price < s.niveau : q.price > s.niveau;
    };
    const enAttente = par(1).filter((s) => s.attente);
    const groupes: [string, Statut[]][] = [
      ["ZONES DÉJÀ TOUCHÉES · EN ATTENTE DE RÉARMEMENT", enAttente.filter((s) => !traverseeDe(s))],
      ["ZONES TRAVERSÉES · EN ATTENTE DE RÉARMEMENT, DANS L'AUTRE SENS", enAttente.filter(traverseeDe)],
    ];
    for (const [titre, attente] of groupes) {
      if (!attente.length) continue;
      rubriques.push(section(titre, ORANGE));
      for (const s of attente)
        rubriques.push(
          rangee(
            `att${s.p.symbol}`,
            s.p.symbol,
            <>
              <span style={{ color: ORANGE, fontWeight: 700 }}>zone {s.zone}</span>
              {/* L'heure de la touche : c'est ce qui dit s'il s'agit d'un
                  passage de la nuit ou de son propre trade de la journée. */}
              {s.touchee !== null && (
                <span style={{ color: DIM, fontSize: 11, marginLeft: 10 }}>
                  {traverseeDe(s) ? "traversée" : "touchée"} {ctClock(s.touchee)} CT · {berClock(s.touchee)} BER
                </span>
              )}
              {/*
                « au plus loin », parce que c'est un MAXIMUM et pas la distance
                du moment : il suffit qu'une bougie se tienne entièrement à 30
                ticks, à n'importe quel instant, et le compteur garde le
                meilleur essai même si le prix revient ensuite. Écrit « éloignée
                de 28 » alors que le prix était à 16, ça se lisait comme une
                distance vivante — le trader l'a relevé le 03.12.2026.
              */}
              <span style={{ color: DIM, fontSize: 11, marginLeft: 10 }}>au plus loin {s.attente}</span>
              <span style={{ color: DIM, fontSize: 11, marginLeft: 10 }}>· à {s.ticks} ticks maintenant</span>
              {/*
                Dans quel SENS la zone reviendra. Elle se réarme du côté où le
                prix se trouve : sous la ligne, c'est une vente qui s'arme, pas
                un achat. Sans ça, « en attente de réarmement » laisse attendre
                le trade qu'on vient de manquer — c'est ce qui a trompé le
                trader sur 6C le 03.12.2026, où le prix avait traversé la zone
                vers le bas et où il attendait un long.

                Le sens vient du prix du moment, donc il se tait si la cotation
                est périmée : annoncer un côté sur un prix d'il y a une heure
                serait pire que de ne rien dire.
              */}
              {(() => {
                const q = quotes[s.p.symbol];
                if (!q || q.perimee) return null;
                const vente = q.price < s.niveau;
                return (
                  <span style={{ color: ORANGE, fontSize: 11, marginLeft: 10, fontWeight: 700 }}>
                    → reviendra en {vente ? "VENTE" : "ACHAT"}
                  </span>
                );
              })()}
            </>,
            // La jauge se remplit vers le réarmement : à 30 ticks, la zone
            // repart. C'est une attente qui progresse, donc elle se montre.
            s.ecart !== null ? jauge((s.ecart / REARME_TICKS) * 100, ORANGE) : undefined
          )
        );
    }
    const skip = par(3);
    if (skip.length) {
      rubriques.push(section(`SKIP AUJOURD'HUI · OUVERT À MOINS DE ${ECART_OUVERTURE_TICKS} TK DE LA ZONE`, FAINT));
      for (const s of skip)
        rubriques.push(
          rangee(
            `skip${s.p.symbol}`,
            s.p.symbol,
            <>
              <span style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 6px", border: "1px solid #555", color: "#AAA" }}>SKIP</span>
              <span style={{ color: TXT, fontWeight: 500, marginLeft: 6 }}>{s.zone}</span>
            </>,
            <span style={{ color: DIM, fontSize: 11 }}>ouvert à &lt; {ECART_OUVERTURE_TICKS} tk</span>,
            true
          )
        );
    }
    if (potentiels.length) {
      rubriques.push(section("POURRAIT ATTEINDRE LA ZONE AUJOURD'HUI", ORANGE));
      for (const s of potentiels)
        rubriques.push(
          rangee(
            `pot${s.p.symbol}`,
            s.p.symbol,
            <>
              {enTicks(s.ticks)}
              <span style={{ color: DIM, fontSize: 11, marginLeft: 12 }}>mouv. moyen restant ~{amplitudes[s.p.symbol]} tk</span>
            </>,
            // Plus la barre est pleine, plus la distance mange la séance
            // typique : à 100 %, il faudrait une journée entière.
            jauge((s.ticks / (amplitudes[s.p.symbol] || 1)) * 100, ORANGE)
          )
        );
    }
    if (horsPortee.length) {
      rubriques.push(section("LOIN · HORS DE PORTÉE AUJOURD'HUI", FAINT));
      for (const s of horsPortee)
        rubriques.push(
          rangee(
            `loin${s.p.symbol}`,
            s.p.symbol,
            <>
              {enTicks(s.ticks)}
              {amplitudes[s.p.symbol] ? <span style={{ color: DIM, fontSize: 11, marginLeft: 12 }}>pour {amplitudes[s.p.symbol]} tk de séance</span> : null}
            </>,
            // L'échelle du gabarit : la barre se vide à mesure qu'on s'éloigne.
            jauge(100 - (s.ticks / 600) * 100, "#555")
          )
        );
    }
    if (rubriques.length) blocs.push(<div key="gr-rub" className={dayOver ? "tp-off" : undefined}>{rubriques}</div>);

    const finis = orders.filter((o) => (o.status === "closed" && o.day === day) || (o.status === "cancelled" && o.day === day));
    if (finis.length) {
      blocs.push(section(`FINI AUJOURD'HUI · ${money(dayPnl)}`, FAINT));
      for (const o of finis) blocs.push(<div key={`fini${o.id}`}>{carteOrdre(o)}</div>);
    }

    const dormants = [...par(4), ...par(5)];
    if (dormants.length) {
      blocs.push(section("RIEN À EN TIRER", FAINT));
      // Pas de jauge : il n'y a rien à mesurer, seulement une raison à lire.
      for (const s of dormants) blocs.push(rangee(`dor${s.p.symbol}`, s.p.symbol, <span style={{ color: DIM }}>{s.dormant}</span>, undefined, true));
    }

    return (
      <div style={{ display: "flex", flexDirection: "column", fontSize: compact ? 12 : 12.5 }}>
        {/* La journée finie barre tout le reste : le dire en haut, en rouge. */}
        {dayOver && (
          <div role="alert" style={{ padding: "9px 10px", background: "#3A0D0D", color: "#FF6B6B", fontSize: 12, fontWeight: 700, borderBottom: "1px solid #5A1A1A", lineHeight: 1.45 }}>
            ⛔ PLUS D&apos;ORDRE AUJOURD&apos;HUI · limite {DAY_LIMIT} $ atteinte ({money(dayPnl)})
            <span style={{ display: "block", fontSize: 11, fontWeight: 500, color: "#E6A0A0" }}>
              Retire tes ordres posés. Les positions ouvertes se gèrent jusqu&apos;au bout.
            </span>
          </div>
        )}
        {/*
          La bande de pastilles du gabarit : combien de paires dans chaque
          état, avant de lire le détail. C'est ce qui dit en une ligne s'il y a
          quelque chose à faire, et elle manquait.
        */}
        {(() => {
          const pastilles: [number, string, React.CSSProperties][] = [
            [enPosition.length, "EN POSITION", { color: GAIN, borderColor: GAIN }],
            [posables, "À POSER", { background: GAIN, color: "#000", borderColor: GAIN }],
            [bloquees, "BLOQUÉ NEWS", { color: LOSS, borderColor: LOSS }],
            [chezLeCourtier.length, chezLeCourtier.length > 1 ? "POSÉS" : "POSÉ", { background: BUY, color: "#000", borderColor: BUY }],
            [skip.length, "SKIP", { color: "#AAA", borderColor: "#555" }],
            [potentiels.length, potentiels.length > 1 ? "ATTEIGNABLES" : "ATTEIGNABLE", { color: ORANGE, borderColor: ORANGE }],
            [horsPortee.length, "LOIN", { color: "#777", borderColor: "#333" }],
          ];
          const vues = pastilles.filter(([n]) => n > 0);
          if (!vues.length) return null;
          return (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, padding: "8px 10px", borderBottom: "1px solid #1F1F1F" }}>
              {vues.map(([n, l, s]) => (
                <span key={l} style={{ fontSize: 11, fontWeight: 700, padding: "1px 7px", whiteSpace: "nowrap", borderWidth: 1, borderStyle: "solid", ...s }}>
                  {n} {l}
                </span>
              ))}
            </div>
          );
        })()}
        {blocs.length ? blocs : <span style={{ color: DIM, padding: "12px 10px" }}>Aucune paire à portée, rien en position.</span>}
      </div>
    );
  };

  /**
   * Ce qu'il y a à dire d'une zone, et de quelle couleur le dire.
   *
   * Trois cas, et un seul à la fois : écartée pour la journée, en attente de
   * réarmement, ou à portée du marché. Le reste du temps, rien — une ligne
   * qui n'a rien à dire doit se sauter des yeux.
   *
   * La distance se recalcule à chaque cotation relue, donc elle vit avec
   * LIVE : c'est la même source, lue au même moment.
   */
  const etatZone = (p: PairPlan, L: number) => {
    /*
      La paire a-t-elle déjà tradé aujourd'hui ? Un trade par jour et par
      paire : alors AUCUNE de ses zones n'est jouable, et le dire passe avant
      tout le reste.

      Ça manquait, et c'était une incohérence avec LIVE, qui range la paire
      dans les dormantes dès qu'elle a tradé : PAIRES continuait d'afficher
      « à 4 ticks de la zone · ordre imminent » en vert sur une paire finie
      pour la journée — elle invitait à un ordre que le plan refuse.
    */
    const siens = orders.filter((o) => o.day === day && o.symbol === p.symbol);
    // Ouverte ou clôturée, la paire est prise pour la journée — mais le dire
    // de la même façon laissait croire un trade terminé alors qu'il court.
    const enCours = siens.some((o) => o.status === "filled");
    const aTrade = enCours || siens.some((o) => o.status === "closed");
    if (aTrade)
      return {
        ecartee: false, enAttente: false, proche: false, couleur: DIM,
        note: (enCours ? "en position · la paire est prise pour aujourd'hui" : "la paire a déjà tradé aujourd'hui") as string | null,
      };

    /*
      Et CETTE ligne, a-t-elle déjà eu un ordre aujourd'hui ? Une ligne
      travaillée ne se repose pas, quel que soit le sens — c'est la règle qui
      empêche de vendre une zone qu'on vient d'acheter. `autoOrders` l'applique
      depuis toujours, PAIRES ne la lisait pas : la zone y serait redevenue
      « à portée » dès son réarmement, en annonçant un ordre que la pose
      automatique refuse. Le même oubli que le réarmement de ce matin, au même
      endroit.
    */
    if (ligneFinie(orders.filter((o) => o.day === day), p.symbol, L, p.tick))
      return { ecartee: false, enAttente: false, proche: false, couleur: DIM, note: "ligne déjà travaillée aujourd'hui" as string | null };

    const ecartee = ecarteeParLOuverture(ouvertures[p.symbol], L, p.tick);
    const usee = touchees[p.symbol]?.[String(L)];
    const enAttente = !ecartee && consommee(usee?.arme);
    const q = quotes[p.symbol];
    const ticks = q && !q.perimee ? Math.abs(Math.round((q.price - L) / p.tick)) : null;
    /*
      Les seuils de LIVE, pour que les deux sections disent la même chose de
      la même paire au même moment : une zone parle à partir de deux stops,
      comme `marcheView`. Au stop de la paire seul, ZN se taisait à 15 ticks
      là où ZW parlait à 15 — même distance, parce que le stop de ZN est 12 et
      celui de ZW 15 — alors que le journal, lui, prépare l'ordre à 20 ticks
      sur toutes les paires.
    */
    const proche = ticks !== null && !ecartee && !enAttente && ticks <= 2 * p.sl;

    if (ecartee)
      return {
        ecartee, enAttente, proche: false,
        couleur: DIM,
        note: `écartée aujourd'hui · la séance a ouvert à moins de ${ECART_OUVERTURE_TICKS} ticks`,
      };
    if (enAttente)
      return {
        ecartee, enAttente, proche: false,
        couleur: ORANGE,
        note: `en attente · touchée à ${new Date(usee!.at).toLocaleTimeString("fr-FR", { timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit" })} CT, éloignée de ${Math.round(usee!.ecart)} ticks sur ${REARME_TICKS}`,
      };
    if (proche)
      return {
        ecartee, enAttente, proche: true,
        // Vert = le journal prépare l'ordre, et ces 20 ticks sont les mêmes
        // pour toutes les paires. Blanc à un stop, gris au-delà : à portée,
        // mais pas encore de quoi regarder la chart.
        couleur: ticks! <= MARGE_TICKS ? GAIN : ticks! <= p.sl ? TXT : "#A8A8A8",
        note: `à ${ticks} ticks de la zone${ticks! <= MARGE_TICKS ? " · ordre imminent" : ""}`,
      };
    return { ecartee, enAttente, proche: false, couleur: DIM, note: null as string | null };
  };

  // ---- Device and prefs ----
  const sup = useSyncExternalStore(noop, support, () => "server" as Support);
  const [sub, setSub] = useState<PushSubscription | null | undefined>(undefined);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (sup !== "ok") return;
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((r) => r.pushManager.getSubscription())
      .then((s) => setSub(s))
      .catch(() => setSub(null));
  }, [sup]);
  const enable = () =>
    start(async () => {
      try {
        if ((await Notification.requestPermission()) !== "granted") return setMsg("Notifications refusées : autorise-les dans les réglages.");
        const reg = await navigator.serviceWorker.ready;
        const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(await pushPublicKey()) });
        await addPushDevice(JSON.parse(JSON.stringify(s)));
        setSub(s);
        setMsg(`Activé · ${testText(await sendTestPush())}`);
      } catch (e) {
        setMsg(`Échec : ${(e as Error).message}`);
      }
    });
  const disable = () =>
    start(async () => {
      if (sub) {
        await removePushDevice(sub.endpoint);
        await sub.unsubscribe();
      }
      setSub(null);
      setMsg("Désactivé sur cet appareil.");
    });

  // ---- Upcoming reminders, as the server will send them ----
  const reminders: { at: number; text: string; color: string }[] = [];
  if (prefs.news)
    for (const b of blocking)
      if (inHours(b.at) && pairsHit(b.currency).length) reminders.push({ at: b.at - 15 * 60000, text: `${b.currency} ${b.title} dans 15 min : retire tes ordres à ${berClock(b.at - BLACKOUT_MS)}`, color: LOSS });
  if (prefs.exit)
    for (const o of live) {
      const end = exitAt(new Date(o.filledAt!).getTime());
      reminders.push({ at: end - 15 * 60000, text: `${o.symbol} ${sideText(o.side).toLowerCase()} : sortie dans 15 min`, color: "#E6E6E6" });
      reminders.push({ at: end, text: `${o.symbol} : SORS MAINTENANT (sortie max)`, color: ORANGE });
    }
  if (prefs.pull)
    for (const o of posed) {
      const pl = pullOf(o);
      if (pl && !pl.next) reminders.push({ at: pl.at, text: `Retire ton ${sideText(o.side).toLowerCase()} ${o.symbol} ${px(o.entry, o.symbol)} (${pl.why})`, color: ORANGE });
    }
  const upcoming = reminders.filter((r) => r.at >= now).sort((a, b) => a.at - b.at);

  // ---- Browser-kept: the drawdown ----
  const [ddRaw, setDd] = useLocal("trading-plan-dd");

  /*
    ---- Où en sont les comptes prop firm ----

    Saisis à la main, comme le drawdown et pour la même raison : la firme ne
    les expose pas et la base de prod n'est pas lisible depuis ici. L'état d'un
    compte est calculé dans `src/lib/propAccounts.ts` et pas ici, parce que la
    tuile du haut et le panneau plus bas doivent dire la même chose.
  */
  const [comptesRaw, setComptes] = useLocal(CLE_COMPTES);
  const comptes = lireComptes(comptesRaw);
  const etats = comptes.map((c) => etatCompte(c, day, pnlJours));

  const alerts: { text: string; red: boolean }[] = [];
  if (dayOver) alerts.push({ text: `JOURNÉE FINIE : ${money(dayPnl)} (limite ${DAY_LIMIT} $). Ferme tout et retire tes ordres, plus aucun trade aujourd'hui.`, red: true });
  else if (dayPnl < 0 && dayPnl - worstStop <= DAY_LIMIT) alerts.push({ text: `Attention : ${money(dayPnl)} aujourd'hui. Un stop de plus peut te faire dépasser ${DAY_LIMIT} $.`, red: false });
  if (live.length > MAX_POSITIONS) alerts.push({ text: `${live.length} positions ouvertes : maximum ${MAX_POSITIONS} en même temps.`, red: true });
  if (contracts > MAX_CONTRACTS) alerts.push({ text: `${contracts} contrats engagés : maximum ${MAX_CONTRACTS}.`, red: true });
  else if (live.length === MAX_POSITIONS && posed.length > 0)
    alerts.push({ text: `${MAX_POSITIONS} positions déjà ouvertes : un ordre de plus rempli dépasserait la limite. Retire les ordres posés restants.`, red: false });

  const resume = resumeComptes(etats);
  /** Modifier le drawdown à la main : le repli quand aucun compte n'est saisi. */
  const demanderDd = () => {
    const v = window.prompt("Drawdown restant sur le compte, en $ (lu chez la firme) :", ddRaw ?? "");
    if (v !== null && v.trim() !== "" && Number.isFinite(Number(v.replace(/\s/g, "").replace(",", ".")))) setDd(String(Number(v.replace(/\s/g, "").replace(",", "."))));
  };

  const kpis: { label: string; value: string; color: string; sub: string; ask?: () => void }[] = [
    /*
      Le drawdown vient des comptes dès qu'il y en a un, et c'est le PLUS BAS
      des leurs : le compte le plus proche de sa limite est celui qui décide,
      puisque le perdre casse la série master/slave. Sans compte saisi, la
      valeur tapée à la main reste — elle était là avant eux et des pages
      l'utilisent déjà.
    */
    resume.dd
      ? {
          label: "DD RESTANT",
          value: `${resume.dd.valeur.toLocaleString("fr-FR")} $`,
          color: resume.dd.valeur <= 500 ? LOSS : GAIN,
          sub: `LE PLUS BAS · ${resume.dd.nom.toUpperCase()}`.slice(0, 34),
        }
      : { label: "DD RESTANT", value: ddRaw ? `${Number(ddRaw).toLocaleString("fr-FR")} $` : "—", color: GAIN, sub: "À SAISIR · CLIC POUR MODIFIER", ask: demanderDd },
    /*
      Où il en est de ses objectifs. Un seul compte montre son chiffre ; avec
      plusieurs, c'est le profit cumulé sur l'objectif cumulé — la moyenne des
      pourcentages donnerait le même poids à un 50k et à un 10k.
    */
    {
      label: "OBJECTIF",
      value: resume.part === null ? "—" : `${Math.round(resume.part * 100)} %`,
      color: resume.part === null ? DIM : resume.passes === resume.total ? GAIN : resume.profit < 0 ? LOSS : ORANGE,
      sub:
        resume.total === 0
          ? "AUCUN COMPTE SAISI"
          : `${Math.round(resume.profit).toLocaleString("fr-FR")} / ${Math.round(resume.objectif).toLocaleString("fr-FR")} $ · ${resume.passes}/${resume.total} PASSÉ${resume.passes > 1 ? "S" : ""}${resume.joursRestants !== null ? ` · ≈ ${resume.joursRestants} J` : ""}`.slice(0, 40),
    },
    { label: "P&L DU JOUR", value: money(dayPnl), color: dayPnl > 0 ? GAIN : dayPnl < 0 ? LOSS : "#E6E6E6", sub: dayOver ? "JOURNÉE FINIE" : `RESTE ${Math.round(dayPnl - DAY_LIMIT)} $ AVANT ${DAY_LIMIT}` },
    { label: "TRADES EN COURS", value: `${live.length} / ${MAX_POSITIONS}`, color: live.length > MAX_POSITIONS ? LOSS : "#E6E6E6", sub: `${contracts} / ${MAX_CONTRACTS} CONTRATS · ${posed.length} ORDRE${posed.length > 1 ? "S" : ""} POSÉ${posed.length > 1 ? "S" : ""}` },
    { label: "PAIRES OUVERTES", value: `${openNow} / ${pairs.length}`, color: BUY, sub: isToday ? "SELON LES HORAIRES" : "SÉANCE PAS COMMENCÉE" },
    { label: "PROCHAINE NEWS 3★", value: nextBlock ? ctClock(nextBlock.at) : "—", color: LOSS, sub: nextBlock ? `${nextBlock.currency} ${nextBlock.title}`.toUpperCase().slice(0, 34) : "AUCUNE AUJOURD'HUI" },
    { label: "FENÊTRE", value: `${first}h–${last}h`, color: "#E6E6E6", sub: "CLÔTURE TOUT À 16:00 CT" },
  ];

  const act = (f: () => Promise<unknown>) => start(async () => void (await f()));

  /**
   * Le bot pose-t-il ? Ça change ce que les boutons promettent : avec lui,
   * confirmer un ordre le fait poser ; sans lui, ça ne fait qu'enregistrer ce
   * que le trader vient de poser à la main. Et reprendre un ordre ne veut rien
   * dire quand personne ne l'écoute.
   */
  const botOn = botActif(prefs.botMode);

  /**
   * Les tailles des deux modes, écrites pour l'interrupteur du challenge.
   *
   * Calculées avec `lotsDuPlan` et pas recopiées à la main : la taille se lit
   * à quatre endroits, et une liste écrite ici serait la cinquième, celle qui
   * dérive sans que rien ne la contredise.
   */
  const tailles = {
    plan: pairs.map((p) => `${p.symbol} ${lotsDuPlan(p, false)}`).join(" · "),
    challenge: pairs.map((p) => `${p.symbol} ${lotsDuPlan(p, true)}`).join(" · "),
  };

  /* Le titre du panneau des comptes dit le mode : allumé, c'est la taille qui
     part avec chaque ordre, et ça se voit sans ouvrir le panneau. */
  const titreComptes = prefs.challenge
    ? "MODE CHALLENGE"
    : resume.total
      ? `${resume.passes}/${resume.total} PASSÉ${resume.passes > 1 ? "S" : ""}`
      : "AUCUN";

  /** Le panneau des comptes, rendu une fois et posé dans les deux mises en page. */
  const panneauComptes = (
    <PropAccounts
      etats={etats}
      onChange={(c: Compte[]) => setComptes(ecrireComptes(c))}
      challenge={prefs.challenge}
      tailles={tailles}
      pending={pending}
      onChallenge={(v) => act(() => setPushPrefs({ ...prefs, challenge: v }))}
    />
  );

  /** What an order's row says, the same on a desk and a phone. */
  /**
   * Ce que le bot Telegram a reçu de cet ordre.
   *
   * Affiché sur chaque ligne, parce qu'un ordre que le bot n'a pas eu
   * n'existe pas côté exécution : le silence ne doit pas ressembler à un
   * succès. `null` quand il n'y a rien à dire (ordre déjà clos).
   */
  const botView = (o: PlanOrderRow): { texte: string; couleur: string; renvoi: boolean; retrait?: boolean; poseMain?: boolean } | null => {
    // Automatisation coupée : rien ne descend vers VolFix, et la ligne ne dit
    // rien du bot — ni qu'il s'en occupe, ni qu'il faut faire son travail à sa
    // place, ce que les boutons disent déjà. Ce qu'il a fait avant la coupure
    // continue de se lire.
    if (!botOn && !o.botSentAt && !o.botError) return null;
    // Reprendre n'a de sens que si le bot peut encore voir l'ordre : il ne lit
    // que les ordres posés et, pour un retrait, les annulés. Sur un ordre
    // rempli ou clos, l'échec se lit mais ne se rejoue pas.
    /*
      Une erreur du bot laisse deux issues, et il n'y en avait qu'une : le lui
      renvoyer. L'autre est de l'avoir posé soi-même dans VolFix — « image
      index out of range » veut souvent dire que la chart n'est pas où il
      l'attend, et c'est plus vite fait à la main que recalibré.

      Le bouton s'affiche même bot éteint : poser à la main ne demande pas que
      le bot tourne, et c'est justement quand il ne tourne pas qu'on le fait.
    */
    if (o.botError)
      return {
        texte: `BOT : ${o.botError}`,
        couleur: LOSS,
        renvoi: o.status === "pending" || o.status === "cancelled",
        poseMain: o.status === "pending",
      };
    if (o.status === "cancelled" && o.botSentAt) return o.botCancelAt ? { texte: "BOT : retiré", couleur: DIM, renvoi: false } : { texte: "À RETIRER DANS VOLFIX", couleur: LOSS, renvoi: false, retrait: true };
    // Reprendre reste offert même quand le bot a dit oui : son accusé prouve
    // qu'il a lu le signal, pas qu'un ordre existe chez le courtier. Si VolFix
    // ne le montre pas, c'est ici qu'on le renvoie.
    if (o.botSentAt) return { texte: `BOT : posé ${berClock(new Date(o.botSentAt).getTime())}`, couleur: GAIN, renvoi: o.status === "pending" };
    if (o.status === "pending") return { texte: "BOT : en attente", couleur: ORANGE, renvoi: false };
    return null;
  };

  /** « 12 min », « 3 h », « 2 j » : un âge se lit mieux que 1 201 minutes. */
  const depuis = (min: number) => (min < 90 ? `${min} min` : min < 36 * 60 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} j`);

  /**
   * Où est le marché par rapport aux lignes d'une paire.
   *
   * Affiché quand ça veut dire quelque chose : à moins de deux stops d'une
   * ligne. L'âge de la cotation est toujours écrit, parce que le prix est
   * gratuit et différé d'une dizaine de minutes — il ne doit jamais être lu
   * comme du direct.
   *
   * Une cotation vieille n'alarme que **pendant une fenêtre d'ordres** : là,
   * un prix figé veut dire que la source s'est tue, et il faut le voir. Hors
   * fenêtre — le week-end, la nuit — c'est simplement la dernière clôture, et
   * la distance à la ligne reste l'information utile pour la séance suivante.
   */
  const marcheView = (p: PairPlan) => {
    const q = quotes[p.symbol];
    if (!q) return null;
    if (Math.abs(q.ticks) > 2 * p.sl) return null;
    const enFenetre = (windows[p.symbol] ?? []).some(([a, b]) => now >= a && now < b);
    const ecart = `${Math.abs(q.ticks)} ticks ${q.ticks > 0 ? "sous" : "au-dessus de"} ${px(q.niveau, p.symbol)}`;
    const approx = APPROX[p.symbol] ? "≈ " : "";
    if (q.perimee && enFenetre) return { texte: `prix figé depuis ${depuis(q.age)} — source muette`, couleur: ORANGE, poser: null };
    if (q.perimee) return { texte: `${approx}${px(q.price, p.symbol)} · ${ecart} · dernier prix connu, il y a ${depuis(q.age)}`, couleur: DIM, poser: null };
    // Eurex : l'indice plus un écart. À voir, pas à poser : le vrai prix est sur VolFix.
    if (APPROX[p.symbol]) return { texte: `${approx}${px(q.price, p.symbol)} · ${ecart} · ${APPROX[p.symbol].indice} + ${APPROX[p.symbol].ecart}, il y a ${depuis(q.age)} — vérifier sur VolFix`, couleur: Math.abs(q.ticks) <= p.sl ? ORANGE : "#A8A8A8", poser: null };

    /**
     * De quel côté l'ordre se pose, décidé par le côté d'où le prix arrive :
     * une ligne au-dessus du prix est une résistance et se vend, en dessous un
     * support et s'achète. C'est ainsi que le backtest compte une touche, et
     * c'est l'hésitation que le bouton supprime.
     *
     * Proposé seulement sur une cotation fraîche : sur la clôture de vendredi,
     * le prix peut rouvrir de l'autre côté de la ligne et le sens serait faux.
     * Et rien si la paire a déjà tradé aujourd'hui, ou si cette ligne a déjà
     * son ordre — un trade par jour et par paire.
     *
     * Et rien hors des fenêtres d'ordres. Ça manquait, et ça ne se voyait pas :
     * le prix n'était relevé que pendant les heures d'ordres, donc à 7h du
     * matin la cotation était périmée et le bouton ne s'affichait pas. Depuis
     * que la page relève elle-même, il proposait de vendre à des heures où le
     * plan n'entre pas — ce que la pose automatique, elle, a toujours refusé.
     * La limite du jour compte pareil : atteinte, on ne replace plus rien.
     */
    const siens = orders.filter((o) => o.day === day && o.symbol === p.symbol);
    const fini = siens.some((o) => o.status === "filled" || o.status === "closed");
    /*
      La même règle que la pose automatique et que PAIRES, par la même
      fonction. LIVE l'avait en propre et plus stricte : il bloquait aussi
      après un retrait pour news, alors que celui-là est une pause et que la
      ligne se repose quand la fenêtre rouvre. Trois lectures d'une règle, trois
      réponses — c'est ce qu'on a passé la matinée à supprimer.
    */
    const deja = ligneFinie(siens, p.symbol, q.niveau, p.tick);
    // Et rien non plus sur une zone que les règles du jour ont écartée :
    // proposer de poser là contredirait le plan que la page applique.
    const hors =
      ecarteeParLOuverture(ouvertures[p.symbol], q.niveau, p.tick) || consommee(touchees[p.symbol]?.[String(q.niveau)]?.arme);
    /*
      Le sens vient de l'armement quand la zone a été relevée, comme pour la
      pose automatique : une ligne traversée change de côté au lieu de se
      rejouer. Sans relevé, il se déduit de la position du prix.
    */
    const armeIci = touchees[p.symbol]?.[String(q.niveau)]?.arme;
    const side: "Long" | "Short" = armeIci === 1 ? "Long" : armeIci === -1 ? "Short" : q.ticks > 0 ? "Short" : "Long";
    return {
      texte: `${px(q.price, p.symbol)} · ${ecart} · il y a ${depuis(q.age)}`,
      couleur: Math.abs(q.ticks) <= p.sl ? GAIN : "#A8A8A8",
      poser:
        fini || deja || hors || !enFenetre || dayOver
          ? null
          : { niveau: q.niveau, side, libelle: `PLACER ${side === "Long" ? "L'ACHAT" : "LA VENTE"} ${px(q.niveau, p.symbol)}` },
    };
  };

  /**
   * À combien de ticks le prix est de cet ordre : le « à N tk » de la rangée,
   * et de quoi remplir sa jauge. Seulement là où ça sert — un ordre à
   * confirmer ou posé — et jamais sur une cotation périmée, qui ferait croire
   * à une distance qui n'existe plus.
   */
  const distanceOrdre = (o: PlanOrderRow) => {
    const p = pairOf(o.symbol);
    const q = quotes[o.symbol];
    if (!p || !q || q.perimee) return null;
    return { ticks: Math.abs(Math.round((o.entry - q.price) / p.tick)) };
  };

  /**
   * Le prix est sur le point de toucher l'entrée. Le seuil du gabarit, et il
   * est volontairement bas : à cinq ticks, la cotation différée de dix minutes
   * a probablement déjà été dépassée dans VolFix.
   */
  const IMMINENT_TK = 5;

  /**
   * La carte d'un ordre : en-tête, prix, distance, état et boutons.
   *
   * Une seule écriture pour les deux usages — la liste du téléphone et les
   * quatre colonnes de l'écran large. Le tableau de l'écran large tenait avant
   * sur huit colonnes de 84 px : illisible dans un quart de largeur, et c'est
   * pour ça que la carte lui sert désormais aussi.
   */
  /**
   * Le fil de la séance : une étiquette et une couleur par genre d'événement.
   *
   * Les couleurs disent la nature, pas la gravité : vert ce que le marché
   * fait, bleu ce qui part chez le courtier, orange ce qui demande un geste,
   * rouge ce qui a échoué.
   */
  const GENRES: Record<string, [string, string]> = {
    approche: ["APPROCHE", GAIN],
    propose: ["ORDRE PRÊT", ORANGE],
    confirme: ["CONFIRMÉ", BUY],
    pose: ["POSÉ", BUY],
    remplissage: ["REMPLI", GAIN],
    clos: ["CLOS", "#E6E6E6"],
    annule: ["ANNULÉ", "#8A8A8A"],
    retrait: ["À RETIRER", LOSS],
    bot: ["BOT", BUY],
    echec: ["ÉCHEC", LOSS],
    plan: ["PLAN", "#E6E6E6"],
  };
  const filVu = fil.map((e) => {
    const [tag, couleur] = GENRES[e.kind] ?? ["—", "#8A8A8A"];
    return { ...e, tag, couleur, heure: berClock(new Date(e.at).getTime()) };
  });

  /**
   * Jusqu'où le bot travaille : trois positions, une seule à la fois.
   *
   * Son propre panneau et non une case parmi les notifications : une case
   * cochée par erreur au milieu d'une liste de rappels fait partir des ordres
   * réels. Trois boutons qui s'excluent disent mieux ce qui est engagé, et la
   * position « complète » est écrite en rouge pour la même raison.
   */
  const panneauBot = (
    <>
      {MODES_BOT.map((m) => {
        const choisi = prefs.botMode === m;
        const danger = m === "complete";
        const teinte = danger ? LOSS : m === "semi" ? GAIN : DIM;
        return (
          <button
            key={m}
            type="button"
            aria-pressed={choisi}
            disabled={pending}
            className="term-row"
            onClick={() => act(() => setPushPrefs({ ...prefs, botMode: m }))}
            style={{ cursor: "pointer", display: "flex", gap: 10, alignItems: "flex-start", width: "100%", textAlign: "left", padding: "7px 10px", border: 0, borderBottom: "1px solid #141414", background: "transparent", fontFamily: "inherit", fontSize: "inherit", color: "inherit" }}
          >
            <span style={{ width: 16, height: 16, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, borderRadius: "50%", ...(choisi ? { background: teinte, color: "#000" } : { border: `1px solid ${danger ? ORANGE : "#666"}` }) }}>
              {choisi ? "●" : ""}
            </span>
            <span style={{ flex: 1 }}>
              <span style={{ color: choisi ? teinte : TXT, fontWeight: 700 }}>{ETIQUETTES_BOT[m].titre}</span>
              <span style={{ display: "block", color: DIM, fontSize: 11, marginTop: 2, lineHeight: 1.45 }}>{ETIQUETTES_BOT[m].quoi}</span>
            </span>
          </button>
        );
      })}
      <div style={{ color: DIM, fontSize: 11, padding: "8px 10px", lineHeight: 1.5 }}>
        {poseSeul(prefs.botMode)
          ? `Pose dans tes fenêtres uniquement, donc jamais pendant une news, quand le marché est à ${MARGE_TICKS} ticks d'une zone. Un ordre en attente au plus par paire, rien si la paire a déjà tradé, et rien à moins de ${RESTE_MIN} min de la fin d'une fenêtre. Le bot pose sur ton trait de couleur et sait le retirer tout seul.`
          : botActif(prefs.botMode)
            ? `Le journal prépare quand même l'ordre dès que le marché est à ${MARGE_TICKS} ticks d'une zone : il attend ton clic dans LIVE.`
            : "Le journal prépare et tient les comptes comme avant ; les cartes de LIVE disent alors « à poser à la main dans VolFix ». Le bot peut continuer de tourner : il ne trouvera rien à faire."}
      </div>
    </>
  );

  const panneauFil = (
    <>
      {filVu.length === 0 ? (
        <div style={{ color: DIM, padding: "12px 10px", lineHeight: 1.6 }}>
          Rien encore aujourd&apos;hui. Le fil se remplit tout seul : approche d&apos;une zone, ordre préparé, confirmation, remplissage, clôture.
        </div>
      ) : (
        <div style={{ maxHeight: 260, overflowY: "auto" }}>
          {filVu.map((e, i) => (
            <article key={`${e.at}${i}`} style={{ padding: "8px 10px", borderBottom: "1px solid #1A1A1A", boxShadow: `inset 3px 0 0 ${e.couleur}` }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, flexWrap: "wrap" }}>
                <span style={{ color: DIM }}>{e.heure}</span>
                <span style={{ color: TXT, fontWeight: 700 }}>{e.symbol}</span>
                <span style={{ fontSize: 10, fontWeight: 700, padding: "0 6px", background: e.couleur, color: "#000" }}>{e.tag}</span>
              </div>
              <div style={{ marginTop: 4, color: "#F0F0F0", lineHeight: 1.5 }}>{e.message}</div>
              {e.warn && <div style={{ marginTop: 4, color: ORANGE, lineHeight: 1.5, fontSize: 11.5 }}>⚠ {e.warn}</div>}
            </article>
          ))}
        </div>
      )}
    </>
  );

  /**
   * La rangée d'un ordre, telle que le gabarit la dessine : trois colonnes —
   * la paire, ce qu'il faut en savoir, et à droite son état avec sa jauge et
   * le geste qui va avec.
   *
   * C'était une carte, et une carte au milieu d'un panneau de rangées se lit
   * comme un corps étranger : les codes de paire ne s'alignent plus, les
   * distances non plus, et l'œil doit recommencer à chercher à chaque bloc.
   * Les deux états que le gabarit ne couvre pas — saisir l'heure de
   * remplissage, choisir la sortie — ouvrent un panneau SOUS la rangée plutôt
   * que de la gonfler.
   */
  const carteOrdre = (o: PlanOrderRow) => {
    const p = pairOf(o.symbol);
    const st = closing === o.id && o.status === "filled" ? "closing" : o.status;
    const v = orderView(o, st);
    const q = quotes[o.symbol];
    const attend = st === "proposed" || st === "pending";
    const d = attend ? distanceOrdre(o) : null;
    const imminent = !!d && d.ticks <= IMMINENT_TK;
    const b = botView(o);
    const tenu = st === "filled" || st === "closing";

    /*
      Le trait à tracer sur la chart, tant que l'ordre attend. La couleur
      écrite sur la ligne prime ; à défaut on la redéduit du niveau, pour que
      les ordres créés avant que ce champ existe s'affichent aussi. C'est une
      consigne de dessin et pas une décoration : le bot pose SUR ce trait.
    */
    const trait = attend ? ((o.lineColor as Couleur | null) ?? (p ? couleurDuNiveau(p.levels, o.level, couleurs[o.symbol]) : null)) : null;

    /*
      Où en est la position, en ticks. Le gabarit met ce chiffre exactement là
      où un ordre qui attend met sa distance : même colonne, même graisse, et
      on lit la colonne sans savoir d'avance ce qu'elle contient.
    */
    const pnlTk = tenu && p && q && !q.perimee ? Math.round(((q.price - o.entry) / p.tick) * (o.side === "Long" ? 1 : -1)) : null;

    const fond = st === "proposed" ? "#0E1F14" : st === "pending" && (imminent || dayOver) ? "#1F1608" : undefined;
    const liseré = st === "closed" || st === "cancelled" ? undefined : st === "pending" ? (imminent || dayOver ? ORANGE : BUY) : GAIN;

    /** Une ligne secondaire de la colonne du milieu : 11 px, grise. */
    const sous = (contenu: React.ReactNode, couleur = DIM, haut = 3) => (
      <span style={{ display: "block", fontSize: 11, marginTop: haut, color: couleur }}>{contenu}</span>
    );

    /* La colonne de droite : l'état, sa jauge, et le geste. */
    const droite: React.ReactNode[] = [];
    if (st === "proposed") {
      droite.push(<span key="e">{etiquette("● À POSER", GAIN, "#000", true)}</span>);
      droite.push(<span key="j">{jauge(d ? 100 - (d.ticks / MARGE_TICKS) * 70 : 30, GAIN)}</span>);
    } else if (st === "pending") {
      if (dayOver) droite.push(<span key="e">{etiquette("RETIRER MAINTENANT", LOSS, "#FFF")}</span>);
      else if (imminent) {
        droite.push(<span key="e">{etiquette("● IMMINENT", ORANGE, "#000", true)}</span>);
        droite.push(<span key="j">{jauge(95, ORANGE)}</span>);
      } else if (d) droite.push(<span key="j">{jauge(100 - d.ticks, BUY)}</span>);
    } else if (tenu && v.exit) {
      droite.push(
        <span key="r" style={{ fontWeight: 700, fontSize: 13, color: v.exit.color }}>
          {v.exit.left}
        </span>
      );
      droite.push(<span key="j">{jauge(v.exit.pct, v.exit.barColor)}</span>);
      droite.push(
        <button key="b" type="button" onClick={() => setClosing(o.id)} style={{ ...btn(ORANGE), fontSize: 11.5, padding: "5px 12px" }}>
          SORTI…
        </button>
      );
    } else if (st === "closed" && o.pnl !== null) {
      droite.push(
        <span key="p" style={{ fontWeight: 700, fontSize: 13, color: o.pnl >= 0 ? GAIN : LOSS }}>
          {money(o.pnl)}
        </span>
      );
    }

    return (
      <div key={o.id}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "40px minmax(0, 1fr) 124px",
            gap: 10,
            alignItems: "start",
            padding: "9px 10px",
            borderBottom: "1px solid #141414",
            fontSize: 12.5,
            background: fond,
            boxShadow: liseré ? `inset 3px 0 0 ${liseré}` : undefined,
            opacity: st === "closed" || st === "cancelled" ? 0.7 : 1,
          }}
        >
          <span style={{ color: TXT, fontWeight: 700, fontSize: 13.5, paddingTop: 1 }}>{o.symbol}</span>
          <span style={{ minWidth: 0 }}>
            <span>
              {etiquette(sideText(o.side), o.side === "Long" ? BUY : SELL)}
              <span style={{ color: TXT, fontWeight: 700, marginLeft: 6 }}>{px(o.entry, o.symbol)}</span>
              {d && (
                <span style={{ marginLeft: 8, fontWeight: 700, fontSize: 14, color: imminent ? ORANGE : st === "proposed" ? GAIN : DIM }}>à {d.ticks} tk</span>
              )}
              {pnlTk !== null && (
                <span style={{ marginLeft: 8, fontWeight: 700, fontSize: 14, color: pnlTk >= 0 ? GAIN : LOSS }}>
                  {pnlTk >= 0 ? "+" : "−"}
                  {Math.abs(pnlTk)} tk
                </span>
              )}
              {!d && pnlTk === null && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, padding: "1px 6px", ...v.badge[1] }}>{v.badge[0]}</span>}
              {/* La taille, TOUJOURS écrite sur un ordre qu'il doit poser ou
                  qu'il tient.

                  Elle était cachée quand elle valait 2, du temps où 2 était
                  la taille de toutes les paires. Depuis la taille par paire
                  du 04.12.2026 — 6N 4 · 6C 4 · ZS 3 · le reste 2 — un blanc
                  ne veut plus dire « deux » : il ne dit rien, et le nombre de
                  lots part avec le bracket, donc il se décide à la pose et ne
                  se corrige plus après.

                  Discrète quand c'est la taille du plan ; orange quand la
                  réservation des contrats l'a rabotée, parce que c'est le
                  seul cas où le nombre n'est pas celui qu'il attend. */}
              {(attend || tenu) &&
                (() => {
                  const taille = p ? lotsDuPlan(p, prefs.challenge) : o.lots;
                  const rabote = o.lots < taille;
                  return (
                    <span
                      title={
                        rabote
                          ? `Réduit : la paire vaut ${taille} lots, mais les positions ouvertes et les ordres en attente occupent déjà le reste des ${MAX_CONTRATS} contrats.`
                          : prefs.challenge
                            ? `La taille de cette paire en MODE CHALLENGE, risque porté à ${RISQUE_CHALLENGE} $ par trade.`
                            : "La taille fixe de cette paire dans le plan."
                      }
                      style={{
                        marginLeft: 8,
                        fontSize: 11,
                        fontWeight: 700,
                        padding: "1px 6px",
                        background: rabote ? ORANGE : "#1C1C1C",
                        color: rabote ? "#000" : TXT,
                      }}
                    >
                      {o.lots} {o.lots > 1 ? "LOTS" : "LOT"}
                    </span>
                  );
                })()}
            </span>

            {/* Une position tenue se surveille en distance, pas en prix : SL et
                TP1 en ticks. Un ordre qui attend ne dit rien de tout ça — ses
                prix sont dans le bracket que le bot pose, le trait plus bas
                porte la zone et l'en-tête porte déjà sa distance. */}
            {tenu &&
              p &&
              sous(
                <>
                  <span style={{ color: LOSS }}>SL à {p.sl} tk</span> · <span style={{ color: GAIN }}>TP1 à {Math.round(Math.abs(o.tp1 - o.entry) / p.tick)} tk</span>
                  {v.info ? ` · ${v.info}` : ""}
                </>
              )}

            {tenu && v.exit && sous(
              <>
                SORTIE MAX{" "}
                <b style={{ color: ORANGE, fontSize: 12.5 }}>
                  {ctClock(v.exit.at)} CT · {berClock(v.exit.at)} BER
                </b>
              </>,
              DIM,
              6
            )}

            {/* La couleur du trait à chercher sur la chart, sans la nommer :
                le trait est devant ses yeux, il a juste besoin d'être sûr
                duquel on parle. Le nom reste pour le survol et les lecteurs
                d'écran, qui n'ont pas la couleur. */}
            {trait && TEINTES[trait] && (
              <span style={{ display: "block", marginTop: 5 }}>
                <span
                  title={`Trait ${NOMS[trait]} à ${px(o.level, o.symbol)}`}
                  aria-label={`Trait ${NOMS[trait]} à ${px(o.level, o.symbol)}`}
                  style={{ width: 34, height: 3, background: TEINTES[trait], display: "inline-block", verticalAlign: "middle" }}
                />
              </span>
            )}

            {b && (
              <span style={{ display: "block", fontSize: 11, marginTop: 3, color: b.couleur }}>
                {b.texte}
                {b.renvoi && botOn && (
                  <button type="button" disabled={pending} onClick={() => act(() => resendPlanOrder(o.id))} style={{ ...btn(ORANGE), fontSize: 11, padding: "3px 10px", marginLeft: 8 }}>
                    À REPRENDRE
                  </button>
                )}
                {b.poseMain && (
                  <button type="button" disabled={pending} onClick={() => act(() => markPlanOrderPlaced(o.id))} style={{ ...btn(GAIN), fontSize: 11, padding: "3px 10px", marginLeft: 8 }}>
                    POSÉ À LA MAIN
                  </button>
                )}
                {b.retrait && (
                  <button type="button" disabled={pending} onClick={() => act(() => markPlanOrderPulled(o.id))} style={{ ...btn(GAIN), fontSize: 11, padding: "3px 10px", marginLeft: 8 }}>
                    RETIRÉ
                  </button>
                )}
              </span>
            )}

            {/* La ligne en gras du gabarit : jusqu'à quand, ou pourquoi pas. */}
            {st === "pending" && v.info && (
              <span style={{ display: "block", marginTop: 7, fontSize: 11.5, fontWeight: 700, color: v.infoColor }}>
                {v.infoColor === LOSS ? "⚠" : "✓"} {v.info}
              </span>
            )}
            {st === "proposed" && (
              <span style={{ display: "block", marginTop: 7, fontSize: 11.5, fontWeight: 700, color: GAIN }}>✓ Préparé par le journal, rien n&apos;est envoyé</span>
            )}

            {st === "closed" && (
              <>
                {sous(
                  <>
                    {OUTCOME_TEXT[(o.outcome ?? "TIME") as Outcome]}
                    {o.filledAt ? ` · rempli ${berClock(new Date(o.filledAt).getTime())} BER` : ""}
                  </>
                )}
                {o.tradeId && (
                  <Link href={`/trades/${o.tradeId}`} style={{ display: "block", marginTop: 6, fontSize: 11.5, color: BUY, textDecoration: "none" }}>
                    ✓ Ajouté à tes Trades →
                  </Link>
                )}
              </>
            )}
            {st === "cancelled" && sous(o.cancelReason, ORANGE)}

            {/* Les gestes, dans la colonne du milieu comme sur le gabarit. */}
            {st === "proposed" && (
              <span style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  disabled={pending}
                  title={botOn ? "Le bot le pose à son interrogation suivante" : "Enregistre l'ordre que tu viens de poser dans VolFix"}
                  onClick={() => act(() => confirmPlanOrder(o.id))}
                  style={{ ...btn(o.side === "Long" ? BUY : SELL, true), fontSize: 11.5, padding: "5px 12px" }}
                >
                  {botOn ? "POSER" : "ORDRE POSÉ ✓"}
                </button>
                <button type="button" disabled={pending} onClick={() => act(() => refusePlanOrder(o.id))} style={{ ...btn("#999"), fontSize: 11.5, padding: "5px 12px" }}>
                  IGNORER
                </button>
              </span>
            )}
            {st === "pending" && filling !== o.id && (
              /*
                Trois gestes de même taille : il a été rempli, il n'aurait pas
                dû être là, ou le bot doit le reprendre. Le plus engageant ne
                doit pas être le plus gros bouton.
              */
              <span style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                <button type="button" disabled={pending} onClick={() => setFilling(o.id)} style={{ ...btn(ORANGE, true), fontSize: 11.5, padding: "5px 12px" }}>
                  REMPLI
                </button>
                <button type="button" disabled={pending} onClick={() => act(() => removePlanOrder(o.id))} style={{ ...btn("#999"), fontSize: 11.5, padding: "5px 12px" }}>
                  ANNULER
                </button>
                {botOn && (
                  <button type="button" disabled={pending} title="Le bot le reprend à son interrogation suivante" onClick={() => act(() => resendPlanOrder(o.id))} style={{ ...btn(BUY), fontSize: 11.5, padding: "5px 12px" }}>
                    REPRENDRE
                  </button>
                )}
              </span>
            )}
            {st === "filled" && v.exit && (
              <span style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                <button type="button" disabled={pending} onClick={() => act(() => unfillPlanOrder(o.id))} style={{ ...btn("#999"), fontSize: 11.5, padding: "5px 12px" }}>
                  PAS REMPLI
                </button>
              </span>
            )}
            {st === "cancelled" && filling !== o.id && (
              <span style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                {/*
                  Un ordre annulé qui a quand même été rempli : annulé ici,
                  tradé dans VolFix. Sans ce chemin le journal ne pouvait plus
                  rien apprendre du trade — la paire restait ouverte pour la
                  journée, la sortie à 4 h n'était pas surveillée et le
                  résultat n'allait pas dans les Trades. C'est arrivé sur ZW le
                  02.12.2026, et il n'y avait aucun bouton pour le dire.
                */}
                <button
                  type="button"
                  disabled={pending}
                  title="Tu l'as annulé ici, mais il a été rempli dans VolFix : donne l'heure et le journal reprend la main."
                  onClick={() => setFilling(o.id)}
                  style={{ ...btn(ORANGE, true), fontSize: 11.5, padding: "5px 12px" }}
                >
                  REMPLI QUAND MÊME
                </button>
                <button type="button" disabled={pending} onClick={() => act(() => removePlanOrder(o.id))} style={{ ...btn("#999"), fontSize: 11.5, padding: "5px 12px" }}>
                  RETIRER
                </button>
              </span>
            )}
          </span>
          <span style={{ display: "flex", flexDirection: "column", gap: 5, alignItems: "flex-end", textAlign: "right" }}>{droite}</span>
        </div>

        {/* Sous la rangée : les deux saisies que le gabarit ne montre pas. */}
        {(st === "pending" || st === "cancelled") && filling === o.id && (
          <div style={{ padding: 10, background: "#0D0D0D", borderBottom: "1px solid #141414" }}>
            <div style={{ fontSize: 11, color: ORANGE, fontWeight: 700, marginBottom: 8 }}>À QUELLE HEURE, ET COMBIEN DE LOTS ?</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="time"
                aria-label="Heure de remplissage (Berlin)"
                value={draft(o.id).time ?? ""}
                onChange={(e) => setDraft(o.id, { time: e.target.value })}
                style={{ ...input, flex: 1, fontSize: 14, padding: 8 }}
              />
              {/* Le journal décide la taille à la pose, mais c'est le template
                  VolFix qui exécute : tant que le bot ne lit pas le champ du
                  signal, il pose la sienne. Corrigée ici, le résultat
                  enregistré reste celui du trade réel. */}
              <input
                type="number"
                min={1}
                max={MAX_CONTRATS}
                step={1}
                aria-label="Lots réellement remplis"
                placeholder={String(o.lots)}
                value={draft(o.id).lots ?? ""}
                onChange={(e) => setDraft(o.id, { lots: e.target.value })}
                style={{ ...input, width: 64, fontSize: 14, padding: 8 }}
              />
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  fillOrder(o);
                  setFilling(null);
                }}
                style={{ ...btn(ORANGE, true), fontSize: 11.5, padding: "5px 12px" }}
              >
                OK
              </button>
            </div>
            <div style={{ color: DIM, fontSize: 10, marginTop: 4 }}>Heure de Berlin · vide = maintenant</div>
            <button type="button" onClick={() => setFilling(null)} style={{ ...btn("#999"), marginTop: 8, fontSize: 11.5, padding: "5px 12px" }}>
              RETOUR
            </button>
          </div>
        )}

        {st === "closing" && p && (
          <div style={{ padding: 10, background: "#0D0D0D", borderBottom: "1px solid #141414" }}>
            <div style={{ fontSize: 11, color: ORANGE, fontWeight: 700, marginBottom: 8 }}>COMMENT S&apos;EST TERMINÉ LE TRADE ?</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {outcomeButtons(p).map(([k, label, c]) => (
                <button
                  key={k}
                  type="button"
                  disabled={pending}
                  onClick={() => act(() => closePlanOrder(o.id, k, 0).then(() => setClosing(null)))}
                  style={{ ...btn(c), display: "flex", justifyContent: "space-between", padding: "10px 12px", fontSize: 13 }}
                >
                  <span>{label}</span>
                  <span>{money(pnlOf(p, k))}</span>
                </button>
              ))}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 11, color: "#A8A8A8" }}>
              <span style={{ flex: 1 }}>TP1 + TRAIL, RUNNER +</span>
              <input type="number" aria-label="Ticks du runner" value={draft(o.id).trail ?? ""} onChange={(e) => setDraft(o.id, { trail: e.target.value })} style={{ ...input, width: 60, fontSize: 14, padding: 7 }} />
              <button type="button" disabled={pending} onClick={() => act(() => closePlanOrder(o.id, "TRAIL", Number(draft(o.id).trail) || 0).then(() => setClosing(null)))} style={{ ...btn(GAIN), fontSize: 12, padding: "8px 12px" }}>
                OK
              </button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 11, color: "#A8A8A8" }}>
              <span style={{ flex: 1 }}>DURÉE MAX / AUTRE ($)</span>
              <input type="number" aria-label="P&L en dollars" value={draft(o.id).other ?? ""} onChange={(e) => setDraft(o.id, { other: e.target.value })} style={{ ...input, width: 60, fontSize: 14, padding: 7 }} />
              <button type="button" disabled={pending} onClick={() => act(() => closePlanOrder(o.id, "TIME", Number(draft(o.id).other) || 0).then(() => setClosing(null)))} style={{ ...btn("#E6E6E6"), fontSize: 12, padding: "8px 12px" }}>
                OK
              </button>
            </div>
            <button type="button" onClick={() => setClosing(null)} style={{ ...btn("#999"), width: "100%", marginTop: 8, padding: 7 }}>
              RETOUR
            </button>
          </div>
        )}
      </div>
    );
  };

  const orderView = (o: PlanOrderRow, st: string) => {
    const BADGE: Record<string, [string, React.CSSProperties]> = {
      pending: ["POSÉ", { border: `1px solid ${BUY}`, color: BUY }],
      proposed: ["À CONFIRMER", { background: ORANGE, color: "#000" }],
      filled: ["REMPLI", { background: GAIN, color: "#000" }],
      closing: ["SORTIE", { background: ORANGE, color: "#000" }],
      closed: ["CLOS", { border: "1px solid #666", color: "#AAA" }],
      cancelled: ["ANNULÉ", { border: `1px solid ${ORANGE}`, color: ORANGE }],
    };
    let info = "";
    let infoColor = "#A8A8A8";
    let exit: { at: number; left: string; color: string; pct: number; barColor: string; note: string } | null = null;
    if (st === "pending") {
      const pl = pullOf(o);
      if (dayOver) [info, infoColor] = ["Journée finie : retire cet ordre", LOSS];
      else if (pl && !pl.next) [info, infoColor] = [`à retirer à ${ctClock(pl.at)} CT · ${berClock(pl.at)} BER (${pl.why})`, ORANGE];
      else if (pl) [info, infoColor] = [`fenêtre à partir de ${ctClock(pl.at)} CT · ${berClock(pl.at)} BER`, ORANGE];
      else [info, infoColor] = ["hors fenêtre : ne pas laisser posé", LOSS];
    } else if ((st === "filled" || st === "closing") && o.filledAt) {
      const f = new Date(o.filledAt).getTime();
      info = `rempli ${berClock(f)} BER · ${ctClock(f)} CT`;
      const at = exitAt(f);
      const left = Math.round((at - now) / 60000);
      exit = {
        at,
        left: left <= 0 ? "SORS MAINTENANT" : `RESTE ${Math.floor(left / 60)}h${String(left % 60).padStart(2, "0")}`,
        color: left <= 15 ? LOSS : left <= 60 ? ORANGE : GAIN,
        pct: Math.max(0, Math.min(100, ((now - f) / Math.max(1, at - f)) * 100)),
        barColor: left <= 15 ? LOSS : ORANGE,
        note: f + 4 * 3600000 > at ? "Plafonné à 16:00 CT : tout est clôturé à cette heure." : "Notification 15 min avant, puis à l'heure de sortie.",
      };
    } else if (st === "closed" && o.pnl !== null) [info, infoColor] = [money(o.pnl), o.pnl >= 0 ? GAIN : LOSS];
    return { badge: BADGE[st], info, infoColor, exit };
  };
  const outcomeButtons = (p: PairPlan) =>
    [
      ["SL", "STOP", LOSS],
      // Le stop remonté à l'entrée et le prix revenu le chercher : la sortie
      // qui ne coûte rien et ne rapporte rien.
      ["BE", "BREAK EVEN", DIM],
      ["TP1", "TP1 + ENTRÉE", GAIN],
      ...(p.tp2 ? [["TP2", "TP1 + TP2", GAIN]] : []),
    ] as [Outcome, string, string][];
  const fillOrder = (o: PlanOrderRow) => {
    // L'horloge de la page plutôt que Date.now() : elle bat à la minute, c'est
    // la précision d'une heure de remplissage, et elle reste pure au rendu.
    const t = draft(o.id).time ? berlinToday(draft(o.id).time!, now) : now;
    // La taille réellement remplie : le journal la décide à la pose, mais c'est
    // le template VolFix qui exécute. Corrigée ici, elle reste vraie.
    const lots = Number(draft(o.id).lots);
    act(() => fillPlanOrder(o.id, new Date(t).toISOString(), Number.isFinite(lots) && lots > 0 ? lots : undefined));
  };
  const deviceControls = (
    <>
      {sup === "server" && <span style={{ color: DIM }}>…</span>}
      {sup === "ios-browser" && (
        <span style={{ color: "#CCC", lineHeight: 1.6 }}>
          Sur iPhone : <b>Partager</b> → <b>Sur l&apos;écran d&apos;accueil</b>, ouvre le journal depuis l&apos;icône, puis reviens ici.
        </span>
      )}
      {sup === "none" && <span style={{ color: LOSS }}>Ce navigateur ne reçoit pas de notifications.</span>}
      {sup === "ok" && sub === null && (
        <button type="button" disabled={pending} onClick={enable} style={{ ...btn(ORANGE, true), flex: 1, padding: "8px" }}>
          ACTIVER SUR CET APPAREIL
        </button>
      )}
      {sup === "ok" && sub && (
        <>
          <span style={{ color: GAIN, fontWeight: 700, flex: 1 }}>● ACTIVÉ</span>
          <button type="button" disabled={pending} onClick={() => act(async () => setMsg(testText(await sendTestPush())))} style={btn(ORANGE)}>
            TESTER
          </button>
          <button type="button" disabled={pending} onClick={disable} style={btn("#999")}>
            DÉSACTIVER
          </button>
        </>
      )}
      {msg && <span style={{ color: DIM, width: "100%" }}>{msg}</span>}
      <span style={{ color: DIM, width: "100%", fontSize: 10.5, lineHeight: 1.6 }}>
        SERVEUR : {pushInfo.devices} APPAREIL{pushInfo.devices > 1 ? "S" : ""} ENREGISTRÉ{pushInfo.devices > 1 ? "S" : ""}
        {pushInfo.recent.length > 0 &&
          ` · DERNIERS RAPPELS : ${pushInfo.recent.map((r) => `${berClock(new Date(r.at).getTime())} ${r.key.split("|")[0].toUpperCase()}`).join(", ")}`}
      </span>
    </>
  );

  return (
    <>
    <style>{`.tp-mob{display:none}@media (max-width:760px){.tp-desk{display:none!important}.tp-mob{display:flex!important}}`}</style>
    <div className="tp-desk" style={{ fontSize: 12.5, display: "flex", flexDirection: "column", gap: 8, color: "#E6E6E6" }}>
      {/* ---- Command strip ---- */}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "stretch", background: ORANGE, color: "#000", fontWeight: 700, fontSize: 12 }}>
        <span style={{ padding: "5px 12px", background: "#000", color: ORANGE }}>FLUX</span>
        <span style={{ padding: "5px 12px", borderRight: "1px solid #000" }}>PLAN &lt;GO&gt;</span>
        <span style={{ padding: "5px 12px" }}>TRADING PLAN · {dateLabel}</span>
        <span style={{ padding: "5px 12px", marginLeft: "auto" }}>MODE MANUEL · SANS FLUX DE PRIX</span>
        <span style={{ padding: "5px 12px", background: "#000", color: ORANGE }}>
          CT {ctClock(now)} · BER {berClock(now)}
        </span>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", borderBottom: "1px solid #2E2E2E", fontSize: 12, fontWeight: 700 }}>
        <span style={{ padding: "6px 12px", background: ORANGE, color: "#000" }}>F1 PLAN DU JOUR</span>
        <Link href="/backtesting-databento" style={{ padding: "6px 12px", color: "#CCC", textDecoration: "none", borderRight: "1px solid #1A1A1A" }}>
          <span style={{ color: ORANGE }}>F2</span> BACKTEST
        </Link>
        <span style={{ padding: "6px 12px", marginLeft: "auto", color: DIM, fontWeight: 500 }}>PLAN CALCULÉ À PARTIR DE TES RÈGLES ET DES NEWS</span>
      </div>

      {/* ---- KPIs ---- */}
      <div style={{ border: "1px solid #2E2E2E", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        {kpis.map((k) => (
          <div
            key={k.label}
            onClick={k.ask}
            style={{ padding: "8px 12px", borderRight: "1px solid #2E2E2E", cursor: k.ask ? "pointer" : "default" }}
          >
            <div style={{ color: ORANGE, fontSize: 10.5, fontWeight: 700 }}>{k.label}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: k.color, lineHeight: 1.3 }}>{k.value}</div>
            <div style={{ color: DIM, fontSize: 10.5 }}>{k.sub}</div>
          </div>
        ))}
      </div>


      {/* ---- Two columns: hours, plan and orders; news, checklist and notifications ---- */}
      <div className="term-cols" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.65fr) minmax(0, 1fr)", gap: 8, alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
          {/* Les horaires en tête de colonne : LIVE leur fait face. */}
              <Panel title={`HORAIRES DU JOUR · ${dateLabel.slice(0, 9)}`} right={`FIN DES ORDRES ${hh(last)} CT · ${berClock(hourAt(last)).slice(0, 2)}H BERLIN`}>
                <div style={{ overflowX: "auto" }}>
                  <div style={{ minWidth: 640, padding: "8px 10px 10px" }}>
                    <div style={{ display: "grid", gridTemplateColumns: `52px repeat(${hours.length}, minmax(0, 1fr))`, gap: 3, fontSize: 11 }}>
                      <span style={{ color: DIM }}>CT</span>
                      {hours.map((h) => {
                        const cur = isToday && nowCt.h === h;
                        return (
                          <span key={`c${h}`} style={{ textAlign: "center", fontWeight: 700, color: cur ? "#000" : ORANGE, background: cur ? ORANGE : "none" }}>
                            {hh(h)}
                          </span>
                        );
                      })}
                      <span style={{ color: DIM }}>BERLIN</span>
                      {hours.map((h) => (
                        <span key={`b${h}`} style={{ textAlign: "center", color: DIM }}>
                          {berClock(hourAt(h)).slice(0, 2)}h
                        </span>
                      ))}
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 3, marginTop: 6 }}>
                      {pairs.map((p) => (
                        <div key={p.symbol} style={{ display: "grid", gridTemplateColumns: `52px repeat(${hours.length}, minmax(0, 1fr))`, gap: 3 }}>
                          <span style={{ color: TXT, fontWeight: 700, alignSelf: "center" }}>{p.symbol}</span>
                          {hours.map((h) => {
                            const blocked = h < p.hours[0] || h >= p.hours[1] || p.exclude.includes(h);
                            const hit = blocksFor(p.symbol, blocking).filter((b) => b.at + afterMs(b) > hourAt(h) && b.at - BLACKOUT_MS < hourAt(h + 1));
                            const cur = isToday && nowCt.h === h;
                            const past = isToday && h < nowCt.h;
                            return (
                              <span
                                key={h}
                                title={`${p.symbol} · ${hh(h)} CT / ${berClock(hourAt(h)).slice(0, 2)}h Berlin : ${blocked ? "pas de nouvel ordre" : hit.length ? `ordres permis sauf ${hit.map((b) => `${ctClock(b.at - BLACKOUT_MS)}–${ctClock(b.at + afterMs(b))} (${b.currency} ${b.title})`).join(", ")}` : "ordres permis"}`}
                                style={{
                                  height: 16,
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  fontSize: 10,
                                  fontWeight: 700,
                                  color: LOSS,
                                  background: blocked ? "#161616" : "#123A22",
                                  borderTop: blocked ? "none" : `1px solid ${GAIN}`,
                                  outline: cur ? `1px solid ${ORANGE}` : "none",
                                  outlineOffset: -1,
                                  opacity: past ? 0.45 : 1,
                                }}
                              >
                                {!blocked && hit.length ? "N" : ""}
                              </span>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 18, marginTop: 10, fontSize: 11, color: "#A8A8A8" }}>
                      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ width: 14, height: 10, background: "#123A22", borderTop: `1px solid ${GAIN}` }} />
                        ORDRES PERMIS
                      </span>
                      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ width: 14, height: 10, background: "#161616" }} />
                        PAS DE NOUVEL ORDRE
                      </span>
                      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ color: LOSS, fontWeight: 700 }}>N</span>NEWS 3★ : AUCUN ORDRE 10 MIN AVANT → 10 MIN APRÈS (30 MIN APRÈS UNE NEWS YOY)
                      </span>
                      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ width: 14, height: 10, border: `1px solid ${ORANGE}` }} />
                        HEURE EN COURS
                      </span>
                    </div>
                    <div style={{ marginTop: 10, borderTop: "1px solid #1A1A1A" }}>
                      <button
                        type="button"
                        onClick={() => setWhyOpen((v) => !v)}
                        aria-expanded={whyOpen}
                        style={{ cursor: "pointer", background: "none", border: 0, fontFamily: "inherit", display: "flex", gap: 8, padding: "8px 0 4px", fontSize: 11, fontWeight: 700, color: ORANGE }}
                      >
                        <span>{whyOpen ? "▾" : "▸"}</span>
                        <span>POURQUOI CES HORAIRES</span>
                      </button>
                      {whyOpen && (
                        <div style={{ fontSize: 11.5, lineHeight: 1.7, color: "#A8A8A8", padding: "2px 0 2px 16px" }}>
                          <div style={{ color: DIM, marginBottom: 2 }}>Un trade rempli avant une heure grise se gère jusqu&apos;au bout (SL, TP1, trailing, 4 h max).</div>
                          {pairs
                            .filter((p) => p.why)
                            .map((p) => (
                              <div key={p.symbol}>
                                <span style={{ color: TXT, fontWeight: 700 }}>{p.symbol}</span> · {p.why}
                              </div>
                            ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </Panel>
          <Panel title="PLAN PAR PAIRE · FENÊTRES ET ZONES" right="CLIC = PRIX D'ORDRE PAR ZONE">
            <div style={{ overflowX: "auto" }}>
              <div style={{ minWidth: 760 }}>
                <div style={{ display: "grid", gridTemplateColumns: "48px 140px 1fr 64px 80px 80px", gap: 8, padding: "5px 10px", color: DIM, fontSize: 10.5, borderBottom: "1px solid #2E2E2E" }}>
                  <span>PAIRE</span>
                  <span>STATUT</span>
                  <span>FENÊTRES D&apos;ORDRES (CT)</span>
                  <span style={{ textAlign: "right" }}>STOP</span>
                  <span style={{ textAlign: "right" }}>TP1→TP2</span>
                  <span style={{ textAlign: "right" }}>ZONES</span>
                </div>
                {pairs.map((p) => {
                  const st = statusOf(p.symbol);
                  const on = open === p.symbol;
                  const w = windows[p.symbol] ?? [];
                  const stStyle: React.CSSProperties =
                    st.kind === "pause"
                      ? { border: `1px solid ${ORANGE}`, color: ORANGE }
                      : st.kind === "done"
                        ? { border: "1px solid #444", color: "#777" }
                        : { background: st.kind === "soon" ? ORANGE : GAIN, color: "#000" };
                  return (
                    <div key={p.symbol} style={{ borderBottom: "1px solid #1A1A1A" }}>
                      <button
                        type="button"
                        onClick={() => setOpen(on ? null : p.symbol)}
                        aria-expanded={on}
                        className="term-row"
                        style={{
                          cursor: "pointer",
                          display: "grid",
                          gridTemplateColumns: "48px 140px 1fr 64px 80px 80px",
                          gap: 8,
                          alignItems: "center",
                          width: "100%",
                          textAlign: "left",
                          padding: "5px 10px",
                          border: 0,
                          fontFamily: "inherit",
                          fontSize: "inherit",
                          color: "inherit",
                          background: on ? "#1F1608" : "transparent",
                          boxShadow: on ? `inset 3px 0 0 ${ORANGE}` : "none",
                          opacity: st.kind === "done" ? 0.6 : 1,
                        }}
                      >
                        <span style={{ color: TXT, fontWeight: 700 }}>
                          {on ? "▾" : "▸"} {p.symbol}
                        </span>
                        <span>
                          <span style={{ fontSize: 11, fontWeight: 700, padding: "1px 6px", ...stStyle }}>{st.text}</span>
                        </span>
                        <span>{w.length ? w.map(([a, b]) => `${ctClock(a)}–${ctClock(b)}`).join(" · ") : "aucune"}</span>
                        <span style={{ textAlign: "right", color: LOSS }}>{p.sl} TK</span>
                        <span style={{ textAlign: "right", color: GAIN }}>
                          {p.tp1}→{p.tp2 ?? "trail"}
                        </span>
                        <span style={{ textAlign: "right", color: DIM }}>{p.levels.length}</span>
                      </button>
                      {/*
                        Ni la distance au marché, ni le bouton qui en découlait.
                        LIVE donne les deux, et les tient à jour ; PAIRES est le
                        plan, qu'on lit. Deux endroits qui affichent le même
                        chiffre, un seul rafraîchi, et c'est l'autre qu'on finit
                        par croire — et deux endroits qui posent un ordre, c'est
                        deux jeux de règles à garder d'accord.
                      */}
                      {on && (
                        <div style={{ padding: "2px 10px 10px 50px" }}>
                          {/*
                            Les zones de la paire, et la couleur du trait à
                            tracer pour chacune. Rien d'autre : les prix
                            d'entrée, de stop et d'objectif se calculent du
                            niveau et du réglage de la paire, et c'est LIVE qui
                            les montre sur l'ordre dont c'est le tour. Les lire
                            ici en quarante lignes ne servait qu'à les chercher.
                          */}
                          <div style={{ display: "grid", gridTemplateColumns: "22px 1fr", gap: 10, padding: "5px 0", color: DIM, fontSize: 10.5, borderBottom: "1px solid #2E2E2E" }}>
                            <span>TRAIT</span>
                            <span>ZONE</span>
                          </div>
                          {p.levels.map((L) => {
                            // La séance a ouvert dessus : écartée pour la
                            // journée, et la pose automatique l'ignore déjà.
                            const { ecartee, enAttente, proche, couleur, note } = etatZone(p, L);
                            /*
                              La couleur du trait à tracer sur la chart pour ce
                              niveau. Attachée au niveau et pas à l'ordre : un
                              ordre posé tout seul part dans les vingt secondes,
                              et un trait qu'on découvrirait à ce moment-là
                              serait tracé trop tard. Le trait vit sur la chart,
                              le niveau aussi.
                            */
                            const c = couleurDuNiveau(p.levels, L, couleurs[p.symbol]);
                            return (
                              <div
                                key={L}
                                style={{
                                  display: "grid",
                                  gridTemplateColumns: "22px 1fr",
                                  gap: 10,
                                  alignItems: "start",
                                  padding: "4px 0",
                                  opacity: ecartee ? 0.4 : enAttente ? 0.75 : 1,
                                  // La ligne entière passe au vert quand le
                                  // marché est à portée : c'est ce qu'on
                                  // cherche en parcourant la liste.
                                  background: proche && couleur === GAIN ? "#0C1A10" : undefined,
                                  boxShadow: proche && couleur === GAIN ? `inset 3px 0 0 ${GAIN}` : undefined,
                                }}
                              >
                                <button
                                  type="button"
                                  disabled={pending}
                                  onClick={() => act(() => setLevelColor(p.symbol, L, couleurSuivante(c)))}
                                  title={`Trait ${NOMS[c]} — clique pour passer en ${NOMS[couleurSuivante(c)]}`}
                                  aria-label={`Couleur de la zone ${px(L, p.symbol)} : ${NOMS[c]}. Cliquer pour ${NOMS[couleurSuivante(c)]}.`}
                                  style={{ height: 17, padding: 0, border: "none", background: "transparent", cursor: pending ? "default" : "pointer", display: "flex", alignItems: "center" }}
                                >
                                  <span style={{ width: "100%", height: 3, background: TEINTES[c] }} />
                                </button>
                                {/*
                                  Le prix prend la couleur de son état, et la
                                  raison tient la ligne du dessous : vert quand
                                  le marché est à portée, orange quand la zone
                                  attend de se réarmer, gris barré quand la
                                  journée l'a écartée. La couleur se voit en
                                  parcourant la liste, le texte dit pourquoi.
                                */}
                                <span style={{ minWidth: 0 }}>
                                  <span style={{ color: ecartee ? DIM : enAttente ? ORANGE : proche ? couleur : TXT, fontWeight: 700, textDecoration: ecartee ? "line-through" : undefined }}>
                                    {px(L, p.symbol)}
                                  </span>
                                  {note && <span style={{ display: "block", color: couleur, fontSize: 10.5, marginTop: 1 }}>{note}</span>}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </Panel>

        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
          {/* Le résumé d'abord, les news dessous : ce qu'il faut faire,
              puis ce qui peut l'empêcher. */}
        <Panel title="◆ LIVE · OÙ EST LE MARCHÉ" right={enTeteLive} style={{ borderColor: "#4A3410" }}>
          {listeStatuts(false)}
        </Panel>
          <Panel title="NEWS DU JOUR" right={<StarFilter stars={stars} toggle={toggleStars} />} style={{ borderColor: "#4A3410" }}>
            <div style={{ display: "grid", gridTemplateColumns: "44px 44px 36px 1fr 36px", gap: 8, padding: "5px 10px", color: DIM, fontSize: 10.5, borderBottom: "1px solid #2E2E2E" }}>
              <span>CT</span>
              <span>BER</span>
              <span>DEV</span>
              <span>ÉVÉNEMENT</span>
              <span>IMP</span>
            </div>
            <div style={{ maxHeight: 420, overflowY: "auto" }}>
            {!newsOk && <div style={{ padding: "10px", color: DIM }}>Le flux des news n&apos;a pas répondu — il sera relu dans l&apos;heure.</div>}
            {newsOk && relevant.length === 0 && <div style={{ padding: "10px", color: DIM }}>{!stars.two && !stars.three ? "Aucun filtre choisi : active ★★★ ou ★★." : "Aucune news de ces étoiles pour tes paires ce jour-là."}</div>}
            {relevant.map((n, i) => {
              const t = n.at ? new Date(n.at).getTime() : null;
              const block = n.impact === "high" && t !== null;
              const past = t !== null && t < now;
              return (
                <div
                  key={`${n.at}${n.title}${i}`}
                  style={{ borderBottom: "1px solid #141414", color: past ? "#555" : block ? TXT : undefined, background: block && !past ? "#1F0E0E" : undefined, fontWeight: block && !past ? 600 : 400 }}
                >
                  <div style={{ display: "grid", gridTemplateColumns: "44px 44px 36px 1fr 36px", gap: 8, padding: "5px 10px", alignItems: "center" }}>
                    <span>{t ? ctClock(t) : "—"}</span>
                    <span style={{ color: DIM }}>{t ? berClock(t) : "—"}</span>
                    <span style={{ color: past ? "#555" : TXT }}>{n.currency}</span>
                    <span>{n.title}</span>
                    <span style={{ color: block ? LOSS : DIM }}>{block ? "★★★" : "★★"}</span>
                  </div>
                  {block && t !== null && (
                    <div style={{ padding: "0 10px 6px 106px", fontSize: 11, lineHeight: 1.6 }}>
                      <span style={{ background: past ? "#555" : LOSS, color: "#000", fontWeight: 700, padding: "0 6px" }}>NE PAS TRADER : {whoText(n.currency)}</span>
                      <br />
                      <span style={{ color: past ? "#555" : LOSS }}>
                        {ctClock(t - BLACKOUT_MS)}–{ctClock(t + afterMs(n))} CT · {berClock(t - BLACKOUT_MS)}–{berClock(t + afterMs(n))} BER{isBigRelease(n.title) ? " · YOY : 30 MIN APRÈS, LES DEUX STRATÉGIES" : ""}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
            </div>
          </Panel>
        {/* Où en sont les comptes : au-dessus du fil, parce que c'est la
            question qu'il se pose en ouvrant la page, et que le fil se lit
            après coup. */}
        <Panel
          title="COMPTES PROP FIRM"
          right={titreComptes}
        >
          {panneauComptes}
        </Panel>

        <Panel title="FIL DE LA SÉANCE" right={filVu.length ? `${filVu.length} ÉVÉNEMENT${filVu.length > 1 ? "S" : ""}` : "RIEN ENCORE"}>
          {panneauFil}
        </Panel>

          <Panel title="BOT" right={ETIQUETTES_BOT[prefs.botMode].titre}>
            {panneauBot}
          </Panel>

          <Panel title="NOTIFICATIONS" right={sub ? "CET APPAREIL : ACTIVÉ" : "CET APPAREIL : COUPÉ"}>
            <div style={{ padding: "8px 10px 4px", color: DIM, fontSize: 10.5, fontWeight: 700 }}>TYPES</div>
            {PREF_ROWS.map(([k, label, hint]) => (
              <button
                key={k}
                type="button"
                aria-pressed={prefs[k]}
                disabled={pending}
                className="term-row"
                onClick={() => act(() => setPushPrefs({ ...prefs, [k]: !prefs[k] }))}
                style={{ cursor: "pointer", display: "flex", gap: 10, alignItems: "flex-start", width: "100%", textAlign: "left", padding: "6px 10px", border: 0, background: "transparent", fontFamily: "inherit", fontSize: "inherit", color: "inherit" }}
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
                    ...(prefs[k] ? { background: GAIN, color: "#000" } : { border: "1px solid #666" }),
                  }}
                >
                  {prefs[k] ? "✓" : ""}
                </span>
                <span style={{ flex: 1 }}>
                  <span style={{ color: TXT, fontWeight: 600 }}>{label}</span>
                  <span style={{ display: "block", color: DIM, fontSize: 11, marginTop: 2, lineHeight: 1.45 }}>{hint}</span>
                </span>
              </button>
            ))}

            <div style={{ padding: "8px 10px 4px", color: DIM, fontSize: 10.5, fontWeight: 700, borderTop: "1px solid #1A1A1A", marginTop: 4 }}>CET APPAREIL</div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, padding: "2px 10px 10px", fontSize: 11.5 }}>
              {deviceControls}
            </div>

            <div style={{ padding: "6px 10px 2px", color: ORANGE, fontSize: 10.5, fontWeight: 700, borderTop: "1px solid #1A1A1A" }}>PROCHAINES NOTIFICATIONS</div>
            {upcoming.length === 0 && (
              <div style={{ color: DIM, padding: "8px 10px", fontSize: 11.5, lineHeight: 1.5 }}>Rien de prévu pour l&apos;instant. Marque un ordre « rempli » pour lancer le compte à rebours de sortie.</div>
            )}
            {upcoming.map((r, i) => (
              <div key={i} style={{ display: "grid", gridTemplateColumns: "44px 1fr", gap: 8, padding: "5px 10px", borderBottom: "1px solid #141414", fontSize: 12 }}>
                <span style={{ color: TXT, fontWeight: 700 }}>{berClock(r.at)}</span>
                <span style={{ color: r.color }}>{r.text}</span>
              </div>
            ))}
            <div style={{ color: DIM, fontSize: 10, padding: "4px 10px 8px" }}>Heures de Berlin.</div>
          </Panel>
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 18, padding: "4px 12px", borderTop: "1px solid #2E2E2E", color: DIM, fontSize: 11 }}>
        <span>
          <span style={{ color: "#555" }}>○</span> FLUX DATABENTO : PAS ENCORE CONNECTÉ
        </span>
        <span>
          <span style={{ color: newsOk ? GAIN : LOSS }}>●</span> CALENDRIER DES NEWS
        </span>
        <span>
          <span style={{ color: sub ? GAIN : "#555" }}>{sub ? "●" : "○"}</span> NOTIFICATIONS SUR CET APPAREIL
        </span>
        <span style={{ marginLeft: "auto" }}>LES PRIX LIVE, DISTANCES ET ALERTES S&apos;AJOUTERONT AVEC DATABENTO</span>
      </div>
    </div>
      {/* ================= Mobile ================= */}
      <div className="tp-mob" style={{ flexDirection: "column", fontSize: 13, color: "#E6E6E6", margin: "-20px -16px 0" }}>
        <div style={{ position: "sticky", top: 0, zIndex: 5, background: "#000" }}>
          <div style={{ display: "flex", alignItems: "center", background: ORANGE, color: "#000", fontWeight: 700, fontSize: 12 }}>
            <span style={{ padding: "8px 10px", background: "#000", color: ORANGE }}>FLUX</span>
            <span style={{ padding: "8px 10px" }}>PLAN · {dateLabel.slice(0, 9)}</span>
            <span style={{ marginLeft: "auto", padding: "8px 10px", background: "#000", color: ORANGE }}>
              CT {ctClock(now)} · BER {berClock(now)}
            </span>
          </div>
          <nav aria-label="Aller à" style={{ display: "flex", background: "#0A0A0A", borderBottom: "1px solid #2E2E2E" }}>
            {(
              [
                ["tp-plan", "PLAN", 0],
                ["tp-ordres", "ORDRES", posed.length + live.length],
                ["tp-jour", "JOUR", 0],
                ["tp-notifs", "NOTIFS", 0],
              ] as [string, string, number][]
            ).map(([id, label, n]) => (
              <a key={id} href={`#${id}`} style={{ flex: 1, display: "flex", justifyContent: "center", alignItems: "center", gap: 4, padding: "9px 0", fontSize: 11, fontWeight: 700, color: "#CCC", textDecoration: "none" }}>
                {label}
                {n > 0 && <span style={{ fontSize: 10, background: ORANGE, color: "#000", padding: "0 5px", borderRadius: 8 }}>{n}</span>}
              </a>
            ))}
          </nav>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", borderBottom: "1px solid #2E2E2E" }}>
          {kpis.map((k) => (
            <div
              key={k.label}
              onClick={k.ask}
              style={{ padding: "8px 12px", borderRight: "1px solid #1A1A1A", borderBottom: "1px solid #1A1A1A", cursor: k.ask ? "pointer" : "default" }}
            >
              <div style={{ color: ORANGE, fontSize: 10, fontWeight: 700 }}>{k.label}</div>
              <div style={{ fontSize: 18, fontWeight: 700, color: k.color, lineHeight: 1.3 }}>{k.value}</div>
              <div style={{ color: DIM, fontSize: 9.5 }}>{k.sub}</div>
            </div>
          ))}
        </div>

        {alerts.map((a) => (
          <div key={a.text} style={{ padding: "7px 10px", fontWeight: 700, fontSize: 12, borderBottom: "1px solid #2E2E2E", background: a.red ? "#3A0D0D" : "#1F1608", color: a.red ? "#FF6B6B" : ORANGE }}>
            {a.text}
          </div>
        ))}

        {/* ---- PLAN ---- */}
        <div id="tp-plan" style={{ scrollMarginTop: 72, marginBottom: 14 }}>
          <section style={{ borderTop: "1px solid #4A3410", borderBottom: "1px solid #4A3410" }}>
            <button
              type="button"
              onClick={() => setSummaryOpen((v) => !v)}
              aria-expanded={summaryOpen}
              style={{ cursor: "pointer", width: "100%", textAlign: "left", border: 0, padding: "8px 12px", background: "#1F1608", color: ORANGE, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  {summaryOpen ? "▾" : "▸"} ◆ LIVE · OÙ EST LE MARCHÉ
                </span>
                <span style={{ color: DIM, fontWeight: 500 }}>{enTeteLive}</span>
              </span>
            </button>
            {summaryOpen && listeStatuts(true)}
          </section>

          <MobileHead title="PAIRES" right="TOUCHE UN PRIX = ORDRE">
          {pairs.map((p) => {
            const st = statusOf(p.symbol);
            const on = open === p.symbol;
            const w = windows[p.symbol] ?? [];
            const stStyle: React.CSSProperties =
              st.kind === "pause" ? { border: `1px solid ${ORANGE}`, color: ORANGE } : st.kind === "done" ? { border: "1px solid #444", color: "#777" } : { background: st.kind === "soon" ? ORANGE : GAIN, color: "#000" };
            return (
              <section key={p.symbol} style={{ borderBottom: "1px solid #1A1A1A", background: on ? "#1F1608" : "transparent", boxShadow: on ? `inset 3px 0 0 ${ORANGE}` : "none", opacity: st.kind === "done" ? 0.6 : 1 }}>
                <button
                  type="button"
                  onClick={() => setOpen(on ? null : p.symbol)}
                  aria-expanded={on}
                  style={{ cursor: "pointer", width: "100%", textAlign: "left", border: 0, background: "transparent", color: "inherit", fontFamily: "inherit", padding: "11px 12px" }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ color: TXT, fontWeight: 700, fontSize: 15 }}>
                      {on ? "▾" : "▸"} {p.symbol}
                    </span>
                    <span style={{ fontSize: 11, fontWeight: 700, padding: "1px 6px", ...stStyle }}>{st.text}</span>
                    <span style={{ marginLeft: "auto", fontSize: 11, color: DIM }}>
                      SL {p.sl} TK · {p.tp1}→{p.tp2 ?? "trail"}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: "#A8A8A8", marginTop: 4 }}>{w.length ? `${w.map(([a, b]) => `${ctClock(a)}–${ctClock(b)}`).join(" · ")} CT` : "aucune fenêtre"}</div>
                  {/* Rien sur le marché ici non plus : PAIRES se lit, LIVE agit. */}
                </button>
                {on && (
                  <div style={{ padding: "0 12px 12px", display: "flex", flexDirection: "column", gap: 2 }}>
                    {/* Les zones et la couleur de leur trait, comme sur le
                        bureau : les prix d'entrée, de stop et d'objectif se
                        lisent dans LIVE, sur l'ordre dont c'est le tour. */}
                    {p.levels.map((L) => {
                      // Les mêmes deux états que dans le tableau large : écartée
                      // pour la journée par l'ouverture, ou en attente d'un
                      // éloignement. Les montrer ici aussi, parce que c'est ce
                      // rendu-là qu'on lit sur le téléphone.
                      const { ecartee, enAttente, proche, couleur, note } = etatZone(p, L);
                      const c = couleurDuNiveau(p.levels, L, couleurs[p.symbol]);
                      return (
                        <div
                          key={L}
                          style={{
                            opacity: ecartee ? 0.4 : enAttente ? 0.75 : 1,
                            background: proche && couleur === GAIN ? "#0C1A10" : undefined,
                            boxShadow: proche && couleur === GAIN ? `inset 3px 0 0 ${GAIN}` : undefined,
                            padding: "6px 6px",
                            borderBottom: "1px solid #141414",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                            {/* Le trait se change ici : il appartient au niveau,
                                pas à l'ordre, et doit être tracé avant. */}
                            <button
                              type="button"
                              disabled={pending}
                              onClick={() => act(() => setLevelColor(p.symbol, L, couleurSuivante(c)))}
                              aria-label={`Couleur de la zone ${px(L, p.symbol)} : ${NOMS[c]}. Toucher pour ${NOMS[couleurSuivante(c)]}.`}
                              style={{ width: 26, height: 20, flexShrink: 0, padding: 0, border: "none", background: "transparent", cursor: pending ? "default" : "pointer", display: "flex", alignItems: "center" }}
                            >
                              <span style={{ width: "100%", height: 3, background: TEINTES[c] }} />
                            </button>
                            <span style={{ minWidth: 0 }}>
                              <span style={{ fontSize: 13, fontWeight: 700, color: ecartee ? DIM : enAttente ? ORANGE : proche ? couleur : TXT, textDecoration: ecartee ? "line-through" : undefined }}>
                                {px(L, p.symbol)}
                              </span>
                              {note && <span style={{ display: "block", color: couleur, fontSize: 10.5, marginTop: 1, lineHeight: 1.4 }}>{note}</span>}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
          </MobileHead>
        </div>

        {/* ---- ORDRES ---- */}
        <div id="tp-ordres" style={{ scrollMarginTop: 72, marginBottom: 14 }}>
          <MobileHead title="NEWS DU JOUR" right={<StarFilter stars={stars} toggle={toggleStars} />}>
          {!newsOk && <div style={{ padding: "10px 12px", color: DIM }}>Le flux des news n&apos;a pas répondu — il sera relu dans l&apos;heure.</div>}
          {newsOk && relevant.length === 0 && <div style={{ padding: "10px 12px", color: DIM }}>{!stars.two && !stars.three ? "Aucun filtre choisi : active ★★★ ou ★★." : "Aucune news de ces étoiles pour tes paires ce jour-là."}</div>}
          {relevant.map((n, i) => {
            const t = n.at ? new Date(n.at).getTime() : null;
            const block = n.impact === "high" && t !== null;
            const past = t !== null && t < now;
            return (
              <div key={`m${n.at}${n.title}${i}`} style={{ padding: "8px 12px", borderBottom: "1px solid #141414", color: past ? "#555" : block ? TXT : undefined, background: block && !past ? "#1F0E0E" : undefined, fontWeight: block && !past ? 600 : 400 }}>
                <div style={{ display: "flex", gap: 10, alignItems: "baseline" }}>
                  <span style={{ fontWeight: 700 }}>{t ? berClock(t) : "—"}</span>
                  <span style={{ color: DIM, fontSize: 11 }}>{t ? `${ctClock(t)} CT` : ""}</span>
                  <span style={{ color: past ? "#555" : TXT }}>{n.currency}</span>
                  <span style={{ marginLeft: "auto", color: block ? LOSS : DIM }}>{block ? "★★★" : "★★"}</span>
                </div>
                <div style={{ marginTop: 2 }}>{n.title}</div>
                {block && t !== null && (
                  <div style={{ fontSize: 10.5, marginTop: 4 }}>
                    <span style={{ background: past ? "#555" : LOSS, color: "#000", fontWeight: 700, padding: "0 5px" }}>NE PAS TRADER : {whoText(n.currency)}</span>{" "}
                    <span style={{ color: past ? "#555" : LOSS }}>
                      {berClock(t - BLACKOUT_MS)}–{berClock(t + afterMs(n))} BER{isBigRelease(n.title) ? " · YOY 30 MIN" : ""}
                    </span>
                  </div>
                )}
              </div>
            );
          })}

          </MobileHead>
          <MobileHead title="COMPTES PROP FIRM" right={titreComptes}>
            {panneauComptes}
          </MobileHead>
          <MobileHead title="FIL DE LA SÉANCE" right={filVu.length ? `${filVu.length} ÉVÉNEMENT${filVu.length > 1 ? "S" : ""}` : "RIEN ENCORE"}>
          {panneauFil}
          </MobileHead>
        </div>

        {/* ---- JOUR ---- */}
        <div id="tp-jour" style={{ scrollMarginTop: 72, marginBottom: 14 }}>
          <MobileHead title="HORAIRES" right="1 LIGNE = 1 HEURE · ORANGE = MAINTENANT">
          <div style={{ padding: "8px 12px" }}>
            <div style={{ display: "grid", gridTemplateColumns: `62px repeat(${pairs.length}, minmax(0, 1fr))`, gap: 3, fontSize: 12, position: "sticky", top: 72, background: "#000", padding: "4px 0", zIndex: 2 }}>
              <span style={{ color: DIM, fontSize: 10, alignSelf: "end" }}>CT · BER</span>
              {pairs.map((p) => (
                <span key={p.symbol} style={{ textAlign: "center", color: TXT, fontWeight: 700 }}>
                  {p.symbol}
                </span>
              ))}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              {hours.map((h) => {
                const cur = isToday && nowCt.h === h;
                const past = isToday && h < nowCt.h;
                return (
                  <div key={h} style={{ display: "grid", gridTemplateColumns: `62px repeat(${pairs.length}, minmax(0, 1fr))`, gap: 3 }}>
                    <span style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 4, paddingLeft: 4, ...(cur ? { background: ORANGE, color: "#000" } : { color: ORANGE }) }}>
                      <span style={{ fontWeight: 700 }}>{hh(h)}</span> <span style={{ color: cur ? "#000" : DIM }}>{berClock(hourAt(h)).slice(0, 2)}h</span>
                    </span>
                    {pairs.map((p) => {
                      const blocked = h < p.hours[0] || h >= p.hours[1] || p.exclude.includes(h);
                      const hit = blocksFor(p.symbol, blocking).filter((b) => b.at + afterMs(b) > hourAt(h) && b.at - BLACKOUT_MS < hourAt(h + 1));
                      return (
                        <span
                          key={p.symbol}
                          style={{
                            height: 28,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: 13,
                            fontWeight: 700,
                            color: LOSS,
                            background: blocked ? "#161616" : "#123A22",
                            borderTop: blocked ? "none" : `1px solid ${GAIN}`,
                            outline: cur ? `1px solid ${ORANGE}` : "none",
                            outlineOffset: -1,
                            opacity: past ? 0.45 : 1,
                          }}
                        >
                          {!blocked && hit.length ? "N" : ""}
                        </span>
                      );
                    })}
                  </div>
                );
              })}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 8, fontSize: 10, color: "#A8A8A8" }}>
              <span>
                <span style={{ display: "inline-block", width: 10, height: 8, background: "#123A22", borderTop: `1px solid ${GAIN}` }} /> PERMIS
              </span>
              <span>
                <span style={{ display: "inline-block", width: 10, height: 8, background: "#161616" }} /> PAS D&apos;ORDRE
              </span>
              <span>
                <span style={{ color: LOSS, fontWeight: 700 }}>N</span> NEWS 3★
              </span>
            </div>
            <button
              type="button"
              onClick={() => setWhyOpen((v) => !v)}
              aria-expanded={whyOpen}
              style={{ cursor: "pointer", border: 0, background: "transparent", fontFamily: "inherit", padding: "10px 0 4px", fontSize: 11, fontWeight: 700, color: ORANGE }}
            >
              {whyOpen ? "▾" : "▸"} POURQUOI CES HORAIRES
            </button>
            {whyOpen && (
              <div style={{ fontSize: 11, lineHeight: 1.6, color: "#A8A8A8" }}>
                <div style={{ color: DIM, marginBottom: 2 }}>Un trade rempli avant une heure grise se gère jusqu&apos;au bout (SL, TP1, trailing, 4 h max).</div>
                {pairs
                  .filter((p) => p.why)
                  .map((p) => (
                    <div key={p.symbol}>
                      <span style={{ color: TXT, fontWeight: 700 }}>{p.symbol}</span> · {p.why}
                    </div>
                  ))}
              </div>
            )}
          </div>

          </MobileHead>
          <MobileHead title="BOT" right={ETIQUETTES_BOT[prefs.botMode].titre}>
          {panneauBot}
          </MobileHead>
          <MobileHead title="NOTIFICATIONS" right={sub ? "CET APPAREIL : ACTIVÉ" : "CET APPAREIL : COUPÉ"}>
          <div style={{ padding: "10px 12px 4px", color: DIM, fontSize: 10.5, fontWeight: 700 }}>PROCHAINES · HEURES DE BERLIN</div>
          {upcoming.length === 0 && <div style={{ color: DIM, padding: "8px 12px", fontSize: 11.5, lineHeight: 1.5 }}>Rien de prévu pour l&apos;instant. Marque un ordre « rempli » pour lancer le compte à rebours de sortie.</div>}
          {upcoming.map((r, i) => (
            <div key={`m${i}`} style={{ display: "grid", gridTemplateColumns: "46px 1fr", gap: 8, padding: "8px 12px", borderBottom: "1px solid #141414" }}>
              <span style={{ color: TXT, fontWeight: 700 }}>{berClock(r.at)}</span>
              <span style={{ color: r.color }}>{r.text}</span>
            </div>
          ))}
          <div style={{ padding: "14px 12px 4px", color: DIM, fontSize: 10.5, fontWeight: 700 }}>TYPES</div>
          {PREF_ROWS.map(([k, label, hint]) => (
            <button
              key={k}
              type="button"
              aria-pressed={prefs[k]}
              disabled={pending}
              onClick={() => act(() => setPushPrefs({ ...prefs, [k]: !prefs[k] }))}
              style={{ cursor: "pointer", width: "100%", textAlign: "left", border: 0, borderBottom: "1px solid #141414", background: "transparent", color: "inherit", fontFamily: "inherit", display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 12px" }}
            >
              <Box on={prefs[k]} />
              <span style={{ flex: 1 }}>
                <span style={{ color: TXT, fontWeight: 600 }}>{label}</span>
                <span style={{ display: "block", color: DIM, fontSize: 10.5, marginTop: 2, lineHeight: 1.45 }}>{hint}</span>
              </span>
            </button>
          ))}
          <div style={{ padding: "14px 12px 6px", color: DIM, fontSize: 10.5, fontWeight: 700 }}>CET APPAREIL</div>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, padding: "0 12px 12px", fontSize: 12 }}>{deviceControls}</div>
          </MobileHead>
        </div>
      </div>
    </>
  );
}

/** The news list's filter: two switches, the three-star and the two-star releases. */
function StarFilter({ stars, toggle }: { stars: { two: boolean; three: boolean }; toggle: (k: "two" | "three") => void }) {
  const chip = (on: boolean): React.CSSProperties => ({
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: 10,
    fontWeight: 700,
    padding: "1px 7px",
    border: `1px solid ${on ? ORANGE : "#444"}`,
    background: on ? ORANGE : "transparent",
    color: on ? "#000" : "#AAA",
  });
  return (
    <span style={{ display: "inline-flex", gap: 4 }}>
      <button type="button" aria-pressed={stars.three} onClick={() => toggle("three")} style={chip(stars.three)} title="News 3 étoiles">
        ★★★
      </button>
      <button type="button" aria-pressed={stars.two} onClick={() => toggle("two")} style={chip(stars.two)} title="News 2 étoiles">
        ★★
      </button>
    </span>
  );
}

/**
 * Une section du rendu téléphone, repliable comme les panneaux de l'écran
 * large.
 *
 * L'en-tête est le bouton, et ce qui est replié le reste d'une visite à
 * l'autre, par titre. Sur un téléphone ça compte plus qu'ailleurs : la page
 * tient sept sections, et faire défiler celles qu'on ne lit jamais est un
 * prix payé à chaque consultation.
 *
 * `right` reste visible replié : c'est le chiffre qui dit s'il vaut la peine
 * d'ouvrir.
 */
function MobileHead({ title, right, children }: { title: string; right?: React.ReactNode; children?: React.ReactNode }) {
  const [plieRaw, setPlie] = useLocal(`trading-plan-mob-${title}`);
  const plie = plieRaw === "1";
  return (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, background: "#1A1A1A", color: ORANGE, fontWeight: 700, fontSize: 11, letterSpacing: "0.04em", marginTop: 8 }}>
        <button
          type="button"
          onClick={() => setPlie(plie ? "0" : "1")}
          aria-expanded={!plie}
          style={{ flex: 1, minWidth: 0, textAlign: "left", border: 0, cursor: "pointer", padding: "6px 12px", background: "transparent", color: "inherit", fontFamily: "inherit", fontWeight: "inherit", fontSize: "inherit", letterSpacing: "inherit" }}
        >
          <span style={{ color: DIM, marginRight: 6 }}>{plie ? "▸" : "▾"}</span>
          {title}
        </button>
        {right && <span style={{ color: DIM, fontWeight: 500, fontSize: 10, padding: "6px 12px 6px 0" }}>{right}</span>}
      </div>
      {!plie && children}
    </>
  );
}

function Box({ on }: { on: boolean }) {
  return (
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
        ...(on ? { background: GAIN, color: "#000" } : { border: "1px solid #666" }),
      }}
    >
      {on ? "✓" : ""}
    </span>
  );
}
