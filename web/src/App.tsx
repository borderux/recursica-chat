// SPDX-License-Identifier: AGPL-3.0-only
// Sign-in gate, app shell (icon rail) and routes.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type User } from "./api.ts";
import { StoreProvider, useStore, usePath } from "./store.tsx";
import { Icon, UserAv } from "./ui/ui.tsx";
import { Sprite } from "./ui/Sprite.tsx";
import { AuthScreen } from "./screens/Auth.tsx";
import { ChatsScreen } from "./screens/Chats.tsx";
import { BoardScreen } from "./screens/Board.tsx";
import { MemoryScreen } from "./screens/Memory.tsx";
import { PeopleScreen } from "./screens/People.tsx";
import { ProfileScreen, WatchScreen, AddAgentScreen } from "./screens/Agent.tsx";
import { SettingsScreen } from "./screens/Settings.tsx";
import { setSlack } from "./slack.ts";
import { SearchScreen } from "./screens/Search.tsx";
import { MetricsScreen } from "./screens/Metrics.tsx";
import { Reconnecting } from "./ui/Reconnecting.tsx";
import { NeedsRedirect, NeedsYouNumber, TasksRedirect, useNeedsYouCount } from "./ui/needsyoubadge.tsx";
import { nextDelay, FIRST_DELAY } from "./reconnect.ts";
import { setAgentDirectMessages } from "./screens/AgentChannel.tsx";
import { setAgentVoice } from "./agentvoice.ts";
import { setServerTime } from "./workclock.ts";
import { setGroupVersions } from "./groupversions.ts";
import { AppLinks, setAppLinks } from "./ui/applinks.tsx";
import { PhoneBack, PhoneMore } from "./ui/phonenav.tsx";
import { phoneBack, usePhone } from "./phone.ts";
import { rememberBack, takeBack } from "./signinback.ts";

interface Boot {
  setupNeeded: boolean;
  workspace: string;
  user: User | null;
  version: string;
  hosted?: { signInUrl: string } | null;
  google?: boolean;
  passwordSignIn?: "all" | "members" | "off";
  /** direct messages to agents, on or off for the server (server/src/agentdms.ts) */
  agentDirectMessages?: boolean;
  /** the agents a service drives speak as themselves (server/src/agentvoice.ts) */
  agentVoice?: boolean;
  /** the server's time (server/src/workclock.ts) */
  now?: number;
  /** a plan group's versions, and "Save version" (server/src/groupversions.ts) */
  groupVersions?: boolean;
  /** Slack, on or off for the server (server/src/slack.ts) */
  slack?: "on" | "off";
  /** internal apps this person may open, with a work role (server/src/apptickets.ts) */
  appLinks?: { name: string; label: string }[];
}

export function App() {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [err, setErr] = useState("");
  const [tries, setTries] = useState(0);
  const [path, go] = usePath();
  useState(() => rememberBack(location.search)); // a route that sent a signed-out person to sign in (signinback.ts)
  const load = useCallback(() => {
    api
      .get<Boot>("/api/state")
      .then((b) => {
        const back = b.user ? takeBack() : null;
        if (back) return location.replace(back);
        setErr("");
        setAgentDirectMessages(b.agentDirectMessages);
        setAgentVoice(b.agentVoice);
        setServerTime(b.now);
        setGroupVersions(b.groupVersions);
        setSlack(b.slack);
        setAppLinks(b.appLinks);
        setBoot(b);
      })
      .catch((e) => {
        setErr(e.message);
        setTries((n) => n + 1);
      });
  }, []);
  useEffect(load, [load]);
  // a page loaded while the server restarts: keep trying (reconnect.ts) instead of a dead page
  useEffect(() => {
    if (!tries) return;
    let d = FIRST_DELAY;
    for (let i = 1; i < tries; i++) d = nextDelay(d);
    const t = window.setTimeout(load, d);
    return () => clearTimeout(t);
  }, [tries, load]);
  useEffect(() => {
    const out = () => setBoot((b) => (b ? { ...b, user: null } : b));
    window.addEventListener("cc:signedout", out);
    return () => window.removeEventListener("cc:signedout", out);
  }, []);

  if (err)
    return (
      <div className="empty" style={{ height: "100vh", justifyContent: "center" }}>
        <Icon n="alert" />
        Can't reach the server: {err}. Trying again…
        <button className="btn" onClick={() => location.reload()}>
          Try again
        </button>
      </div>
    );
  if (!boot) return <Sprite />;
  if (!boot.user)
    return (
      <>
        <Sprite />
        <AuthScreen setup={boot.setupNeeded} workspace={boot.workspace} hosted={boot.hosted ?? null} google={!!boot.google} passwordSignIn={boot.passwordSignIn ?? "all"} onDone={load} />
      </>
    );
  return (
    <StoreProvider me={boot.user} workspace={boot.workspace} version={boot.version} hosted={!!boot.hosted} path={path} go={go}>
      <Sprite />
      <Routes />
    </StoreProvider>
  );
}

