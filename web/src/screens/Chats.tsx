// SPDX-License-Identifier: AGPL-3.0-only
// Chat list, conversation, composer with @mentions, group info drawer, new chat.
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as RKE, type ReactNode, cloneElement, isValidElement, type ReactElement } from "react";
import { useWriteField, WriteField, WriteLine } from "../ui/writeto.tsx";
import { afterAll, isOver, OVER_TEXT } from "../writeto.ts";
import { useQuestionJump, useToQuestion } from "../ui/questionlink.tsx";
import { QuestionPicture } from "../ui/questionpicture.tsx";
import { FileChips, UPLOAD_ACCEPT } from "../ui/files.tsx";
import { RemovedFiles } from "../ui/removedfiles.tsx";
import { api, ApiError, type Agent, type Approval, type Chat, type Member, type Message, type Task } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { CardInChat, useCardLinks } from "../ui/cardinchat.tsx";
import { Markdown } from "../ui/Markdown.tsx";
import { plainTimes } from "../localtime.ts";
import { CallPreview, previewOf } from "../ui/toolpreview.tsx";
import { WithTimes } from "../ui/localtime.tsx";
import { allFilled, fillStarter, mentionsAttachment, placeholdersIn, previewParts, startersFor } from "../agentstarters.ts";
import { addFiles, leftOutNotice } from "../attachlimit.ts";
import { draftKey, useDraft } from "../keptdrafts.ts";
import { WatchAgent, WatchButton, watchPath } from "./WatchEntry.tsx";
import { DirectMessageClosedBar, agentDirectMessagesOn } from "./AgentChannel.tsx";
import { AnswerRows, StatusMessage, useAgentVoice } from "../ui/agentvoice.tsx";
import { MessageButtons } from "../ui/messagebuttons.tsx";
import { answered, stopping } from "../agentvoice.ts";
import { authorKey, bubbleAgent, bubbleRuns } from "../bubblegroups.ts";
import { VersionLine } from "../ui/groupversions.tsx";
import { StoryButton, StoryPanel, useStoryJump } from "../ui/storypanel.tsx";
import { ChatQuestion } from "../ui/chatquestion.tsx";
import { questionOf } from "../chatquestion.ts";
import { useAgentsWaiting } from "../ui/waitingforyou.tsx";
import { agentNow, waitsForPerson, windsDown, type Now } from "../agentsnow.ts";
import { goesOn, inOrder, withMessage } from "../worklast.ts";
import { AnswersInChat, answersIn, UndoBring } from "../ui/answersinchat.tsx";
import { Silent, WorkClock } from "../ui/workclock.tsx";
import { ChatWork, GroupAbove, useChatGroups } from "../ui/chatwork.tsx";
import type { Waits } from "../waitingforyou.ts";
import { boardOf, boardUrl, NO_FILTERS } from "../board.ts";
import { isPhone, usePhone } from "../phone.ts";
import { PlanCard } from "../ui/plancard.tsx";
import { askedLater, questionLists } from "../questionsaid.ts";
import { useChatScroll } from "../ui/chatscroll.ts";
import { jobTip, nameLine } from "../agentname.ts";
import { MentionedAgents } from "../ui/mention.tsx";
import { NotInChatNote } from "../ui/notinchat.tsx";
import { AddAgent, useAddsInChat } from "../ui/addagent.tsx";
import { PLAN_WORD } from "../planword.ts";
import {
  AgentAv,
  Cluster,
  Empty,
  Filters,
  Icon,
  MemberAv,
  Modal,
  StatusPill,
  UserAv,
  dayLabel,
  fullTime,
  hhmm,
  shortWhen,
  statusLabel,
  tintVars,
  vis,
  withMentions,
} from "../ui/ui.tsx";

// ================================================================ list column
type ChatFilter = "all" | "groups" | "agents" | "people" | "archived";

export function chatTitle(c: Chat, agent: (id: string) => Agent | undefined): string {
  if (c.kind === "dm") {
    const a = c.members.find((m) => m.type === "agent");
    return (a && agent(a.id)?.name) || c.name;
  }
  return c.name;
}

export function ChatAvatar({ c, size = 48 }: { c: Chat; size?: number }) {
  const { agent } = useStore();
  if (c.kind === "dm") {
    const m = c.members.find((x) => x.type === "agent");
    if (m) return <AgentAv a={agent(m.id)} size={size} />;
  }
  return <Cluster members={c.members} size={size} />;
}

