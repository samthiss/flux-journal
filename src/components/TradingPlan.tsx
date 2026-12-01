"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore, useTransition } from "react";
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
  orderPrices,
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
} from "@/lib/tradingPlan";
import { TEINTES, NOMS, couleurDuNiveau, couleurSuivante, type Choisies, type Couleur } from "@/lib/lineColors";
import { setLevelColor, confirmPlanOrder, refusePlanOrder, addPlanOrder, closePlanOrder, fillPlanOrder, markPlanOrderPulled, removePlanOrder, resendPlanOrder, setPushPrefs, unfillPlanOrder } from "@/lib/actions/planOrders";
import { addPushDevice, pushPublicKey, removePushDevice, sendTestPush } from "@/lib/actions/reminders";

const ORANGE = accentColor;
const GAIN = winColor;
const LOSS = lossColor;
const BUY = "#4FC3F7";
const SELL = "#E879F9";
const DIM = "#8A8A8A";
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
type Prefs = { exit: boolean; news: boolean; pull: boolean; bot: boolean; approche: boolean; autoPose: boolean };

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

const PREF_ROWS: [keyof Prefs, string, string][] = [
  ["exit", "Sortie max", "15 min avant puis à la sortie : 4 h après le remplissage, au plus tard 16:00 CT · 23:00 Berlin."],
  ["news", "News 3★", "15 min avant chaque news 3★ des devises de tes paires, pendant tes heures d'ordres."],
  ["pull", "Retrait d'ordre", "1 min avant chaque blackout, news 3★ ou fin des ordres : retire les ordres posés concernés."],
  ["bot", "Bot d'exécution", "Quand le bot confirme qu'il a passé ou retiré un ordre, avec son prix d'entrée."],
  ["approche", "Approche d'une zone", "Quand le prix arrive à moins d'un stop d'une de tes zones, pendant tes heures d'ordres. Prix gratuit, différé d'environ 10 min."],
];