function Routes() {
  const { path, go } = useStore();
  const [p, q] = path.split("?");
  const parts = p.split("/").filter(Boolean);
  const params = new URLSearchParams(q ?? "");
  useEffect(() => {
    if (parts.length === 0) go("/chats", true);
  }, [parts.length, go]);

  const [a, b, c] = parts;
  let rail = "chats";
  let body: ReactNode = null;
  switch (a) {
    case "chats":
      body = <ChatsScreen chatId={b} info={params.get("info") === "1"} task={params.get("task") ?? ""} />;
      break;
    case "needs": // old links: questions live on the Board's cards now (ui/needsyoubadge.tsx)
      rail = "board";
      body = <NeedsRedirect id={b} />;
      break;
    case "tasks": // the board has every chat's tasks (ui/needsyoubadge.tsx)
      rail = "board";
      body = <TasksRedirect id={b} task={params.get("task") ?? ""} />;
      break;
    case "board":
      rail = "board";
      body = <BoardScreen search={q ?? ""} />;
      break;
    case "memory":
      rail = "memory";
      body = <MemoryScreen filter={params.get("f") ?? "team"} scopeId={params.get("id") ?? ""} />;
      break;
    case "integrations": // old links: integrations now live in Settings
      rail = "settings";
      body = <SettingsScreen section={b ?? "apps"} id={c} />;
      break;
    case "people":
      rail = "people";
      body = <PeopleScreen />;
      break;
    case "agents":
      rail = "people";
      if (b === "new") body = <AddAgentScreen />;
      else if (c === "watch") body = <WatchScreen id={b} chat={params.get("chat") ?? ""} />;
      else body = <ProfileScreen id={b} />;
      break;
    case "settings":
      rail = "settings";
      body = <SettingsScreen section={b ?? "server"} id={c} />;
      break;
    case "search":
      body = <SearchScreen q={params.get("q") ?? ""} />;
      break;
    case "metrics": // how each model performed (screens/Metrics.tsx)
      rail = "metrics";
      body = <MetricsScreen />;
      break;
    default:
      body = <ChatsScreen />;
  }
  return <Shell rail={rail}>{body}</Shell>;
}

function Shell({ rail, children }: { rail: string; children: ReactNode }) {
  const { go, path, chats, me, who } = useStore();
  const phone = usePhone();
  const back = phone ? phoneBack(path) : null;
  const needsYou = useNeedsYouCount();
  const lowCredits = useLowCredits();
  const [noteHidden, setNoteHidden] = useState(false);
  const unread = chats.filter((c) => c.unread && c.members.some((m) => m.type === "user" && m.id === me.id)).length;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        go("/search");
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [go]);
  const item = (k: string, icon: string, label: string, to: string, badge = 0, tip = label) => (
    <a
      className={rail === k ? "on" : ""}
      aria-label={label}
      title={tip}
      href={to}
      onClick={(e) => {
        e.preventDefault();
        go(to);
      }}
    >
      <Icon n={icon} size="lg" />
      {badge > 0 && <span className="badge">{badge > 99 ? "99+" : badge}</span>}
    </a>
  );
  return (
    <div className={"app-root" + (back ? " has-detail" : "")}>
      <RailFrame>
        <span className="wordmark rail-wordmark" title="RecursicaChat" style={{ cursor: "pointer" }} onClick={() => go("/chats")}>Recursica<br />Chat</span>
        {item("chats", "chat", "Chats", "/chats", unread)}
        <span className="rail-numbered">
          {item("board", "layers", "Board", "/board")}
          <NeedsYouNumber n={needsYou} />
        </span>
        {item("memory", "memory", "Memory", "/memory")}
        {item("people", "users", "People and agents", "/people")}
        {item("metrics", "signal", "Metrics", "/metrics")}
        <AppLinks />
        {phone && <PhoneMore rail={rail} />}
        <div className="bottom">
          {item("settings", "gear", "Settings", lowCredits ? "/settings/credits" : "/settings/server", lowCredits ? 1 : 0)}
          <span className="me" title={`${who(me.id)} (you)`} onClick={() => go("/settings/server")}>
            <UserAv u={me} size={40} dot />
          </span>
        </div>
      </RailFrame>
      {children}
      <Reconnecting />
      {lowCredits && !noteHidden && (
        <div className="credit-note" role="status">
          <span>{lowCredits.empty ? "AI credits are used up." : `AI credits are running low: ${Math.round(lowCredits.usedPct)}% used.`}</span>
          <a href="/settings/credits" onClick={(e) => { e.preventDefault(); go("/settings/credits"); }}>Top up</a>
          <button aria-label="Hide" onClick={() => setNoteHidden(true)}><Icon n="x" size="sm" /></button>
        </div>
      )}
      {back && <PhoneBack to={back} />}
    </div>
  );
}

/** Owners of a hosted workspace: the credits summary when it's low or empty, else null. */
function useLowCredits(): { usedPct: number; empty: boolean } | null {
  const { hosted, me } = useStore();
  const [low, setLow] = useState<{ usedPct: number; empty: boolean } | null>(null);
  useEffect(() => {
    if (!hosted || me.role !== "owner") return;
    const check = () =>
      api
        .get<{ usedPct?: number; low: boolean; empty: boolean }>("/api/hosting/credits")
        .then((c) => setLow(c.low || c.empty ? { usedPct: c.usedPct ?? 80, empty: c.empty } : null))
        .catch(() => {});
    check();
    const t = setInterval(check, 5 * 60_000);
    return () => clearInterval(t);
  }, [hosted, me.role]);
  return low;
}

/** The rail is a fixed 72px column; screens render the rest of the grid. */
function RailFrame({ children }: { children: ReactNode }) {
  return <aside className="rail rail-fixed">{children}</aside>;
}