/** Markdown to plain text for one-line previews. */
function plainMd(s: string): string {
  return plainTimes(s)
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~|`)(?=\S)([^\n]*?\S)\1/g, "$2")
    .replace(/^\s*\|?[-:| ]+\|?\s*$/gm, " ")
    .replace(/\|/g, " ");
}

export function ChatList({ active }: { active?: string }) {
  const { chats, agent, user, me, go, who: whoIs } = useStore();
  const [filter, setFilter] = useState<ChatFilter>("all");
  const [q, setQ] = useState("");
  const [menu, setMenu] = useState<"" | "group">("");
  // archived chats leave the list; the Archived filter shows them
  const [archived, setArchived] = useState<Chat[]>([]);
  useEffect(() => {
    if (filter === "archived")
      api
        .get("/api/archived")
        .then((r) => setArchived(r.chats))
        .catch(() => setArchived([]));
  }, [filter, chats]);
  const shown = (filter === "archived" ? archived : chats).filter((c) => {
    const hasAgent = c.members.some((m) => m.type === "agent");
    if (filter === "groups") return c.kind === "group";
    if (filter === "agents") return c.kind === "dm" || c.kind === "agents";
    if (filter === "people") return !hasAgent;
    return true;
  });
  const preview = (c: Chat): ReactNode => {
    const m = c.last;
    if (!m) return c.kind === "agents" ? "Agents only" : "No messages yet";
    let who = "";
    if (m.authorType === "user") who = m.authorId === me.id ? "You" : whoIs(m.authorId);
    if (m.authorType === "agent" && c.kind !== "dm") who = agent(m.authorId)?.name ?? "";
    const text =
      m.kind === "plan" ? `${PLAN_WORD}: ${m.body}` : m.kind === "memory" ? `Saved to memory: ${m.body}` : m.kind === "approval" ? m.body : (m.authorType === "agent" ? plainMd(m.body) : plainTimes(m.body)).replace(/\s+/g, " ");
    return who ? `${who}: ${text}` : text;
  };
  return (
    <div className="list">
      <div className="list-top">
        <h2>
          Chats
          <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            {/* the one way to start a chat: a group, of one other member or more */}
            <button className="btn icon soft" aria-label="New chat" title="New chat" onClick={() => setMenu("group")}>
              <Icon n="plus" />
            </button>
          </span>
        </h2>
        <form
          className="search"
          onSubmit={(e) => {
            e.preventDefault();
            go(`/search?q=${encodeURIComponent(q)}`);
          }}
        >
          <Icon n="search" size="sm" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search" />
          <kbd>⌘K</kbd>
        </form>
      </div>
      <Filters
        value={filter}
        onChange={setFilter}
        options={[
          ["all", "All"],
          ["groups", "Groups"],
          ["agents", "Agents"],
          ["people", "People"],
          ["archived", "Archived"],
        ]}
      />
      <div className="scroll">
        {shown.length === 0 && (
          <div className="small muted" style={{ padding: "20px 24px" }}>
            {filter === "archived" ? "No archived chats." : chats.length === 0 ? "No chats yet. Start one with the + button." : "Nothing here."}
          </div>
        )}
        {shown.map((c) => (
          <div key={c.id} className={"row-chat" + (c.id === active ? " on" : "")} onClick={() => go(`/chats/${c.id}`)}>
            <ChatAvatar c={c} />
            <div className="mid">
              <div className="t">
                <b>{chatTitle(c, agent)}</b>
                <time title={fullTime(c.last?.ts ?? c.createdAt)}>{shortWhen(c.last?.ts ?? c.createdAt)}</time>
              </div>
              <div className="b">
                <span className="p">{preview(c)}</span>
                {!!c.unread && c.id !== active && c.members.some((m) => m.type === "user" && m.id === me.id) && <span className={"unread" + (c.last?.kind === "approval" ? " ask" : "")}>{c.unread}</span>}
              </div>
            </div>
          </div>
        ))}
      </div>
      {menu === "group" && <NewChatModal onClose={() => setMenu("")} />}
    </div>
  );
}

// ================================================================ screen
export function ChatsScreen({ chatId, info, task }: { chatId?: string; info?: boolean; task?: string }) {
  const { chats, go } = useStore();
  const cardLinks = useCardLinks(chatId); // a card opens over the chat (ui/cardinchat.tsx)
  const phone = usePhone(); // a phone shows the list first
  useEffect(() => {
    if (!chatId && chats.length && !phone) go(`/chats/${chats[0].id}`, true);
  }, [chatId, chats, go, phone]);
  return (
    <div className={"main" + (info && chatId ? " drawer" : "")} onClickCapture={cardLinks}>
      <ChatList active={chatId} />
      {chatId ? (
        <Conversation key={chatId} chatId={chatId} info={!!info} />
      ) : (
        <div className="big-empty">
          <Empty icon="chat">Pick a chat, or start a new one.</Empty>
        </div>
      )}
      {chatId && task && <CardInChat key={task} chatId={chatId} id={task} />}
    </div>
  );
}

// ================================================================ first steps
/**
 * Shown until a person has written in the chat: one tap starts a real conversation. The starters are
 * the agent's own, or the generic ones (../agentstarters.ts). A starter without [placeholders] sends at
 * once; one with them opens StarterDialog to fill them in first.
 */
function StartHere({ chatId, agents }: { chatId: string; agents: Agent[] }) {
  const { go, fail, me } = useStore();
  const [busy, setBusy] = useState(false);
  // the starter being filled in, kept with its blanks (keptdrafts.ts) so a reload opens it again
  const [kept, setFilling] = useDraft(draftKey(me.id, chatId, "starter"), "");
  const lead = agents[0];
  const filling = kept && startersFor(lead).includes(kept) ? kept : "";
  // in a group with several agents, ask the first one by name
  const prefix = agents.length > 1 ? `@${lead.handle} ` : "";
  const ask = async (idea: string) => {
    if (busy) return;
    if (placeholdersIn(idea).length) return setFilling(idea);
    const body = prefix + idea;
    setBusy(true);
    try {
      await api.post(`/api/chats/${chatId}/messages`, { body });
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };
  return (
    <div className="start-here" style={tintVars(lead)}>
      <div className="start-head">
        <AgentAv a={lead} size={56} dot={false} />
        <div>
          <div className="start-title">Try asking {lead.name}</div>
          <div className="small muted">Tap one to send it, or to fill in its blanks first. Or write your own below.</div>
        </div>
      </div>
      <div className="start-ideas">
        {startersFor(lead).map((i) => (
          <button key={i} className="start-idea" disabled={busy} onClick={() => ask(i)} title={placeholdersIn(i).length ? "Fill in the blanks, then send" : "Send"}>
            {i}
            <Icon n={placeholdersIn(i).length ? "edit" : "send"} size="sm" />
          </button>
        ))}
      </div>
      {filling && <StarterDialog chatId={chatId} starter={filling} prefix={prefix} agentName={lead.name} onClose={() => setFilling("")} />}
      <div className="start-more">
        <button className="btn sm ghost" onClick={() => go("/agents/new")}>
          <Icon n="plus" size="sm" /> Add another agent
        </button>
        <button className="btn sm ghost" onClick={() => go("/people")}>
          <Icon n="users" size="sm" /> Invite a teammate
        </button>
      </div>
    </div>
  );
}

/**
 * A starter with [placeholders]: one labeled field per placeholder, labeled with the placeholder's
 * text, a live preview of the finished message, and Send once every field is filled. Enter moves to
 * the next field, and in the last field sends. Cancel sends nothing. A starter that mentions an
 * attachment ("the attached persona") also offers Attach.
 */
function StarterDialog({ chatId, starter, prefix, agentName, onClose }: { chatId: string; starter: string; prefix: string; agentName: string; onClose: () => void }) {
  const { fail, me } = useStore();
  const labels = useMemo(() => placeholdersIn(starter), [starter]);
  const [values, setValues] = useDraft<Record<string, string>>(draftKey(me.id, chatId, `starter:${starter}`), {});
  const [files, setFiles] = useState<File[]>([]);
  const [leftOut, setLeftOut] = useState("");
  const [busy, setBusy] = useState(false);
  const fields = useRef<(HTMLInputElement | null)[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const attach = mentionsAttachment(starter);
  const ready = allFilled(labels, values) && !busy;
  const send = async () => {
    if (!ready) return;
    const body = prefix + fillStarter(starter, values);
    setBusy(true);
    try {
      if (files.length) await api.upload(`/api/chats/${chatId}/files`, files, body);
      else await api.post(`/api/chats/${chatId}/messages`, { body });
      setValues({});
      onClose();
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };
  const onKey = (k: number) => (e: RKE<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (k < labels.length - 1) fields.current[k + 1]?.focus();
    else send();
  };
  return (
    <Modal
      title={`Ask ${agentName}`}
      sub="Fill in the blanks, then send."
      onClose={onClose}
      width={520}
      footer={
        <>
          {attach && (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                accept={UPLOAD_ACCEPT}
                hidden
                data-testid="starter-files"
                onChange={(e) => {
                  const added = addFiles(files, Array.from(e.target.files ?? []));
                  setFiles(added.files);
                  setLeftOut(leftOutNotice(added.left));
                  e.target.value = "";
                }}
              />
              <button className="btn ghost" onClick={() => picker.current?.click()} disabled={busy}>
                <Icon n="file" size="sm" /> Attach
              </button>
            </>
          )}
          <div className="grow" />
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={send} disabled={!ready} data-testid="starter-send">
            <Icon n="send" size="sm" /> Send
          </button>
        </>
      }
    >
      <div className="starter-dlg">
        {labels.map((l, k) => (
          <div key={l} className="starter-field">
            <label className="label" htmlFor={`starter-${k}`}>
              {l[0].toUpperCase() + l.slice(1)}
            </label>
            <input
              id={`starter-${k}`}
              ref={(el) => {
                fields.current[k] = el;
              }}
              className="input"
              value={values[l] ?? ""}
              autoFocus={k === 0}
              enterKeyHint={k === labels.length - 1 ? "send" : "next"}
              onChange={(e) => setValues((v) => ({ ...v, [l]: e.target.value }))}
              onKeyDown={onKey(k)}
            />
          </div>
        ))}
        {attach && leftOut && (
          <div className="small muted" role="status" data-testid="files-left-out">
            {leftOut}
          </div>
        )}
        {attach && files.length > 0 && (
          <div className="file-chips">
            {files.map((f, k) => (
              <span key={k} className="file-chip">
                <span className="file-name">{f.name}</span>
                <button className="btn icon ghost sm" aria-label={`Remove ${f.name}`} onClick={() => setFiles((l) => l.filter((_, j) => j !== k))}>
                  <Icon n="x" size="sm" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="starter-preview" aria-live="polite">
          <div className="small muted">Your message</div>
          <div data-testid="starter-preview">
            {prefix}
            {previewParts(starter, values).map((p, k) => (p.blank ? <span key={k} className="blank">{p.text}</span> : <span key={k}>{p.text}</span>))}
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ================================================================ conversation
function Conversation({ chatId, info }: { chatId: string; info: boolean }) {
  const { agent, user, me, go, fail, reloadChats, who } = useStore();
  const [chat, setChat] = useState<Chat | null>(null);
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [more, setMore] = useState(false);
  const [approvals, setApprovals] = useState<Record<string, Approval>>({});
  const [typing, setTyping] = useState<Set<string>>(new Set());
  const [err, setErr] = useState("");
  const threadRef = useRef<HTMLDivElement>(null);
  // where the list sits: at the newest message, or where the reader scrolled up to (ui/chatscroll.ts)
  const { stick, settle, onScroll } = useChatScroll(chatId, threadRef);
  const readTimer = useRef<number | undefined>(undefined);
  // the Story panel (ui/storypanel.tsx): beside the chat in place of Info, and its jump to a message
  const [story, setStory] = useState(false);
  const jump = useStoryJump({ chatId, msgs, setMsgs, setMore, threadRef, stick });
  useEffect(() => {
    if (info) setStory(false);
  }, [info]);

  const markRead = useCallback(() => {
    clearTimeout(readTimer.current);
    readTimer.current = window.setTimeout(() => {
      api
        .post(`/api/chats/${chatId}/read`)
        .then(() => reloadChats())
        .catch(() => {});
    }, 300);
  }, [chatId, reloadChats]);

  const load = useCallback(async () => {
    try {
      const [c, m, ap] = await Promise.all([api.get(`/api/chats/${chatId}`), api.get(`/api/chats/${chatId}/messages?limit=100`), api.get("/api/approvals")]);
      setChat(c.chat);
      // `work`: work that goes on and began before these messages
      setMsgs([...(m.work ?? []), ...m.messages]);
      setMore(m.messages.length >= 100);
      setApprovals(Object.fromEntries((ap.approvals as Approval[]).map((a) => [a.id, a])));
      markRead();
      // the dots that are on now, and no others: a page that lost its connection missed that some went off
      const { typing: on } = await api.get(`/api/chats/${chatId}/typing`).catch(() => ({ typing: [] }));
      setTyping(new Set(on.map((x: any) => x.agentId)));
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [chatId, markRead]);
  useEffect(() => {
    load();
  }, [load]);

  useBus((e) => {
    if (e.type === "hello") load();
    if (e.type === "message" && e.chatId === chatId) {
      setMsgs((l) => (l.some((x) => x.id === e.message.id) ? l : [...l, e.message]));
      if (e.message.authorType === "agent")
        setTyping((t) => {
          const n = new Set(t);
          n.delete(e.message.authorId);
          return n;
        });
      markRead();
    }
    // work that ends takes its place at the end of the chat, with a later time: it's read here too
    if (e.type === "message_updated" && e.chatId === chatId && msgs.some((x) => x.id === e.message.id && x.ts < e.message.ts)) markRead();
    if (e.type === "message_updated" && e.chatId === chatId) setMsgs((l) => (l.some((x) => x.id === e.message.id) ? withMessage(l, e.message) : l));
    if (e.type === "typing" && e.chatId === chatId)
      setTyping((t) => {
        const n = new Set(t);
        if (e.on) n.add(e.agentId);
        else n.delete(e.agentId);
        return n;
      });
    if (e.type === "approval") setApprovals((m) => ({ ...m, [e.approval.id]: e.approval }));
    if (e.type === "chat" && e.chat.id === chatId) setChat((c) => ({ ...(c ?? e.chat), ...e.chat }));
  });

  // what waits, what runs, and where each of them stands (worklast.ts)
  const { waiting, tasks } = useAgentsWaiting(chatId);
  const order = useMemo(() => inOrder(msgs, tasks), [msgs, tasks]);
  const asked = useQuestionJump({ chatId, msgs, tasks, threadRef, stick });
  const toQuestion = useToQuestion();
  const groups = useChatGroups(chatId);
  const winding = useMemo(() => new Set([...typing].filter((id) => windsDown(id, msgs, true))), [msgs, typing]);
  const chatWork = useMemo(() => ({ msgs, tasks, groups, winding }), [msgs, tasks, groups, winding]);
  // stay at the newest message, or at the reader's spot, as the messages change
  useLayoutEffect(settle, [order, typing]);
  const loadEarlier = async () => {
    if (!msgs.length) return;
    try {
      const el = threadRef.current;
      const h = el?.scrollHeight ?? 0;
      // work that began long ago is in the list already, and isn't where the list begins
      const first = msgs.find((m) => !goesOn(m)) ?? msgs[0];
      const r = await api.get(`/api/chats/${chatId}/messages?limit=100&before=${first.ts}`);
      stick.current = false;
      setMsgs((l) => [...(r.messages as Message[]).filter((m) => !l.some((x) => x.id === m.id)), ...l].sort((a, b) => a.ts - b.ts));
      setMore(r.messages.length >= 100);
      requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight - h));
    } catch (e) {
      fail(e);
    }
  };

  if (err)
    return (
      <div className="big-empty">
        <Empty icon="alert">{err}</Empty>
      </div>
    );
  if (!chat) return <div className="convo" />;

  const agentsHere = chat.members.filter((m) => m.type === "agent").map((m) => agent(m.id)).filter(Boolean) as Agent[];
  const people = chat.members.filter((m) => m.type === "user");
  const dmAgent = chat.kind === "dm" ? agentsHere[0] : undefined;
  const title = chatTitle(chat, agent);
  const doing = new Map(agentsHere.map((a) => [a.id, agentNow(a.id, msgs, tasks, typing.has(a.id))]));
  // work that shows its clock needs no dots beside it
  const dots = [...typing].filter((id) => !winding.has(id) && !waitsForPerson(id, msgs, tasks) && !msgs.some((m) => m.authorId === id && goesOn(m) && (m.meta.clock.since || stopping(m.meta))));
  // each agent's job is its name's tooltip
  const memberNames = [
    ...[...people].sort((x) => (x.id === me.id ? -1 : 1)).map((m) => <span key={m.id}>{m.id === me.id ? "You" : who(m.id)}</span>),
    ...agentsHere.map((a) => (
      <span key={a.id} title={jobTip(a)}>
        {a.name}
      </span>
    )),
  ].flatMap((n, i) => (i ? [", ", n] : [n]));

  return (
    <>
      <div className="convo">
        <div className="convo-head">
          {dmAgent ? <AgentAv a={dmAgent} size={44} onClick={() => go(`/agents/${dmAgent.id}`)} /> : <Cluster members={chat.members} size={44} />}
          <div style={{ cursor: "pointer", minWidth: 0 }} onClick={() => (dmAgent ? go(`/agents/${dmAgent.id}`) : go(`/chats/${chatId}?info=1`))}>
            <h3>{title}</h3>
            <div className="sub">
              {dmAgent
                ? `${dmAgent.roleTitle || "Agent"}${doing.get(dmAgent.id) ? "" : ` · ${statusLabel(dmAgent.status).toLowerCase()}`}`
                : chat.kind === "agents"
                  ? "Agents only · you can read and join"
                  : memberNames}
            </div>
          </div>
          <div className="right">
            <StoryButton
              show={agentsHere.length > 0}
              open={story}
              onClick={() => {
                setStory((s) => !s);
                if (info) go(`/chats/${chatId}`);
              }}
            />
            <WatchButton chatId={chat.id} agents={agentsHere} />
            <button className="btn icon ghost" aria-label="Board" title="This chat's tasks on the board" onClick={() => go(boardOf(chatId))}>
              <Icon n="board" />
            </button>
            <button className="btn icon ghost" aria-label="Memory" title="Memory" onClick={() => go(`/memory?f=chat&id=${chatId}`)}>
              <Icon n="memory" />
            </button>
            <button className="btn icon ghost" aria-label="Info" title="Info" onClick={() => go(info ? `/chats/${chatId}` : `/chats/${chatId}?info=1`)}>
              <Icon n="more" />
            </button>
          </div>
        </div>
        {agentsHere.length > 0 && !dmAgent && <NowStrip agents={agentsHere} chatId={chat.id} waiting={waiting} doing={doing} />}
        {dmAgent && <NowStrip agents={[dmAgent]} chatId={chat.id} waiting={waiting} doing={doing} onlyNews />}
        <WriteField chatId={chat.id}>
        <div className="thread" ref={threadRef} onScroll={onScroll} onScrollCapture={asked.seen}>
          {more && (
            <button className="btn sm ghost" style={{ alignSelf: "center" }} onClick={loadEarlier}>
              Load earlier messages
            </button>
          )}
          {msgs.length === 0 && (
            <div className="when" style={{ marginTop: 40 }}>
              {dmAgent ? `Say hi to ${dmAgent.name}.` : agentsHere.length === 1 ? `Say hi to ${agentsHere[0].name}.` : agentsHere.length ? "Mention an agent with @ to get it started, or @all to ask everyone." : "No messages yet."}
            </div>
          )}
          <ChatWork.Provider value={chatWork}>
            <Thread msgs={order.list} moved={order.moved} chat={chat} approvals={approvals} />
          </ChatWork.Provider>
          {chat.kind !== "agents" && agentsHere.length > 0 && typing.size === 0 && !msgs.some((m) => m.authorType === "user") && (
            <StartHere chatId={chat.id} agents={agentsHere} />
          )}
          {dots.map((id) => {
            const a = agent(id);
            return (
              <div key={id} className="m gap" style={tintVars(a)}>
                <AgentAv a={a} size={40} dot={false} />
                <div className="stackm">
                  <div className="typing-b" aria-label={`${a?.name ?? "Agent"} is typing`}>
                    <i />
                    <i />
                    <i />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        {asked.news && (
          <div className="new-question">
            <button type="button" className="btn sm primary" data-new-question onClick={() => toQuestion(asked.news!)}>
              New question
            </button>
          </div>
        )}
        {chat.archivedAt ? (
          <ArchivedBar chat={chat} />
        ) : chat.kind === "dm" && !agentDirectMessagesOn() ? (
          <DirectMessageClosedBar chat={chat} agent={dmAgent} />
        ) : (
          <>
          <VersionLine chatId={chat.id} />
          <Composer
            chat={chat}
            agents={agentsHere}
            onOpenInfo={() => go(`/chats/${chatId}?info=1`)}
            placeholder={
              chat.kind === "agents"
                ? "Step in and reply…"
                : dmAgent
                  ? `Message ${dmAgent.name}…`
                  : agentsHere.length === 1
                    ? `Message ${agentsHere[0].name}…`
                    : agentsHere.length > 1
                      ? "Message the group. @name asks one agent, @all asks everyone…"
                      : `Message ${title}…`
            }
          />
          </>
        )}
        </WriteField>
      </div>
      {info && <GroupInfo chat={chat} onClose={() => go(`/chats/${chatId}`)} />}
      {story && !info && <StoryPanel chatId={chat.id} onJump={jump} onClose={() => setStory(false)} />}
    </>
  );
}

/** `onlyNews`: nothing for an agent that is just ready, as in a direct chat, whose head says that. */
function NowStrip({ agents: raw, chatId, waiting, doing, onlyNews }: { agents: Agent[]; chatId: string; waiting: Map<string, Waits>; doing: Map<string, Now | undefined>; onlyNews?: boolean }) {
  const { go, pending } = useStore();
  const toQuestion = useToQuestion();
  const small = usePhone(); // only the agent, the step and the time; a tap does what "Watch" does
  // an agent that is free but has a card in Needs you waits for an answer: it isn't "ready" (waitingforyou.ts)
  // and one whose service works for it says so, from the same clock as its work in the chat (agentsnow.ts)
  const now = (a: Agent) => (["idle", "sleeping"].includes(vis(a.status)) && !(["silent", "next"].includes(doing.get(a.id)?.kind ?? "") && waiting.has(a.id)) ? doing.get(a.id) : undefined);
  const waits = (a: Agent) => (["idle", "sleeping"].includes(vis(a.status)) && !now(a) ? waiting.get(a.id) : undefined);
  // a gateway approval doesn't change the agent's state, so look at what's pending too
  const agents = raw.map((a) =>
    pending.some((p) => p.agentId === a.id) && a.status.state !== "waiting_approval" ? { ...a, status: { ...a.status, state: "waiting_approval" as const } } : a,
  );
  const order = { working: 0, waiting: 1, blocked: 2, idle: 3, sleeping: 4 };
  const rank = (a: Agent) => (["working", "next"].includes(now(a)?.kind ?? "") ? order.working : now(a) ? order.blocked : waits(a) ? order.waiting : order[vis(a.status)]);
  const list = [...agents].sort((a, b) => rank(a) - rank(b)).filter((a) => !onlyNews || rank(a) <= order.blocked);
  if (!list.length) return null;
  return (
    <div className="now">
      <span className="muted">Now</span>
      {list.map((a) => {
        const w = waits(a);
        const d = now(a);
        const v = d ? (d.kind === "silent" ? "blocked" : "working") : w ? "waiting" : vis(a.status);
        const detail = w ? w.says : d?.kind === "silent" ? <Silent at={d.clock!.silent!} /> : d ? (d.on || "working") :
          v === "working" ? a.status.detail || "working" : v === "waiting" ? "needs your OK" : v === "blocked" ? statusLabel(a.status).toLowerCase() : v === "idle" ? "ready" : statusLabel(a.status).toLowerCase();
        const open = () => w ? toQuestion({ id: w.taskId, chatId }) : go(v === "waiting" ? boardOf(chatId) : v === "working" ? watchPath(a.id, chatId) : `/agents/${a.id}`);
        return (
          <span
            key={a.id}
            className="now-pill"
            role="button"
            tabIndex={0}
            aria-label={w ? `${a.name}: ${w.says}` : v === "working" ? `Watch ${a.name}${d?.on ? `, ${d.on}` : ""}` : undefined}
            onClick={open}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              open();
            }}
          >
            <AgentAv a={a} size={30} dot={false} />
            <b title={jobTip(a)}>{a.name}</b>
            <span className={"detail" + (w ? " needs-answer" : "")} style={w ? undefined : v === "blocked" ? { color: "var(--blocked)" } : v === "waiting" ? { color: "var(--waiting)" } : undefined}>
              {detail}
            </span>
            {d?.kind === "working" && <WorkClock c={d.clock} />}
            {/* other work of the same agent waits for an answer, and this one goes on */}
            {d?.kind === "working" && waiting.has(a.id) && (
              <button
                type="button"
                className="linkbtn needs-answer"
                data-now-asks={a.id}
                onKeyDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  toQuestion({ id: waiting.get(a.id)!.taskId, chatId });
                }}
              >
                {waiting.get(a.id)!.says}
              </button>
            )}
            {v === "working" && !small && !waiting.has(a.id) && <span className="go">Watch</span>}
          </span>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- thread rendering
const CENTRED = new Set(["handoff", "memory", "system", "error", "trigger", "service", "status"]);

/** An agent's work bubble (ui/agentvoice.tsx). */
const isWork = (n: ReactNode): n is ReactElement<{ first?: boolean; last?: boolean }> => isValidElement(n) && n.type === StatusMessage;

/** `moved`: the messages that stand at the end, away from their time (worklast.ts): no date goes above them. */
function Thread({ msgs, moved, chat, approvals }: { msgs: Message[]; moved: Set<string>; chat: Chat; approvals: Record<string, Approval> }) {
  const { me } = useStore();
  const later = askedLater(msgs);
  const lists = questionLists(msgs); // the plans that are only a question: its card is in the chat already
  // the agents a service drives, as themselves (ui/agentvoice.tsx); from all the messages, since work that shows
  // on a card isn't among `msgs`, and its plan's list stays hidden all the same
  const voice = useAgentVoice(useContext(ChatWork).msgs);
  const adds = useAddsInChat(chat.id, msgs); // the agent a stopped task needs, and the button that adds it (ui/addagent.tsx)
  const out: ReactNode[] = [];
  // runs of one author's bubbles count only the bubbles shown (bubblegroups.ts)
  const divided = (i: number) => !moved.has(msgs[i].id) && (!msgs[i - 1] || msgs[i].ts - msgs[i - 1].ts > 30 * 60_000 || new Date(msgs[i].ts).toDateString() !== new Date(msgs[i - 1].ts).toDateString());
  const answers = useMemo(() => answersIn(msgs), [msgs]);
  const voices = msgs.map((m) => (lists.has(m.id) ? null : voice(m)));
  const runs = bubbleRuns(
    msgs.map((m, i) => ({
      shown: voices[i] === null ? "hidden" : isWork(voices[i]) ? "bubble" : voices[i] !== undefined || CENTRED.has(m.kind) ? "own" : "bubble",
      author: authorKey(m, approvals[m.meta?.approvalId]?.agentId),
      ts: m.ts,
      divider: divided(i),
    })),
  );
  const addsUnder = (m: Message) => adds(m.id).forEach((a) => out.push(<div key={"add" + a.taskId} className="add-in-chat"><AddAgent taskId={a.taskId} missing={a.missing} /></div>));
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (i) addsUnder(msgs[i - 1]);
    if (divided(i))
      out.push(
        <div key={"w" + m.id} className="when" title={fullTime(m.ts)}>
          {dayLabel(m.ts).replace(/^./, (c) => c.toUpperCase())}
          {m.meta?.originChat && chat.kind === "agents" ? " · hand-off" : ""}
        </div>,
      );
    const voiced = voices[i];
    if (voiced !== undefined) {
      if (voiced) out.push(isWork(voiced) ? cloneElement(voiced, { first: runs[i].first, last: runs[i].last }) : voiced);
      continue;
    }
    if (CENTRED.has(m.kind)) {
      out.push(<CentredNote key={m.id} m={m} />);
      continue;
    }
    out.push(<Bubble key={m.id} m={m} first={runs[i].first} last={runs[i].last} mine={m.authorType === "user" && m.authorId === me.id} dm={chat.kind === "dm"} approvals={approvals} later={later.has(m.id)} />);
  }
  if (msgs.length) addsUnder(msgs[msgs.length - 1]);
  return <AnswersInChat.Provider value={answers}>{out}</AnswersInChat.Provider>;
}

/** `later`: a later message carries this one's question too, so its card shows there (questionsaid.ts). */
function Bubble({ m, first, last, mine, dm, approvals, later }: { m: Message; later: boolean; first: boolean; last: boolean; mine: boolean; dm: boolean; approvals: Record<string, Approval> }) {
  const { agent, user, go, who, chat } = useStore();
  const ap = m.kind === "approval" ? approvals[m.meta.approvalId] : undefined;
  const agentId = bubbleAgent(m, ap?.agentId);
  const a = agentId ? agent(agentId) : undefined;
  const u = m.authorType === "user" ? user(m.authorId) : undefined;
  const name = a ? nameLine(a) : u ? who(u.id) : "RecursicaChat";
  const showName = first && !mine && !(dm && a) && m.kind === "text";
  const av = a ? <AgentAv a={a} size={40} dot={false} onClick={() => go(`/agents/${a.id}`)} /> : u ? <UserAv u={u} size={40} /> : <span className="spacer" />;
  const q = a && m.authorType === "agent" && !later ? questionOf(m.meta) : undefined;
  let content: ReactNode;
  if (m.kind === "plan") content = <PlanCard m={m} />;
  else if (m.kind === "approval") content = <ApprovalCard m={m} ap={ap} />;
  else if (a && m.meta?.picture?.alone) content = null;
  else
    content = (
      <div className={"bub" + (a ? " agent md-bub" : "") + (last ? " tail" : "")} data-answers={m.meta?.answers?.commentId ?? m.meta?.answers?.messageId}>
        {(m.meta?.answers?.asked ?? m.meta?.about?.line) && <span className="answers-what" data-about>{m.meta.answers?.asked ?? m.meta.about.line}</span>}
        <MentionedAgents.Provider value={m.mentioned}>{a ? <Markdown text={m.body} /> : withMentions(m.body)}</MentionedAgents.Provider>
      </div>
    );
  return (
    <div data-msg-id={m.id} className={"m" + (mine ? " me" : "") + (first ? " gap" : "")} style={tintVars(a)}>
      {!mine && (last ? av : <span className="spacer" />)}
      <div className="stackm">
        {showName && <span className="name">{name}</span>}
        {m.kind === "text" && <GroupAbove m={m} />}
        {q ? <ChatQuestion q={q} chatId={m.chatId} agent={a!} said={m.body} changing={!!m.meta.changing} bubble={content} rows={<AnswerRows m={m} />} /> : content}
        {a && m.meta?.picture && (
          <div className="msg-pic">
            <QuestionPicture picture={m.meta.picture} />
          </div>
        )}
        {!q && a && m.authorType === "agent" && <AnswerRows m={m} />}
        {!q && a && <MessageButtons m={m} />}
        {a && <UndoBring m={m} here={!!chat(m.chatId)?.members.some((x) => x.type === "agent" && x.id === m.meta?.brought?.agentId)} />}
        <FileChips files={m.meta?.files} />
        <RemovedFiles files={m.meta?.removedFiles} />
        {mine && <NotInChatNote m={m} />}
        {last && (
          <span className="meta">
            <time title={fullTime(m.ts)}>{hhmm(m.ts)}</time>
            {m.meta?.handoff && " · handed over"}
            {a && m.authorType === "agent" && (
              <>
                {" · "}
                <button className="linkbtn" title={`Watch ${a.name} work`} onClick={() => go(watchPath(a.id, m.chatId))}>
                  Watch
                </button>
              </>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

function CentredNote({ m }: { m: Message }) {
  const { agent, go } = useStore();
  if (m.kind === "handoff") {
    const from = agent(m.meta.from);
    const to = agent(m.meta.to);
    return (
      <div className="pill-c click" title="Open the agents chat" onClick={() => m.meta.agentsChat && go(`/chats/${m.meta.agentsChat}`)}>
        {from && <AgentAv a={from} size={28} dot={false} />}
        <span style={{ maxWidth: 460, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.body}</span>
        <Icon n="arrow" size="sm" />
        {to && <AgentAv a={to} size={28} dot={false} />}
        {m.meta.hop ? <span className="muted small">hand-off {m.meta.hop} of 5</span> : null}
      </div>
    );
  }
  if (m.kind === "memory") {
    const by = agent(m.meta.by);
    return (
      <div className="pill-c click" onClick={() => go(`/memory?f=${m.meta.scope === "chat" ? "chat" : m.meta.scope === "agent" ? "agent" : "team"}${m.meta.scope === "agent" && m.meta.by ? `&id=${m.meta.by}` : m.meta.scope === "chat" ? `&id=${m.chatId}` : ""}`)}>
        {by ? <AgentAv a={by} size={28} dot={false} /> : <Icon n="memory" size="sm" className="ic-sm" />}
        Saved to memory: {m.body}
      </div>
    );
  }
  if (m.kind === "trigger")
    return (
      <div className="pill-c note">
        <Icon n="zap" size="sm" className="ic-sm" />
        {m.meta.replay ? "Replayed: " : ""}
        <span><WithTimes text={m.body} /></span>
      </div>
    );
  if (m.kind === "error")
    return (
      <div className="pill-c err">
        <Icon n="alert" size="sm" className="ic-sm" />
        {m.body}
      </div>
    );
  const guard = m.authorType === "agent" ? agent(m.authorId) : undefined;
  return (
    <div className={"pill-c" + (m.meta.reason === "hop_limit" ? " warn" : " note")}>
      {guard ? <AgentAv a={guard} size={28} dot={false} /> : <Icon n="flag" size="sm" className="ic-sm" />}
      <span><WithTimes text={m.body} /></span>
    </div>
  );
}

// ---------------------------------------------------------------- cards
export function TaskBox({ t, onToggle }: { t: Pick<Task, "status">; onToggle?: () => void }) {
  const cls = t.status === "done" ? "box ok" : t.status === "working" || t.status === "checking" ? "box run" : t.status === "needs_you" ? "box ask" : t.status === "cancelled" ? "box cancelled" : "box";
  return (
    <span
      className={cls + (onToggle ? " click" : "")}
      role={onToggle ? "checkbox" : undefined}
      aria-checked={t.status === "done"}
      onClick={(e) => {
        e.stopPropagation();
        onToggle?.();
      }}
    >
      {t.status === "done" && <Icon n="check" />}
      {t.status === "cancelled" && <Icon n="x" />}
    </span>
  );
}

export function argsSummary(args: any): string {
  if (args == null) return "";
  if (typeof args !== "object") return String(args);
  const parts = Object.entries(args).map(([k, v]) => `${k}=${typeof v === "string" ? JSON.stringify(v.length > 60 ? v.slice(0, 60) + "…" : v) : JSON.stringify(v)}`);
  return parts.join(", ");
}

export function decisionText(ap: Pick<Approval, "state" | "decision" | "decidedBy">, userName: (id: string) => string): string {
  const by = ap.decidedBy && ap.decidedBy !== "system" ? userName(ap.decidedBy) : "";
  if (ap.state === "approved") return `${ap.decision === "allow_always" ? "Always allowed" : "Approved once"}${by ? ` by ${by}` : ""}`;
  if (ap.state === "denied") return `Denied${by ? ` by ${by}` : ""}`;
  if (ap.state === "expired") return "No answer in time, so no";
  if (ap.state === "cancelled") return "Canceled";
  return "Waiting for you";
}

export async function decide(id: string, decision: "allow_once" | "allow_always" | "deny"): Promise<Approval> {
  return (await api.post(`/api/approvals/${id}/decide`, { decision })).approval;
}

function ApprovalCard({ m, ap }: { m: Message; ap?: Approval }) {
  const { user, fail, toast, isAdmin, who } = useStore();
  const [busy, setBusy] = useState(false);
  const state = (m.meta.state as Approval["state"]) ?? ap?.state ?? "pending";
  const d = ap?.detail ?? {};
  const act = async (decision: "allow_once" | "allow_always" | "deny") => {
    setBusy(true);
    try {
      await decide(m.meta.approvalId, decision);
      toast(decision === "deny" ? "Denied. The agent was told." : "Approved");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const decided = { state, decision: m.meta.decision ?? ap?.decision ?? null, decidedBy: m.meta.decidedBy ?? ap?.decidedBy ?? null };
  return (
    <div className="card" style={{ borderColor: state === "pending" ? "#F3DDAA" : undefined }}>
      <div className="card-h">
        <Icon n="shield" size="sm" style={{ color: state === "pending" ? "var(--waiting)" : "var(--ink-3)" }} />
        {m.body}
      </div>
      <div className="card-b">
        {d.tool && previewOf(d) ? (
          <CallPreview tool={d.tool} args={d.args} preview={previewOf(d)!} />
        ) : d.tool || d.title ? (
          <div style={{ background: "var(--bg)", borderRadius: 14, padding: "10px 12px" }}>
            <code className="tool" style={{ background: "none", padding: 0 }}>
              {d.tool ? `${d.tool}(${argsSummary(d.args)})` : d.title}
            </code>
          </div>
        ) : null}
        <div className="small muted" style={{ marginTop: 8 }}>
          {d.identity ? `as ${d.identity}` : d.sandbox ? `inside its ${d.sandbox} sandbox` : ""}
          {ap ? `${d.identity || d.sandbox ? " · " : ""}asked ${hhmm(ap.createdAt)}` : ""}
        </div>
      </div>
      <div className="card-f">
        {state === "pending" ? (
          <>
            <button className="btn primary sm" disabled={busy} onClick={() => act("allow_once")}>
              Approve once
            </button>
            {isAdmin && (
              <button className="btn sm" disabled={busy} onClick={() => act("allow_always")}>
                {ap?.source === "acp" ? "Always for this agent" : "Always in this chat"}
              </button>
            )}
            <button className="btn sm ghost" disabled={busy} onClick={() => act("deny")}>
              Deny
            </button>
          </>
        ) : (
          <span className={`status ${state === "approved" ? "done" : state === "denied" ? "blocked" : "sleeping"}`}>
            <Icon n={state === "approved" ? "check" : "x"} />
            {decisionText(decided as any, who)}
          </span>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- composer
// a person in the @ list: they're mentioned by username (server/src/profile.ts)
type PersonPick = { person: string; handle: string };
function Composer({ chat, agents, placeholder, onOpenInfo }: { chat: Chat; agents: Agent[]; placeholder: string; onOpenInfo: () => void }) {
  const { fail, me, user, profiles } = useStore();
  // kept per person and chat until it's sent (keptdrafts.ts): a reload or a lost connection keeps it
  // words for a card have a text of their own, so neither is lost (../writeto.ts)
  const write = useWriteField(), to = write?.to ?? null;
  const [text, setText] = useDraft(to ? `${draftKey(me.id, chat.id)}:to:${to.key}` : draftKey(me.id, chat.id), "");
  const [why, setWhy] = useState("");
  const over = useRef(false);
  const [sending, setSending] = useState(false);
  // files to send with the message: PDF, pictures, .txt and .md, and design files (server/src/uploads.ts)
  const [files, setFiles] = useState<File[]>([]);
  // the files a pick left out over the message's limit, said in the box (attachlimit.ts)
  const [leftOut, setLeftOut] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const [mention, setMention] = useState<{ q: string; start: number } | null>(null);
  const [sel, setSel] = useState(0);
  const own = useRef<HTMLTextAreaElement>(null);
  const ta = write?.field ?? own;
  const forQuestion = to?.q?.id;
  useEffect(() => {
    setWhy("");
    over.current = false;
    if (!to) return;
    if (to.begin) setText((t) => (t.includes(to.begin!) ? t : (t.trim() ? `${t.trimEnd()}\n` : "") + to.begin));
    requestAnimationFrame(() => ta.current?.setSelectionRange(ta.current.value.length, ta.current.value.length));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to]);
  // answered or closed by somebody else while the words are written: said at once, and the words stay
  useBus((e) => {
    if (e.type !== "task_comment" || !forQuestion || e.comment?.id !== forQuestion || sending || !(e.comment.answer || e.comment.closed)) return;
    if (to?.key.includes(":note:")) return;
    over.current = true;
    setWhy(OVER_TEXT);
  });

  // Warm the chat's agents when it opens and again when typing starts (at most once a minute),
  // so an agent that went to sleep is already up by the time the message is sent.
  const warmedAt = useRef(0);
  const warm = useCallback(() => {
    if (Date.now() - warmedAt.current < 60_000) return;
    warmedAt.current = Date.now();
    api.post(`/api/chats/${chat.id}/warm`).catch(() => undefined);
  }, [chat.id]);
  useEffect(() => {
    if (!isPhone()) ta.current?.focus(); // a phone would bring up its keyboard
    warmedAt.current = 0;
    warm();
  }, [chat.id, warm]);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = Math.min(el.scrollHeight, 160) + "px";
  }, [text]);

  const matches = useMemo(() => {
    if (!mention) return [];
    const q = mention.q.toLowerCase();
    const list: (Agent | "all" | PersonPick)[] = agents.filter((a) => a.handle.startsWith(q) || a.name.toLowerCase().startsWith(q));
    // @all: every agent in a group answers
    if (chat.kind === "group" && agents.length > 1 && ["all", "everyone"].some((w) => w.startsWith(q))) list.unshift("all");
    // the other people in this chat, by username or full name
    for (const m of chat.members) {
      const p = m.type === "user" && m.id !== me.id ? profiles[m.id] : undefined;
      if (p && (p.handle.startsWith(q) || (user(m.id)?.name ?? "").toLowerCase().startsWith(q))) list.push({ person: m.id, handle: p.handle });
    }
    return list;
  }, [mention, agents, chat.kind, chat.members, me.id, profiles, user]);

  const detect = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const mm = /(^|[^\w@])@([a-z0-9_-]*)$/i.exec(before);
    if (mm) {
      setMention({ q: mm[2], start: caret - mm[2].length - 1 });
      setSel(0);
    } else setMention(null);
  };
  const pick = (a: Agent | "all" | PersonPick) => {
    if (!mention) return;
    const el = ta.current!;
    const caret = el.selectionStart;
    const h = a === "all" ? "all" : a.handle;
    const next = text.slice(0, mention.start) + "@" + h + " " + text.slice(caret);
    setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      const pos = mention.start + h.length + 2;
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };
  const send = async () => {
    const body = text.trim();
    if ((!body && (to || !files.length)) || sending) return;
    setSending(true);
    try {
      if (to && over.current) await api.post(`/api/chats/${chat.id}/messages`, { body: afterAll(to, body), about: { taskId: to.q!.taskId, commentId: to.q!.id, decided: to.q!.decided } });
      else if (to) await to.send(body);
      else if (files.length) await api.upload(`/api/chats/${chat.id}/files`, files, body);
      else await api.post(`/api/chats/${chat.id}/messages`, { body });
      setText("");
      setMention(null);
      if (to) return write!.end(); // the message's own files stay
      setFiles([]);
      setLeftOut("");
    } catch (e) {
      if (!to || !(e instanceof ApiError)) return fail(e);
      // the words stay, and why they weren't taken is said above them
      over.current = !!to.q && isOver(e.status);
      setWhy(over.current ? OVER_TEXT : e.message);
    } finally {
      setSending(false);
      ta.current?.focus();
    }
  };
  const onKey = (e: RKE<HTMLTextAreaElement>) => {
    if (mention && (matches.length > 0 || e.key === "Escape")) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSel((s) => (s + 1) % matches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSel((s) => (s - 1 + matches.length) % matches.length);
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && matches[sel]) {
        e.preventDefault();
        pick(matches[sel]);
        return;
      }
      if (e.key === "Escape") {
        setMention(null);
        return;
      }
    }
    if (e.key === "Escape" && to) return write!.end();
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div style={{ position: "relative" }}>
      {mention && (
        <div className="card mention-pop">
          <div className="small muted" style={{ fontWeight: 600, padding: "6px 10px" }}>
            In this chat
          </div>
          {matches.length === 0 && (
            <div className="small muted" style={{ padding: "6px 10px" }}>
              {agents.length ? "Nobody by that name here." : "No agents in this chat yet."}
            </div>
          )}
          {matches.map((a, i) =>
            typeof a === "object" && "person" in a ? (
              <div
                key={a.person}
                className={"row-chat" + (i === sel ? " on" : "")}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(a);
                }}
              >
                <UserAv u={user(a.person)} size={40} />
                <div className="mid">
                  <div className="t">
                    <b>@{a.handle}</b>
                  </div>
                  <div className="p">a person · gets a notification</div>
                </div>
              </div>
            ) : a === "all" ? (
              <div
                key="all"
                className={"row-chat" + (i === sel ? " on" : "")}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick("all");
                }}
              >
                <span className="all-av" aria-hidden="true">
                  {agents.slice(0, 3).map((x) => (
                    <AgentAv key={x.id} a={x} size={26} dot={false} />
                  ))}
                </span>
                <div className="mid">
                  <div className="t">
                    <b>Everyone</b>
                  </div>
                  <div className="p">@all · all {agents.length} agents answer</div>
                </div>
              </div>
            ) : (
            <div
              key={a.id}
              className={"row-chat" + (i === sel ? " on" : "")}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(a);
              }}
            >
              <AgentAv a={a} size={40} />
              <div className="mid">
                <div className="t">
                  <b>{a.name}</b>
                  <time>{a.roleTitle}</time>
                </div>
                <div className="p">
                  @{a.handle} · {statusLabel(a.status)}
                  {a.status.detail && vis(a.status) === "working" ? ` · ${a.status.detail}` : ""}
                </div>
              </div>
            </div>
            ),
          )}
          {chat.kind === "group" && (
            <div
              className="row"
              style={{ padding: "8px 10px", gap: 10, borderTop: "1px solid var(--line)", marginTop: 4, color: "var(--ink-2)", fontSize: 14, cursor: "pointer" }}
              onMouseDown={(e) => {
                e.preventDefault();
                setMention(null);
                onOpenInfo();
              }}
            >
              <span style={{ width: 36, height: 36, borderRadius: 11, background: "var(--bg)", display: "grid", placeItems: "center" }}>
                <Icon n="plus" />
              </span>
              Add an agent to this chat
            </div>
          )}
        </div>
      )}
      <div className="composer">
        {to && <WriteLine to={to} why={why} onCancel={() => (write!.end(), ta.current?.focus())} />}
        {leftOut && !to && (
          <div className="small muted" role="status" data-testid="files-left-out" style={{ marginBottom: 6 }}>
            {leftOut}
          </div>
        )}
        {files.length > 0 && !to && (
          <div className="file-chips" style={{ marginBottom: 6 }}>
            {files.map((f, k) => (
              <span key={k} className="file-chip">
                <span className="file-name">{f.name}</span>
                <button className="btn icon ghost sm" aria-label={`Remove ${f.name}`} onClick={() => setFiles((l) => l.filter((_, j) => j !== k))}>
                  <Icon n="x" size="sm" />
                </button>
              </span>
            ))}
          </div>
        )}
        <input
          ref={picker}
          type="file"
          multiple
          accept={UPLOAD_ACCEPT}
          hidden
          onChange={(e) => {
            const added = addFiles(files, Array.from(e.target.files ?? []));
            setFiles(added.files);
            setLeftOut(leftOutNotice(added.left));
            e.target.value = "";
          }}
        />
        <div className="field" style={mention ? { background: "var(--surface)", boxShadow: "inset 0 0 0 1.5px var(--accent)" } : undefined}>
          <textarea
            ref={ta}
            rows={1}
            value={text}
            placeholder={to ? "Write what you want" : placeholder}
            aria-label="Message"
            aria-describedby={to ? "write-to" : undefined}
            onChange={(e) => {
              setText(e.target.value);
              to?.typing?.();
              warm();
              detect(e.target.value, e.target.selectionStart);
            }}
            onKeyDown={onKey}
            onClick={(e) => detect(text, e.currentTarget.selectionStart)}
            onBlur={() => setTimeout(() => setMention(null), 150)}
          />
          <button
            className="round"
            aria-label="Mention an agent"
            title="Mention an agent"
            onClick={() => {
              const next = text + (text && !/\s$/.test(text) ? " @" : "@");
              setText(next);
              setMention({ q: "", start: next.length - 1 });
              ta.current?.focus();
            }}
          >
            <Icon n="at" />
          </button>
          {!to && <button className="round" aria-label="Attach files" title="Attach a PDF, PNG, JPEG, .txt, .md, .zip, .json or .css file" onClick={() => picker.current?.click()}>
            <Icon n="file" />
          </button>}
          <button className="round send" aria-label="Send" onClick={send} disabled={sending || (!text.trim() && (!!to || !files.length))}>
            <Icon n="send" />
          </button>
        </div>
      </div>
    </div>
  );
}

// ================================================================ group info drawer
function GroupInfo({ chat, onClose }: { chat: Chat; onClose: () => void }) {
  const { agent, user, users, agents, me, go, fail, toast, who } = useStore();
  const [adding, setAdding] = useState<"" | "agent" | "user">("");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [memCount, setMemCount] = useState(0);
  const [name, setName] = useState(chat.name);
  useEffect(() => {
    api
      .get(`/api/tasks?chat=${chat.id}`)
      .then((r) => setTasks(r.tasks))
      .catch(() => {});
    api
      .get(`/api/memories?scope=chat&scopeId=${chat.id}`)
      .then((r) => setMemCount(r.memories.filter((m: any) => !m.forgottenAt).length))
      .catch(() => {});
  }, [chat.id]);
  const agentMembers = chat.members.filter((m) => m.type === "agent");
  const userMembers = chat.members.filter((m) => m.type === "user");
  const member = async (type: "agent" | "user", id: string, remove = false) => {
    try {
      await api.post(`/api/chats/${chat.id}/members`, { type, id, remove });
      toast(remove ? "Removed from the chat" : "Added to the chat");
    } catch (e) {
      fail(e);
    }
  };
  const rename = async () => {
    if (!name.trim() || name === chat.name) return;
    try {
      await api.patch(`/api/chats/${chat.id}`, { name });
      toast("Renamed");
    } catch (e) {
      fail(e);
    }
  };
  const open = tasks.filter((t) => t.status !== "done" && t.status !== "cancelled").length;
  const archiveChat = async (c: Chat, restore: boolean) => {
    try {
      await api.post(`/api/chats/${c.id}/${restore ? "restore" : "archive"}`, {});
      toast(restore ? "Restored" : "Archived. It's under Archived in the chat list.");
      if (!restore) onClose();
    } catch (e) {
      fail(e);
    }
  };
  return (
    <div className="drawer-p pane" style={{ background: "var(--surface)", gap: 0, padding: 0, overflowY: "auto" }}>
      <div style={{ display: "flex", justifyContent: "flex-end", padding: "10px 10px 0" }}>
        <button className="btn icon ghost" aria-label="Close" onClick={onClose}>
          <Icon n="x" />
        </button>
      </div>
      <div style={{ textAlign: "center", padding: "0 20px 18px" }}>
        <div style={{ display: "flex", justifyContent: "center" }}>
          <ChatAvatar c={chat} size={88} />
        </div>
        {chat.kind === "group" ? (
          <input
            className="input sm"
            style={{ marginTop: 10, textAlign: "center", fontSize: 20, fontWeight: 700, background: "transparent" }}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={rename}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            aria-label="Chat name"
          />
        ) : (
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 10 }}>{chatTitle(chat, agent)}</div>
        )}
        <div className="small muted">
          {userMembers.length} {userMembers.length === 1 ? "person" : "people"} · {agentMembers.length} {agentMembers.length === 1 ? "agent" : "agents"}
        </div>
      </div>
      <div style={{ padding: "0 16px 16px" }}>
        <div className="sect" style={{ marginTop: 4 }}>
          Agents
        </div>
        <div className="group">
          {agentMembers.map((m) => {
            const a = agent(m.id);
            if (!a) return null;
            return (
              <div key={m.id} className="it" style={{ padding: "10px 14px", cursor: "pointer" }} onClick={() => go(`/agents/${a.id}`)}>
                <AgentAv a={a} size={40} />
                <div className="grow">
                  <b style={{ fontWeight: 600 }}>{a.name}</b>
                  <div className="small muted">{a.roleTitle || `@${a.handle}`}</div>
                </div>
                <StatusPill s={a.status} />
                <WatchAgent agent={a} chatId={chat.id} />
                {chat.kind === "group" && (
                  <button
                    className="btn icon ghost sm"
                    title="Remove from chat"
                    aria-label={`Remove ${a.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      member("agent", a.id, true);
                    }}
                  >
                    <Icon n="x" size="sm" />
                  </button>
                )}
              </div>
            );
          })}
          {chat.kind !== "dm" && (
            <div className="it" style={{ padding: "10px 14px", color: "var(--accent)", fontWeight: 500, cursor: "pointer" }} onClick={() => setAdding("agent")}>
              <span className="ic" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>
                <Icon n="plus" />
              </span>
              Add an agent
            </div>
          )}
        </div>
        <div className="sect">People</div>
        <div className="group">
          {userMembers.map((m) => (
            <div key={m.id} className="it" style={{ padding: "10px 14px" }}>
              <UserAv u={user(m.id)} size={40} dot={m.id === me.id} />
              <div className="grow">
                <b style={{ fontWeight: 600 }}>{who(m.id)}</b> {m.id === me.id && <span className="small muted">you</span>}
              </div>
              {chat.kind === "group" && m.id !== me.id && (
                <button className="btn icon ghost sm" title="Remove from chat" aria-label="Remove" onClick={() => member("user", m.id, true)}>
                  <Icon n="x" size="sm" />
                </button>
              )}
            </div>
          ))}
          {chat.kind === "group" && (
            <div className="it" style={{ padding: "10px 14px", color: "var(--accent)", fontWeight: 500, cursor: "pointer" }} onClick={() => setAdding("user")}>
              <span className="ic" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>
                <Icon n="plus" />
              </span>
              Add a person
            </div>
          )}
        </div>
        <div className="sect">In this chat</div>
        <div className="group">
          <div className="it" style={{ cursor: "pointer" }} onClick={() => go(boardOf(chat.id))}>
            <span className="ic">
              <Icon n="board" />
            </span>
            Tasks
            <span className="right">
              {open} open
              <Icon n="right" size="sm" />
            </span>
          </div>
          <div className="it" style={{ cursor: "pointer" }} onClick={() => go(`/memory?f=chat&id=${chat.id}`)}>
            <span className="ic">
              <Icon n="memory" />
            </span>
            What this chat remembers
            <span className="right">
              {memCount}
              <Icon n="right" size="sm" />
            </span>
          </div>
          {chat.kind !== "dm" && (
            <div className="it" style={{ cursor: "pointer" }} onClick={() => archiveChat(chat, !!chat.archivedAt)}>
              <span className="ic">
                <Icon n={chat.archivedAt ? "refresh" : "box"} />
              </span>
              {chat.archivedAt ? "Restore this chat" : "Archive this chat"}
              <span className="right small muted">{chat.archivedAt ? "back in the lists" : "kept, under Archived"}</span>
            </div>
          )}
        </div>
      </div>
      {adding && (
        <PickMembers
          title={adding === "agent" ? "Add an agent" : "Add a person"}
          options={
            adding === "agent"
              ? agents.filter((a) => !chat.members.some((m) => m.type === "agent" && m.id === a.id)).map((a) => ({ type: "agent" as const, id: a.id }))
              : users.filter((u) => !chat.members.some((m) => m.type === "user" && m.id === u.id)).map((u) => ({ type: "user" as const, id: u.id }))
          }
          onClose={() => setAdding("")}
          onPick={async (list) => {
            for (const m of list) await member(m.type, m.id);
            setAdding("");
          }}
        />
      )}
    </div>
  );
}