export default function TradingPlan({
  day,
  serverNow,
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
   * Les zones déjà travaillées hors fenêtre, par paire puis par niveau.
   *
   * `ecart` est l'éloignement en ticks depuis le dernier passage : sous 30, la
   * zone est consommée pour la journée. Absente d'ici, une zone n'a pas été
   * touchée — ou rien n'a pu être relevé, et alors rien n'est écarté.
   */
  touchees: Record<string, Record<string, { ecart: number; at: string }>>;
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
  const ORDRE_VOLFIX = ["ZS", "ZW", "6E", "6B", "6N", "6J", "6C", "ZN"];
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
  const [drafts, setDrafts] = useState<Record<string, { time?: string; trail?: string; other?: string }>>({});
  const draft = (id: string) => drafts[id] ?? {};
  const setDraft = (id: string, patch: { time?: string; trail?: string; other?: string }) => setDrafts((d) => ({ ...d, [id]: { ...d[id], ...patch } }));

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
  const hasOrder = (s: string, level: number, side: string) => orders.some((o) => o.symbol === s && o.side === side && Math.abs(o.level - level) < 1e-9 && o.status !== "cancelled" && o.day === day);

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
   * l'ouverture de 17h et les zones touchées hors fenêtre.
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
    ticks: number;
    /** « 7/30 ticks » quand la zone attend son réarmement. */
    attente: string | null;
    /** « posé 106.46875 » quand un ordre vit déjà. */
    ordre: string | null;
    /** Pourquoi il n'y a rien à en tirer, le cas échéant. */
    dormant: string | null;
  };
  const statuts: Statut[] = pairs.map((p) => {
    const q = quotes[p.symbol];
    const siens = orders.filter((o) => o.day === day && o.symbol === p.symbol);
    const fini = siens.find((o) => o.status === "filled" || o.status === "closed");
    const vivant = siens.find((o) => o.status === "pending" || o.status === "proposed");
    const vide = { p, zone: "", ticks: 0, attente: null, ordre: null, dormant: null };

    if (vivant)
      return { ...vide, rang: 0, zone: px(vivant.level, p.symbol), ordre: `${vivant.status === "proposed" ? "préparé" : "posé"} ${px(vivant.level, p.symbol)}` };
    if (fini) return { ...vide, rang: 4, dormant: "a déjà tradé aujourd'hui" };
    if (!q) return { ...vide, rang: 5, dormant: "aucune cotation" };

    // La zone la plus proche décide : c'est la seule qui puisse donner un
    // ordre dans les heures qui viennent.
    const L = q.niveau;
    const zone = px(L, p.symbol);
    const ticks = Math.abs(q.ticks);
    const usee = touchees[p.symbol]?.[String(L)];

    if (ecarteeParLOuverture(ouvertures[p.symbol], L, p.tick)) return { ...vide, rang: 3, zone, ticks };
    if (consommee(usee?.ecart)) return { ...vide, rang: 1, zone, ticks, attente: `${Math.round(usee!.ecart)}/${REARME_TICKS} ticks` };
    if (q.perimee) return { ...vide, rang: 4, zone, ticks, dormant: `prix figé, à ${ticks} ticks de ${zone}` };
    if (ticks <= p.sl) return { ...vide, rang: ticks <= MARGE_TICKS ? 0 : 1, zone, ticks };
    return { ...vide, rang: 2, zone, ticks };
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

  /** Le seuil sous lequel un ordre posé est sur le point d'être rempli. */
  const IMMINENT_TK = 5;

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
  const etiquette = (texte: string, fond: string, couleur = "#000") => (
    <span style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 6px", background: fond, color: couleur }}>{texte}</span>
  );
  const jauge = (part: number, couleur: string) => (
    <span style={{ display: "inline-block", width: 110, height: 6, background: "#1A1A1A", position: "relative", verticalAlign: "middle" }}>
      <span style={{ position: "absolute", inset: "0 auto 0 0", width: `${Math.max(2, Math.min(100, part))}%`, background: couleur, height: "100%" }} />
    </span>
  );
  const reste = (min: number) => (min <= 0 ? "SORS MAINTENANT" : `RESTE ${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`);

  /**
   * Le panneau LIVE : les positions d'abord, puis ce qui peut être posé, puis
   * ce qui est déjà chez le courtier, puis ce qui ne se fera pas aujourd'hui.
   *
   * L'ordre est celui de l'urgence et il ne change pas, pour qu'on sache où
   * regarder sans lire les titres. Une section sans rien dedans ne s'affiche
   * pas : une page qui montre des rubriques vides apprend à être survolée.
   */
  const listeStatuts = (compact: boolean) => {
    const blocs: React.ReactNode[] = [];

    // ---- En position ----
    const enPosition = live.filter((o) => pairOf(o.symbol));
    if (enPosition.length) {
      blocs.push(section(`EN POSITION · ${enPosition.length} / ${MAX_POSITIONS}`, GAIN));
      for (const o of enPosition) {
        const p = pairOf(o.symbol)!;
        const q = quotes[o.symbol];
        const sens = o.side === "Long" ? 1 : -1;
        const gain = q && !q.perimee ? Math.round(((q.price - o.entry) / p.tick) * sens) : null;
        const f = o.filledAt ? new Date(o.filledAt).getTime() : null;
        const fin = f ? exitAt(f) : null;
        const min = fin ? Math.round((fin - now) / 60000) : null;
        const part = f && fin && fin > f ? ((now - f) / (fin - f)) * 100 : 0;
        blocs.push(
          ligne(
            <>
              <span style={{ color: TXT, fontWeight: 700, fontSize: 13.5 }}>{o.symbol}</span>
              <span>
                <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  {etiquette(sideText(o.side), o.side === "Long" ? BUY : SELL)}
                  <span style={{ color: TXT, fontWeight: 700 }}>{px(o.entry, o.symbol)}</span>
                  {gain !== null && (
                    <span style={{ fontWeight: 700, fontSize: 14, color: gain >= 0 ? GAIN : LOSS }}>
                      {gain >= 0 ? "+" : "−"}
                      {Math.abs(gain)} tk
                    </span>
                  )}
                  {min !== null && (
                    <span style={{ marginLeft: "auto", fontWeight: 700, fontSize: 13, color: min <= 15 ? LOSS : GAIN }}>{reste(min)}</span>
                  )}
                </span>
                <span style={{ display: "block", fontSize: 11, marginTop: 3, color: DIM }}>
                  <span style={{ color: LOSS }}>SL {px(o.sl, o.symbol)}</span> · <span style={{ color: GAIN }}>TP1 {px(o.tp1, o.symbol)}</span>
                  {o.filledAt ? ` · rempli ${ctClock(new Date(o.filledAt).getTime())} CT` : ""}
                </span>
                {fin && (
                  <span style={{ display: "block", fontSize: 11, marginTop: 5, color: DIM }}>
                    SORTIE MAX <b style={{ color: ORANGE, fontSize: 12.5 }}>{ctClock(fin)} CT · {berClock(fin)} BER</b> {jauge(part, ORANGE)}
                  </span>
                )}
              </span>
            </>,
            `pos${o.id}`,
            undefined,
            GAIN
          )
        );
      }
    }

    // ---- À poser maintenant : les zones à portée, et ce que le journal en a fait ----
    const aPoser = statuts.filter((s) => s.rang === 0 && !s.ordre && s.ticks <= MARGE_TICKS);
    const prets = proposes.filter((o) => pairOf(o.symbol));
    if (aPoser.length || prets.length) {
      blocs.push(section(`À POSER MAINTENANT · PRIX À MOINS DE ${MARGE_TICKS} TK`, GAIN));
      blocs.push(
        <div key="avert" style={{ margin: "2px 10px 6px", padding: "6px 8px", border: "1px solid #4A3410", background: "#140F05", color: "#E6C79A", fontSize: 11, lineHeight: 1.45 }}>
          ⚠ Prix différé d&apos;une dizaine de minutes : vérifie le prix réel dans VolFix avant de poser, la zone a peut-être déjà été touchée.
        </div>
      );
      for (const o of prets) {
        const p = pairOf(o.symbol)!;
        const q = quotes[o.symbol];
        const d = q && !q.perimee ? Math.abs(Math.round((o.entry - q.price) / p.tick)) : null;
        blocs.push(
          ligne(
            <>
              <span style={{ color: TXT, fontWeight: 700, fontSize: 13.5 }}>{o.symbol}</span>
              <span>
                <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  {etiquette(o.side === "Long" ? "ACHAT" : "VENTE", o.side === "Long" ? BUY : SELL)}
                  <span style={{ color: TXT, fontWeight: 700 }}>{px(o.entry, o.symbol)}</span>
                  {d !== null && <span style={{ fontWeight: 700, fontSize: 14, color: GAIN }}>à {d} tk</span>}
                  <span style={{ marginLeft: "auto" }}>{etiquette("● À CONFIRMER", GAIN)}</span>
                </span>
                <span style={{ display: "block", fontSize: 11, marginTop: 3, color: DIM }}>
                  <span style={{ color: LOSS }}>SL {px(o.sl, o.symbol)}</span> · <span style={{ color: GAIN }}>TP1 {px(o.tp1, o.symbol)}{o.tp2 ? ` · TP2 ${px(o.tp2, o.symbol)}` : ""}</span>
                </span>
                <span style={{ display: "block", fontSize: 11, marginTop: 3, color: DIM }}>
                  zone {px(o.level, o.symbol)} · trait {NOMS[(o.lineColor as Couleur) ?? couleurDuNiveau(p.levels, o.level, couleurs[o.symbol])]}
                </span>
                <span style={{ display: "flex", gap: 6, marginTop: 8 }}>
                  <button type="button" disabled={pending} onClick={() => act(() => confirmPlanOrder(o.id))} style={{ ...btn(o.side === "Long" ? BUY : SELL, true), fontSize: 11.5, padding: "5px 12px" }}>
                    CONFIRMER
                  </button>
                  <button type="button" disabled={pending} onClick={() => act(() => refusePlanOrder(o.id))} style={{ ...btn("#999"), fontSize: 11.5, padding: "5px 12px" }}>
                    IGNORER
                  </button>
                </span>
              </span>
            </>,
            `prep${o.id}`,
            "#0E1F14",
            GAIN
          )
        );
      }
      for (const s of aPoser) {
        const m = marcheView(s.p);
        blocs.push(
          ligne(
            <>
              <span style={{ color: TXT, fontWeight: 700, fontSize: 13.5 }}>{s.p.symbol}</span>
              <span>
                <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span style={{ color: TXT, fontWeight: 700 }}>zone {s.zone}</span>
                  <span style={{ fontWeight: 700, fontSize: 14, color: GAIN }}>à {s.ticks} tk</span>
                  <span style={{ marginLeft: "auto" }}>{jauge(100 - (s.ticks / MARGE_TICKS) * 70, GAIN)}</span>
                </span>
                {m?.poser && (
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
            "#0E1F14",
            GAIN
          )
        );
      }
    }

    // ---- Ordres posés, chez le courtier ----
    const chezLeCourtier = posed.filter((o) => o.day === day && pairOf(o.symbol));
    if (chezLeCourtier.length) {
      blocs.push(section(dayOver ? "ORDRES POSÉS · À RETIRER" : "ORDRES POSÉS", dayOver ? LOSS : DIM));
      for (const o of chezLeCourtier) {
        const p = pairOf(o.symbol)!;
        const q = quotes[o.symbol];
        const d = q && !q.perimee ? Math.abs(Math.round((o.entry - q.price) / p.tick)) : null;
        const imminent = d !== null && d <= IMMINENT_TK;
        const r = pullOf(o);
        blocs.push(
          ligne(
            <>
              <span style={{ color: TXT, fontWeight: 700, fontSize: 13.5 }}>{o.symbol}</span>
              <span>
                <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  {etiquette("POSÉ", BUY)}
                  <span style={{ color: TXT, fontWeight: 700 }}>{px(o.entry, o.symbol)}</span>
                  {d !== null && (
                    <span style={{ fontWeight: imminent ? 700 : 500, fontSize: imminent ? 14 : 12.5, color: imminent ? ORANGE : DIM }}>à {d} tk</span>
                  )}
                  <span style={{ marginLeft: "auto" }}>
                    {dayOver ? etiquette("RETIRER MAINTENANT", LOSS, "#FFF") : imminent ? etiquette("● IMMINENT", ORANGE) : d !== null ? jauge(100 - d, BUY) : null}
                  </span>
                </span>
                {r && !r.next && (
                  <span style={{ display: "block", fontSize: 11, marginTop: 3, color: ORANGE }}>
                    à retirer à {ctClock(r.at)} CT · {berClock(r.at)} BER{r.why ? ` (${r.why})` : ""}
                  </span>
                )}
              </span>
            </>,
            `pose${o.id}`,
            imminent || dayOver ? "#1F1608" : undefined,
            imminent || dayOver ? ORANGE : undefined
          )
        );
      }
    }

    // ---- Ce qui ne se fera pas, ou pas maintenant ----
    const petit = (titre: string, couleur: string, lignes: React.ReactNode) => {
      blocs.push(section(titre, couleur));
      blocs.push(
        <div key={`p${titre}`} style={{ padding: "0 10px 8px", fontSize: 11.5, color: "#F0F0F0", lineHeight: 1.5 }}>
          {lignes}
        </div>
      );
    };
    const attente = par(1).filter((s) => s.attente);
    if (attente.length) petit("TOUCHÉES HORS FENÊTRE · EN ATTENTE DE RÉARMEMENT", ORANGE, attente.map((s) => `${s.p.symbol} ${s.zone} (${s.attente})`).join(" · "));
    const skip = par(3);
    if (skip.length) petit(`SKIP AUJOURD'HUI · OUVERT À MOINS DE ${ECART_OUVERTURE_TICKS} TK DE LA ZONE`, DIM, skip.map((s) => `${s.p.symbol} ${s.zone}`).join(" · "));
    if (potentiels.length)
      petit(
        "POURRAIT ATTEINDRE LA ZONE AUJOURD'HUI",
        ORANGE,
        potentiels.map((s) => `${s.p.symbol} ${s.zone} à ${s.ticks} tk (séance typique ${amplitudes[s.p.symbol]})`).join(" · ")
      );
    if (horsPortee.length)
      petit("LOIN · HORS DE PORTÉE AUJOURD'HUI", DIM, horsPortee.map((s) => `${s.p.symbol} ${s.ticks} tk${amplitudes[s.p.symbol] ? ` pour ${amplitudes[s.p.symbol]} de séance` : ""}`).join(" · "));
    const dormants = [...par(4), ...par(5)];
    if (dormants.length) petit("RIEN À EN TIRER", DIM, dormants.map((s) => `${s.p.symbol} : ${s.dormant}`).join(" · "));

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
    const ecartee = ecarteeParLOuverture(ouvertures[p.symbol], L, p.tick);
    const usee = touchees[p.symbol]?.[String(L)];
    const enAttente = !ecartee && consommee(usee?.ecart);
    const q = quotes[p.symbol];
    const ticks = q && !q.perimee ? Math.abs(Math.round((q.price - L) / p.tick)) : null;
    const proche = ticks !== null && !ecartee && !enAttente && ticks <= p.sl;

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
        couleur: ticks! <= MARGE_TICKS ? GAIN : TXT,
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

  const alerts: { text: string; red: boolean }[] = [];
  if (dayOver) alerts.push({ text: `JOURNÉE FINIE : ${money(dayPnl)} (limite ${DAY_LIMIT} $). Ferme tout et retire tes ordres, plus aucun trade aujourd'hui.`, red: true });
  else if (dayPnl < 0 && dayPnl - worstStop <= DAY_LIMIT) alerts.push({ text: `Attention : ${money(dayPnl)} aujourd'hui. Un stop de plus peut te faire dépasser ${DAY_LIMIT} $.`, red: false });
  if (live.length > MAX_POSITIONS) alerts.push({ text: `${live.length} positions ouvertes : maximum ${MAX_POSITIONS} en même temps.`, red: true });
  if (contracts > MAX_CONTRACTS) alerts.push({ text: `${contracts} contrats engagés : maximum ${MAX_CONTRACTS}.`, red: true });
  else if (live.length === MAX_POSITIONS && posed.length > 0)
    alerts.push({ text: `${MAX_POSITIONS} positions déjà ouvertes : un ordre de plus rempli dépasserait la limite. Retire les ordres posés restants.`, red: false });

  const kpis = [
    { label: "DD RESTANT", value: ddRaw ? `${Number(ddRaw).toLocaleString("fr-FR")} $` : "—", color: GAIN, sub: "À SAISIR · CLIC POUR MODIFIER", edit: true },
    { label: "P&L DU JOUR", value: money(dayPnl), color: dayPnl > 0 ? GAIN : dayPnl < 0 ? LOSS : "#E6E6E6", sub: dayOver ? "JOURNÉE FINIE" : `RESTE ${Math.round(dayPnl - DAY_LIMIT)} $ AVANT ${DAY_LIMIT}` },
    { label: "TRADES EN COURS", value: `${live.length} / ${MAX_POSITIONS}`, color: live.length > MAX_POSITIONS ? LOSS : "#E6E6E6", sub: `${contracts} / ${MAX_CONTRACTS} CONTRATS · ${posed.length} ORDRE${posed.length > 1 ? "S" : ""} POSÉ${posed.length > 1 ? "S" : ""}` },
    { label: "PAIRES OUVERTES", value: `${openNow} / ${pairs.length}`, color: BUY, sub: isToday ? "SELON LES HORAIRES" : "SÉANCE PAS COMMENCÉE" },
    { label: "PROCHAINE NEWS 3★", value: nextBlock ? ctClock(nextBlock.at) : "—", color: LOSS, sub: nextBlock ? `${nextBlock.currency} ${nextBlock.title}`.toUpperCase().slice(0, 34) : "AUCUNE AUJOURD'HUI" },
    { label: "FENÊTRE", value: `${first}h–${last}h`, color: "#E6E6E6", sub: "CLÔTURE TOUT À 16:00 CT" },
  ];

  const act = (f: () => Promise<unknown>) => start(async () => void (await f()));

  /** What an order's row says, the same on a desk and a phone. */
  /**
   * Ce que le bot Telegram a reçu de cet ordre.
   *
   * Affiché sur chaque ligne, parce qu'un ordre que le bot n'a pas eu
   * n'existe pas côté exécution : le silence ne doit pas ressembler à un
   * succès. `null` quand il n'y a rien à dire (ordre déjà clos).
   */
  const botView = (o: PlanOrderRow): { texte: string; couleur: string; renvoi: boolean; retrait?: boolean } | null => {
    // Reprendre n'a de sens que si le bot peut encore voir l'ordre : il ne lit
    // que les ordres posés et, pour un retrait, les annulés. Sur un ordre
    // rempli ou clos, l'échec se lit mais ne se rejoue pas.
    if (o.botError) return { texte: `BOT : ${o.botError}`, couleur: LOSS, renvoi: o.status === "pending" || o.status === "cancelled" };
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
    if (q.perimee && enFenetre) return { texte: `prix figé depuis ${depuis(q.age)} — source muette`, couleur: ORANGE, poser: null };
    if (q.perimee) return { texte: `${px(q.price, p.symbol)} · ${ecart} · dernier prix connu, il y a ${depuis(q.age)}`, couleur: DIM, poser: null };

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
     */
    const siens = orders.filter((o) => o.day === day && o.symbol === p.symbol);
    const fini = siens.some((o) => o.status === "filled" || o.status === "closed");
    const deja = siens.some((o) => Math.abs(o.level - q.niveau) < p.tick / 2);
    // Et rien non plus sur une zone que les règles du jour ont écartée :
    // proposer de poser là contredirait le plan que la page applique.
    const hors =
      ecarteeParLOuverture(ouvertures[p.symbol], q.niveau, p.tick) || consommee(touchees[p.symbol]?.[String(q.niveau)]?.ecart);
    const side: "Long" | "Short" = q.ticks > 0 ? "Short" : "Long";
    return {
      texte: `${px(q.price, p.symbol)} · ${ecart} · il y a ${depuis(q.age)}`,
      couleur: Math.abs(q.ticks) <= p.sl ? GAIN : "#A8A8A8",
      poser: fini || deja || hors ? null : { niveau: q.niveau, side, libelle: `PLACER ${side === "Long" ? "L'ACHAT" : "LA VENTE"} ${px(q.niveau, p.symbol)}` },
    };
  };

  /**
   * Où est le prix par rapport à cet ordre : la ligne « PRIX · à N ticks » du
   * template. Seulement là où ça sert — un ordre à confirmer ou posé — et
   * jamais sur une cotation périmée, qui ferait croire à une distance qui
   * n'existe plus.
   */
  const distanceOrdre = (o: PlanOrderRow) => {
    const p = pairOf(o.symbol);
    const q = quotes[o.symbol];
    if (!p || !q || q.perimee) return null;
    const ticks = Math.round((o.entry - q.price) / p.tick);
    return {
      texte: `${px(q.price, o.symbol)} · à ${Math.abs(ticks)} ticks de ton entrée · il y a ${depuis(q.age)}`,
      couleur: Math.abs(ticks) <= p.sl ? GAIN : "#A8A8A8",
    };
  };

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

  /** Les quatre colonnes du tableau, dans l'ordre où la journée les traverse. */
  const COLONNES: [string, string, PlanOrderRow[]][] = [
    ["À CONFIRMER", ORANGE, orders.filter((o) => o.status === "proposed" && o.day === day)],
    ["POSÉS", BUY, orders.filter((o) => o.status === "pending")],
    ["EN POSITION", GAIN, orders.filter((o) => ["filled", "closed"].includes(o.status))],
    ["ÉCARTÉS", "#8A8A8A", orders.filter((o) => o.status === "cancelled")],
  ];
  const VIDE: Record<string, string> = {
    "À CONFIRMER": "Rien à décider. Le journal prépare un ordre quand le prix arrive sur une zone.",
    POSÉS: "Aucun ordre chez le courtier.",
    "EN POSITION": "Aucun trade en cours.",
    ÉCARTÉS: "Rien d'écarté aujourd'hui.",
  };

  const carteOrdre = (o: PlanOrderRow) => {
            const p = pairOf(o.symbol);
            const st = closing === o.id && o.status === "filled" ? "closing" : o.status;
            const v = orderView(o, st);
            return (
              <article key={o.id} style={{ padding: 12, borderBottom: "1px solid #1A1A1A", opacity: st === "closed" || st === "cancelled" ? 0.7 : 1, boxShadow: st === "closed" || st === "cancelled" ? "none" : `inset 3px 0 0 ${st === "pending" ? BUY : st === "proposed" ? ORANGE : GAIN}` }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ color: TXT, fontWeight: 700, fontSize: 15 }}>{o.symbol}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, padding: "1px 6px", background: o.side === "Long" ? BUY : SELL, color: "#000" }}>{sideText(o.side)}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, padding: "1px 6px", ...v.badge[1] }}>{v.badge[0]}</span>
                  <span style={{ marginLeft: "auto", fontSize: 13, fontWeight: 700, color: TXT }}>{px(o.entry, o.symbol)}</span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 11, marginTop: 5 }}>
                  <span style={{ color: DIM }}>ZONE {px(o.level, o.symbol)}</span>
                  <span style={{ color: LOSS }}>SL {px(o.sl, o.symbol)}</span>
                  <span style={{ color: GAIN }}>
                    TP {px(o.tp1, o.symbol)}
                    {o.tp2 !== null ? ` → ${px(o.tp2, o.symbol)}` : ""}
                  </span>
                </div>
                {/*
                  La couleur du trait, tant que l'ordre attend. C'est une
                  consigne de dessin, pas une décoration : le bot pose SUR ce
                  trait. Sans couleur libre, il posera loin du niveau et le
                  trader devra glisser l'ordre lui-même — la carte le dit
                  plutôt que de le laisser découvrir.
                */}
                {(st === "proposed" || st === "pending") &&
                  (() => {
                    // La couleur écrite sur la ligne prime ; à défaut on la
                    // redéduit du niveau, pour que les ordres créés avant que
                    // ce champ existe s'affichent aussi.
                    const c = (o.lineColor as Couleur | null) ?? (p ? couleurDuNiveau(p.levels, o.level, couleurs[o.symbol]) : null);
                    if (!c || !TEINTES[c]) return null;
                    return (
                      <div style={{ fontSize: 11.5, marginTop: 6, display: "flex", alignItems: "center", gap: 6, color: DIM }}>
                        <span style={{ width: 22, height: 3, background: TEINTES[c], display: "inline-block" }} />
                        trait {NOMS[c]} à {px(o.level, o.symbol)}
                      </div>
                    );
                  })()}

                {v.info && <div style={{ fontSize: 11.5, marginTop: 6, color: v.infoColor }}>{v.info}</div>}
                {(() => {
                  const b = botView(o);
                  if (!b) return null;
                  return (
                    <div style={{ fontSize: 11, marginTop: 5, color: b.couleur, display: "flex", alignItems: "center", gap: 8 }}>
                      {b.texte}
                      {b.renvoi && (
                        <button type="button" disabled={pending} onClick={() => act(() => resendPlanOrder(o.id))} style={{ ...btn(ORANGE), fontSize: 11, padding: "3px 10px" }}>
                          À REPRENDRE
                        </button>
                      )}
                      {b.retrait && (
                        <button type="button" disabled={pending} onClick={() => act(() => markPlanOrderPulled(o.id))} style={{ ...btn(GAIN), fontSize: 11, padding: "3px 10px" }}>
                          RETIRÉ
                        </button>
                      )}
                    </div>
                  );
                })()}

                {(st === "proposed" || st === "pending") &&
                  (() => {
                    const d = distanceOrdre(o);
                    return d ? <div style={{ fontSize: 11, marginTop: 5, color: d.couleur }}>{d.texte}</div> : null;
                  })()}

                {st === "proposed" && (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ fontSize: 11, color: "#A8A8A8", marginBottom: 6 }}>Préparé par le journal, rien n&apos;est envoyé.</div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button type="button" disabled={pending} onClick={() => act(() => confirmPlanOrder(o.id))} style={{ ...btn(o.side === "Long" ? BUY : SELL, true), fontSize: 14, padding: "11px 14px", flex: 1 }}>
                        CONFIRMER
                      </button>
                      <button type="button" disabled={pending} aria-label="Refuser l&apos;ordre préparé" onClick={() => act(() => refusePlanOrder(o.id))} style={{ ...btn("#999"), fontSize: 13, padding: "10px 14px" }}>
                        ✕
                      </button>
                    </div>
                  </div>
                )}

                {st === "pending" && (
                  <>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
                      <input type="time" aria-label="Heure de remplissage (Berlin)" value={draft(o.id).time ?? ""} onChange={(e) => setDraft(o.id, { time: e.target.value })} style={{ ...input, flex: 1, fontSize: 14, padding: 8 }} />
                      <button type="button" disabled={pending} onClick={() => fillOrder(o)} style={{ ...btn(ORANGE, true), fontSize: 13, padding: "10px 16px" }}>
                        REMPLI
                      </button>
                      <button type="button" disabled={pending} aria-label="Annuler l'ordre" onClick={() => act(() => removePlanOrder(o.id))} style={{ ...btn("#999"), fontSize: 13, padding: "9px 12px" }}>
                        ✕
                      </button>
                    </div>
                    <div style={{ color: DIM, fontSize: 10, marginTop: 4 }}>Heure de Berlin · vide = maintenant</div>
                  </>
                )}

                {st === "filled" && v.exit && (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
                      <span style={{ fontSize: 11, color: "#A8A8A8" }}>
                        SORTIE MAX <span style={{ color: ORANGE, fontWeight: 700, fontSize: 16 }}>{berClock(v.exit.at)}</span> BER
                      </span>
                      <span style={{ fontSize: 14, fontWeight: 700, color: v.exit.color }}>{v.exit.left}</span>
                    </div>
                    <div style={{ height: 6, background: "#1A1A1A", marginTop: 6 }}>
                      <div style={{ height: "100%", width: `${v.exit.pct.toFixed(0)}%`, background: v.exit.barColor }} />
                    </div>
                    <div style={{ color: DIM, fontSize: 10, marginTop: 4 }}>
                      {ctClock(v.exit.at)} CT · {v.exit.note}
                    </div>
                    <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
                      <button type="button" disabled={pending} onClick={() => act(() => unfillPlanOrder(o.id))} style={{ ...btn("#777"), fontSize: 12, padding: 10 }}>
                        PAS REMPLI
                      </button>
                      <button type="button" onClick={() => setClosing(o.id)} style={{ ...btn(ORANGE), flex: 1, fontSize: 13, padding: 10 }}>
                        JE SUIS SORTI…
                      </button>
                    </div>
                  </div>
                )}

                {st === "closing" && p && (
                  <div style={{ marginTop: 10, padding: 10, background: "#0D0D0D" }}>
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

                {st === "closed" && (
                  <>
                    <div style={{ fontSize: 11, color: "#A8A8A8", marginTop: 6, lineHeight: 1.5 }}>
                      {OUTCOME_TEXT[(o.outcome ?? "TIME") as Outcome]}
                      {o.filledAt ? ` · rempli ${berClock(new Date(o.filledAt).getTime())} BER` : ""}
                    </div>
                    {o.tradeId && (
                      <Link href={`/trades/${o.tradeId}`} style={{ display: "block", marginTop: 6, fontSize: 11.5, color: BUY, textDecoration: "none" }}>
                        ✓ Ajouté à tes Trades →
                      </Link>
                    )}
                  </>
                )}

                {st === "cancelled" && (
                  <>
                    <div style={{ fontSize: 11, color: ORANGE, marginTop: 6, lineHeight: 1.5 }}>{o.cancelReason}</div>
                    <button type="button" disabled={pending} onClick={() => act(() => removePlanOrder(o.id))} style={{ ...btn("#999"), marginTop: 6, padding: "6px 10px" }}>
                      RETIRER
                    </button>
                  </>
                )}
              </article>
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
    act(() => fillPlanOrder(o.id, new Date(t).toISOString()));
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
            onClick={
              k.edit
                ? () => {
                    const v = window.prompt("Drawdown restant sur le compte, en $ (lu sur LMI) :", ddRaw ?? "");
                    if (v !== null && v.trim() !== "" && Number.isFinite(Number(v.replace(/\s/g, "").replace(",", ".")))) setDd(String(Number(v.replace(/\s/g, "").replace(",", "."))));
                  }
                : undefined
            }
            style={{ padding: "8px 12px", borderRight: "1px solid #2E2E2E", cursor: k.edit ? "pointer" : "default" }}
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
                        La distance au marché n'est plus écrite ici : LIVE la
                        donne, et la tient à jour. Deux endroits qui affichent
                        le même chiffre, un seul rafraîchi, et c'est l'autre
                        qu'on finit par croire.
                      */}
                      {(() => {
                        const m = marcheView(p);
                        if (!m?.poser) return null;
                        return (
                          <div style={{ padding: "0 10px 5px 58px", fontSize: 11, color: m.couleur, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                            {m.poser && (
                              <button type="button" disabled={pending} onClick={() => act(() => addPlanOrder(day, p.symbol, m.poser!.niveau, m.poser!.side))} style={{ ...btn(m.poser.side === "Long" ? BUY : SELL, true), fontSize: 10.5, padding: "2px 8px" }}>
                                {m.poser.libelle}
                              </button>
                            )}
                          </div>
                        );
                      })()}
                      {on && (
                        <div style={{ padding: "2px 10px 10px 50px" }}>
                          <div style={{ display: "grid", gridTemplateColumns: "84px minmax(0, 1fr) 12px minmax(0, 1fr)", gap: 8, padding: "5px 0", color: DIM, fontSize: 10.5, borderBottom: "1px solid #2E2E2E" }}>
                            <span>NIVEAU</span>
                            <span style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8, padding: "0 6px", textAlign: "right" }}>
                              <span style={{ color: BUY }}>ACHAT</span>
                              <span>SL</span>
                              <span>TP1</span>
                              <span>TP2</span>
                            </span>
                            <span />
                            <span style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8, padding: "0 6px", textAlign: "right" }}>
                              <span style={{ color: SELL }}>VENTE</span>
                              <span>SL</span>
                              <span>TP1</span>
                              <span>TP2</span>
                            </span>
                          </div>
                          {p.levels.map((L) => {
                            const o = orderPrices(p, L);
                            // La séance a ouvert dessus : écartée pour la
                            // journée, et la pose automatique l'ignore déjà.
                            const { ecartee, enAttente, proche, couleur, note } = etatZone(p, L);
                            const zone = (side: "Long" | "Short") => {
                              const q = side === "Long" ? o.buy : o.sell;
                              const has = hasOrder(p.symbol, L, side);
                              const c = side === "Long" ? BUY : SELL;
                              return (
                                <button
                                  type="button"
                                  disabled={pending || has}
                                  onClick={() => act(() => addPlanOrder(day, p.symbol, L, side))}
                                  title={has ? "Ordre déjà ajouté" : `Ajouter cet ordre ${side === "Long" ? "d'achat" : "de vente"}`}
                                  aria-label={`${side === "Long" ? "Achat" : "Vente"} ${p.symbol} à ${px(q.entry, p.symbol)}`}
                                  className="plan-zone"
                                  data-side={side}
                                  style={{
                                    cursor: has ? "default" : "pointer",
                                    display: "grid",
                                    gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                                    gap: 8,
                                    padding: "3px 6px",
                                    fontFamily: "inherit",
                                    fontSize: "inherit",
                                    color: "inherit",
                                    textAlign: "right",
                                    border: has ? `1px solid ${c}` : "1px dashed transparent",
                                    background: has ? `${c}1A` : "transparent",
                                  }}
                                >
                                  <span style={{ color: TXT }}>{px(q.entry, p.symbol)}</span>
                                  <span style={{ color: LOSS }}>{px(q.sl, p.symbol)}</span>
                                  <span style={{ color: GAIN }}>{px(q.tp1, p.symbol)}</span>
                                  <span style={{ color: GAIN }}>{q.tp2 ? px(q.tp2, p.symbol) : "—"}</span>
                                </button>
                              );
                            };
                            return (
                              <div
                                key={L}
                                title={note ?? undefined}
                                style={{
                                  display: "grid",
                                  gridTemplateColumns: "10px 84px minmax(0, 1fr) 12px minmax(0, 1fr)",
                                  gap: 8,
                                  alignItems: "center",
                                  padding: "2px 0",
                                  opacity: ecartee ? 0.4 : enAttente ? 0.75 : 1,
                                  // La ligne entière passe au vert quand le
                                  // marché est à portée : c'est ce qu'on
                                  // cherche en parcourant la liste.
                                  background: proche && couleur === GAIN ? "#0C1A10" : undefined,
                                  boxShadow: proche && couleur === GAIN ? `inset 3px 0 0 ${GAIN}` : undefined,
                                }}
                              >
                                {/*
                                  La couleur du trait à tracer sur la chart pour
                                  ce niveau. Ici et pas sur l'ordre : un ordre
                                  posé tout seul part dans les vingt secondes,
                                  et un trait qu'on découvrirait à ce moment-là
                                  serait tracé trop tard. Le trait vit sur la
                                  chart, le niveau aussi.
                                */}
                                {(() => {
                                  const c = couleurDuNiveau(p.levels, L, couleurs[p.symbol]);
                                  return (
                                    <button
                                      type="button"
                                      disabled={pending}
                                      onClick={() => act(() => setLevelColor(p.symbol, L, couleurSuivante(c)))}
                                      title={`Trait ${NOMS[c]} — clique pour passer en ${NOMS[couleurSuivante(c)]}`}
                                      aria-label={`Couleur de la zone ${px(L, p.symbol)} : ${NOMS[c]}. Cliquer pour ${NOMS[couleurSuivante(c)]}.`}
                                      style={{ height: 10, padding: 0, border: "none", background: "transparent", cursor: pending ? "default" : "pointer", display: "flex", alignItems: "center" }}
                                    >
                                      <span style={{ width: "100%", height: 3, background: TEINTES[c] }} />
                                    </button>
                                  );
                                })()}
                                <span style={{ color: ecartee ? DIM : proche && couleur === GAIN ? GAIN : TXT, fontWeight: 700, textDecoration: ecartee ? "line-through" : undefined }}>
                                  {px(L, p.symbol)}
                                </span>
                                {zone("Long")}
                                <span />
                                {zone("Short")}
                                {/* La raison occupe la largeur sous la ligne :
                                    pourquoi la zone est morte, ou à combien le
                                    marché en est. */}
                                {note && (
                                  <span style={{ gridColumn: "2 / -1", color: couleur, fontSize: 10.5, paddingBottom: 2 }}>{note}</span>
                                )}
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

          <Panel
            title="ORDRES DU JOUR"
            right={
              orders.length
                ? `${proposes.length ? `${proposes.length} À CONFIRMER · ` : ""}${posed.length} POSÉ${posed.length > 1 ? "S" : ""} · ${live.length} EN COURS · ${closedToday.length} CLOS · P&L ${money(dayPnl)}`
                : "CLIC SUR UNE ZONE = NOUVEL ORDRE"
            }
          >
            {alerts.map((a) => (
              <div
                key={a.text}
                style={{ padding: "7px 10px", fontWeight: 700, fontSize: 12, borderBottom: "1px solid #2E2E2E", background: a.red ? "#3A0D0D" : "#1F1608", color: a.red ? "#FF6B6B" : ORANGE }}
              >
                {a.text}
              </div>
            ))}
            {orders.length === 0 ? (
              <div style={{ color: DIM, padding: "14px 10px", lineHeight: 1.6 }}>
                Aucun ordre pour l&apos;instant. Le journal en prépare un dès que le prix arrive sur une de tes zones — ou déplie une paire ci-dessus et clique un{" "}
                <span style={{ color: BUY }}>prix d&apos;achat</span> ou de <span style={{ color: SELL }}>vente</span>.
              </div>
            ) : (
              /**
               * Les quatre colonnes de la maquette du trader : ce qu'il reste à
               * décider, ce qui dort chez le courtier, ce qui est en risque, et
               * ce qui ne compte plus. Elles suivent les statuts tels quels, donc
               * un ordre change de colonne tout seul quand son statut change.
               */
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 1, background: "#1A1A1A" }}>
                {COLONNES.map(([titre, couleur, liste]) => (
                  <div key={titre} style={{ background: "#000", minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: "6px 10px",
                        borderBottom: `2px solid ${couleur}`,
                        color: couleur,
                        display: "flex",
                        justifyContent: "space-between",
                        gap: 6,
                      }}
                    >
                      <span>{titre}</span>
                      <span>{liste.length}</span>
                    </div>
                    {liste.map((o) => carteOrdre(o))}
                    {liste.length === 0 && <div style={{ color: DIM, padding: "10px", fontSize: 11.5, lineHeight: 1.5 }}>{VIDE[titre]}</div>}
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
          {/* Le résumé d'abord, les news dessous : ce qu'il faut faire,
              puis ce qui peut l'empêcher. */}
        <Panel title="◆ LIVE · OÙ EST LE MARCHÉ" right="PRIX DIFFÉRÉ ~10 MIN · RELU CHAQUE MINUTE" style={{ borderColor: "#4A3410" }}>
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
        <Panel title="FIL DE LA SÉANCE" right={filVu.length ? `${filVu.length} ÉVÉNEMENT${filVu.length > 1 ? "S" : ""}` : "RIEN ENCORE"}>
          {panneauFil}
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


            {/* La pose automatique n'est pas une notification : son propre bloc,
                parce qu'une case cochée par erreur ici crée des ordres réels. */}
            <div style={{ padding: "8px 10px 4px", color: ORANGE, fontSize: 10.5, fontWeight: 700, borderTop: "1px solid #1A1A1A", marginTop: 4 }}>POSE AUTOMATIQUE</div>
            <button
              type="button"
              aria-pressed={prefs.autoPose}
              disabled={pending}
              className="term-row"
              onClick={() => act(() => setPushPrefs({ ...prefs, autoPose: !prefs.autoPose }))}
              style={{ cursor: "pointer", display: "flex", gap: 10, alignItems: "flex-start", width: "100%", textAlign: "left", padding: "6px 10px", border: 0, background: "transparent", fontFamily: "inherit", fontSize: "inherit", color: "inherit" }}
            >
              <span style={{ width: 16, height: 16, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, ...(prefs.autoPose ? { background: LOSS, color: "#000" } : { border: `1px solid ${ORANGE}` }) }}>
                {prefs.autoPose ? "✓" : ""}
              </span>
              <span style={{ flex: 1 }}>
                <span style={{ color: prefs.autoPose ? LOSS : TXT, fontWeight: 700 }}>Poser l&apos;ordre tout seul quand le marché est à {MARGE_TICKS} ticks d&apos;une zone</span>
                <span style={{ display: "block", color: DIM, fontSize: 11, marginTop: 2, lineHeight: 1.45 }}>
                  Dans tes fenêtres uniquement, donc jamais pendant une news. Un ordre en attente au plus par paire, rien si la paire a déjà tradé, et rien à moins de {RESTE_MIN} min de la fin d&apos;une fenêtre — un ordre qui n&apos;a pas le temps de se remplir ne sert à rien. Le bot pose sur ton trait de couleur et sait le retirer tout seul.
                  {prefs.autoPose ? " Des ordres réels partent sans que tu regardes." : ""}
                </span>
              </span>
            </button>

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
              onClick={
                k.edit
                  ? () => {
                      const v = window.prompt("Drawdown restant sur le compte, en $ (lu sur LMI) :", ddRaw ?? "");
                      if (v !== null && v.trim() !== "" && Number.isFinite(Number(v.replace(/\s/g, "").replace(",", ".")))) setDd(String(Number(v.replace(/\s/g, "").replace(",", "."))));
                    }
                  : undefined
              }
              style={{ padding: "8px 12px", borderRight: "1px solid #1A1A1A", borderBottom: "1px solid #1A1A1A" }}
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
              {summaryOpen ? "▾" : "▸"} ◆ LIVE · OÙ EST LE MARCHÉ
            </button>
            {summaryOpen && listeStatuts(true)}
          </section>

          <MobileHead title="PAIRES" right="TOUCHE UN PRIX = ORDRE" />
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
                  {(() => {
                    const m = marcheView(p);
                    return m && m.poser ? <div style={{ fontSize: 11, color: m.couleur, marginTop: 3 }}>{m.poser.libelle}</div> : null;
                  })()}
                </button>
                {(() => {
                  // Hors du bouton qui déplie la paire : un bouton dans un bouton
                  // n'est pas du HTML valide, et le clic partirait au mauvais.
                  const m = marcheView(p);
                  if (!m?.poser) return null;
                  return (
                    <div style={{ padding: "0 12px 10px" }}>
                      <button type="button" disabled={pending} onClick={() => act(() => addPlanOrder(day, p.symbol, m.poser!.niveau, m.poser!.side))} style={{ ...btn(m.poser.side === "Long" ? BUY : SELL, true), fontSize: 13, padding: "9px 14px", width: "100%" }}>
                        {m.poser.libelle}
                      </button>
                    </div>
                  );
                })()}
                {on && (
                  <div style={{ padding: "0 12px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
                    {p.levels.map((L) => {
                      const o = orderPrices(p, L);
                      // Les mêmes deux états que dans le tableau large : écartée
                      // pour la journée par l'ouverture, ou en attente d'un
                      // éloignement. Les montrer ici aussi, parce que c'est ce
                      // rendu-là qu'on lit sur le téléphone.
                      const { ecartee, enAttente, proche, couleur, note } = etatZone(p, L);
                      const couleurZone = couleurDuNiveau(p.levels, L, couleurs[p.symbol]);
                      const card = (side: "Long" | "Short") => {
                        const q = side === "Long" ? o.buy : o.sell;
                        const has = hasOrder(p.symbol, L, side);
                        const c = side === "Long" ? BUY : SELL;
                        return (
                          <button
                            type="button"
                            disabled={pending || has}
                            onClick={() => act(() => addPlanOrder(day, p.symbol, L, side))}
                            aria-label={`${side === "Long" ? "Achat" : "Vente"} ${p.symbol} à ${px(q.entry, p.symbol)}`}
                            className="plan-zone"
                            data-side={side}
                            style={{
                              cursor: has ? "default" : "pointer",
                              flex: 1,
                              minWidth: 0,
                              textAlign: "left",
                              padding: "9px 10px",
                              background: has ? `${c}1A` : "#0D0D0D",
                              color: "#E6E6E6",
                              fontFamily: "inherit",
                              fontSize: 11,
                              lineHeight: 1.5,
                              border: `1px solid ${has ? c : side === "Long" ? "#1E4A5C" : "#4E2457"}`,
                            }}
                          >
                            <span style={{ display: "block", color: c, fontWeight: 700, fontSize: 12 }}>
                              {side === "Long" ? "ACHAT" : "VENTE"} {px(q.entry, p.symbol)}
                            </span>
                            <span style={{ display: "block", color: LOSS }}>SL {px(q.sl, p.symbol)}</span>
                            <span style={{ display: "block", color: GAIN }}>
                              TP {px(q.tp1, p.symbol)}
                              {q.tp2 ? ` → ${px(q.tp2, p.symbol)}` : ""}
                            </span>
                          </button>
                        );
                      };
                      return (
                        <div
                          key={L}
                          style={{
                            opacity: ecartee ? 0.4 : enAttente ? 0.75 : 1,
                            background: proche && couleur === GAIN ? "#0C1A10" : undefined,
                            boxShadow: proche && couleur === GAIN ? `inset 3px 0 0 ${GAIN}` : undefined,
                            padding: proche && couleur === GAIN ? "4px 6px" : undefined,
                          }}
                        >
                          <div style={{ fontSize: 11, color: ecartee ? DIM : proche && couleur === GAIN ? GAIN : TXT, fontWeight: 700, marginBottom: 4, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span style={{ width: 18, height: 3, background: TEINTES[couleurZone], flexShrink: 0 }} />
                            <span style={{ textDecoration: ecartee ? "line-through" : undefined }}>ZONE {px(L, p.symbol)}</span>
                            {note && <span style={{ color: couleur, fontWeight: 400, fontSize: 10 }}>{note}</span>}
                          </div>
                          <div style={{ display: "flex", gap: 6 }}>
                            {card("Long")}
                            {card("Short")}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>

        {/* ---- ORDRES ---- */}
        <div id="tp-ordres" style={{ scrollMarginTop: 72, marginBottom: 14 }}>
          <MobileHead title="ORDRES DU JOUR" right={`${posed.length} POSÉ${posed.length > 1 ? "S" : ""} · ${live.length} EN COURS · ${money(dayPnl)}`} />
          {orders.length === 0 && (
            <div style={{ color: DIM, padding: "18px 12px", lineHeight: 1.6 }}>
              Aucun ordre. Dans PLAN, ouvre une paire et touche un prix <span style={{ color: BUY }}>d&apos;achat</span> ou <span style={{ color: SELL }}>de vente</span>.
            </div>
          )}
          {orders.map((o) => carteOrdre(o))}
        </div>

        {/* ---- FIL ---- */}
        <div id="tp-fil" style={{ scrollMarginTop: 72, marginBottom: 14 }}>
          <MobileHead title="NEWS DU JOUR" right={<StarFilter stars={stars} toggle={toggleStars} />} />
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

          <MobileHead title="FIL DE LA SÉANCE" right={filVu.length ? `${filVu.length} ÉVÉNEMENT${filVu.length > 1 ? "S" : ""}` : "RIEN ENCORE"} />
          {panneauFil}
        </div>

        {/* ---- JOUR ---- */}
        <div id="tp-jour" style={{ scrollMarginTop: 72, marginBottom: 14 }}>
          <MobileHead title="HORAIRES" right="1 LIGNE = 1 HEURE · ORANGE = MAINTENANT" />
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

          <MobileHead title="NOTIFICATIONS" right={sub ? "CET APPAREIL : ACTIVÉ" : "CET APPAREIL : COUPÉ"} />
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

function MobileHead({ title, right }: { title: string; right?: React.ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "6px 12px", background: "#1A1A1A", color: ORANGE, fontWeight: 700, fontSize: 11, letterSpacing: "0.04em", marginTop: 8 }}>
      <span>{title}</span>
      {right && <span style={{ color: DIM, fontWeight: 500, fontSize: 10 }}>{right}</span>}
    </div>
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