/** In place of the composer: an archived chat is read-only until someone restores it. */
function ArchivedBar({ chat }: { chat: Chat }) {
  const { fail, toast } = useStore();
  return (
    <div className="composer" style={{ display: "flex", alignItems: "center", gap: 12, padding: "14px 20px" }}>
      <Icon n="box" />
      <span className="grow muted">This chat is archived. It stays as it was; restore it to write in it.</span>
      <button
        className="btn sm"
        onClick={() =>
          api
            .post(`/api/chats/${chat.id}/restore`, {})
            .then(() => toast("Restored"))
            .catch(fail)
        }
      >
        <Icon n="refresh" size="sm" />
        Restore
      </button>
    </div>
  );
}

// ================================================================ pickers + new chat
export function MemberChip({ m, on, onClick }: { m: Member; on: boolean; onClick: () => void }) {
  const { agent, user, who } = useStore();
  const name = m.type === "agent" ? (agent(m.id)?.name ?? "agent") : who(m.id);
  return (
    <span className={"chip" + (on ? " on" : "")} onClick={onClick} role="checkbox" aria-checked={on}>
      <MemberAv m={m} size={28} />
      {name}
      {on && <Icon n="check" size="sm" />}
    </span>
  );
}

function PickMembers({ title, options, onClose, onPick }: { title: string; options: Member[]; onClose: () => void; onPick: (m: Member[]) => void }) {
  const [sel, setSel] = useState<Member[]>([]);
  const has = (m: Member) => sel.some((x) => x.id === m.id && x.type === m.type);
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button className="btn ghost" style={{ marginLeft: "auto" }} onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!sel.length} onClick={() => onPick(sel)}>
            Add {sel.length || ""}
          </button>
        </>
      }
    >
      {options.length === 0 ? (
        <div className="muted small">Everyone is already here.</div>
      ) : (
        <div className="pickbox">
          {options.map((m) => (
            <MemberChip key={m.type + m.id} m={m} on={has(m)} onClick={() => setSel(has(m) ? sel.filter((x) => !(x.id === m.id && x.type === m.type)) : [...sel, m])} />
          ))}
        </div>
      )}
    </Modal>
  );
}

function NewChatModal({ onClose }: { onClose: () => void }) {
  const { agents, users, me, go, fail, reloadChats, agent, user } = useStore();
  const [name, setName] = useState("");
  const [sel, setSel] = useState<Member[]>([]);
  const [busy, setBusy] = useState(false);
  const has = (m: Member) => sel.some((x) => x.id === m.id && x.type === m.type);
  const flip = (m: Member) => setSel(has(m) ? sel.filter((x) => !(x.id === m.id && x.type === m.type)) : [...sel, m]);
  // a chat with one other member needs no name: an agent's name, or the two people's
  const only = sel.length === 1 ? sel[0] : undefined;
  const fallback = only ? (only.type === "agent" ? (agent(only.id)?.name ?? "") : `${me.name} and ${user(only.id)?.name ?? "someone"}`) : "";
  const chatName = name.trim() || fallback;
  const create = async () => {
    if (!chatName || busy) return;
    setBusy(true);
    try {
      const r = await api.post("/api/chats", {
        name: chatName,
        agents: sel.filter((m) => m.type === "agent").map((m) => m.id),
        users: sel.filter((m) => m.type === "user").map((m) => m.id),
      });
      await reloadChats();
      onClose();
      go(`/chats/${r.chat.id}`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="New chat"
      sub="With one agent or person, or a group of them"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" style={{ marginLeft: "auto" }} onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!chatName || busy} onClick={create}>
            Start the chat
          </button>
        </>
      }
    >
      <div className="form">
        <div>
          <label className="label" htmlFor="cn">
            Name
          </label>
          <input id="cn" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={fallback || "Launch crew"} autoFocus onKeyDown={(e) => e.key === "Enter" && create()} />
        </div>
        <div>
          <label className="label">Agents</label>
          {agents.length === 0 ? (
            <div className="small muted">No agents yet.</div>
          ) : (
            <div className="pickbox">
              {agents.map((a) => (
                <MemberChip key={a.id} m={{ type: "agent", id: a.id }} on={has({ type: "agent", id: a.id })} onClick={() => flip({ type: "agent", id: a.id })} />
              ))}
            </div>
          )}
        </div>
        <div>
          <label className="label">People</label>
          {users.filter((u) => u.id !== me.id).length === 0 ? (
            <div className="small muted">Nobody else here yet. Add people in People and agents.</div>
          ) : (
            <div className="pickbox">
              {users
                .filter((u) => u.id !== me.id)
                .map((u) => (
                  <MemberChip key={u.id} m={{ type: "user", id: u.id }} on={has({ type: "user", id: u.id })} onClick={() => flip({ type: "user", id: u.id })} />
                ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

export async function openDm(agentId: string): Promise<string> {
  return (await api.post("/api/chats", { dmAgent: agentId })).chat.id;
}
