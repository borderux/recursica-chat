// SPDX-License-Identifier: AGPL-3.0-only
// The Story panel beside a chat (chatstory.ts; the server: server/src/chatstory.ts): the chat's status
// messages, oldest first, each drawn by the thread's own code (ui/agentvoice.tsx's useAgentVoice), so its
// agent, time and rows look exactly as in the chat and keep up with the same live updates. A click on
// one scrolls the chat to it, loading earlier messages first when it is older than the ones on screen,
// and briefly highlights it. The panel stays open, beside the chat, like the chat's Info.
import { useCallback, useEffect, useRef, useState, type Dispatch, type KeyboardEvent, type MouseEvent, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { api, type Message } from "../api.ts";
import { useBus, useStore } from "../store.tsx";
import { agentVoiceOn } from "../agentvoice.ts";
import { newDay, storyList, storyUpdate } from "../chatstory.ts";
import { useAgentVoice } from "./agentvoice.tsx";
import { Empty, Icon, dayLabel, fullTime } from "./ui.tsx";
import "../storypanel.css";

/** The header's Story button: in a chat with agents, while agent voice is on, as status messages are only then the agent's. */
export function StoryButton({ show, open, onClick }: { show: boolean; open: boolean; onClick: () => void }) {
  if (!show || !agentVoiceOn()) return null;
  return (
    <button className={"btn sm soft story-btn" + (open ? " on" : "")} style={{ alignSelf: "center" }} aria-pressed={open} title="The agents' status updates in this chat, in order" onClick={onClick}>
      <Icon n="list" size="sm" />
      Story
    </button>
  );
}

export function StoryPanel({ chatId, onJump, onClose }: { chatId: string; onJump: (m: Message) => void; onClose: () => void }) {
  const [list, setList] = useState<Message[] | null>(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState("");
  const [picked, setPicked] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await api.get(`/api/chats/${chatId}/status-messages`);
      setList(storyList(r.messages as Message[]));
      setMore(!!r.more);
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
      setList([]);
    }
  }, [chatId]);
  useEffect(() => {
    load();
  }, [load]);
  // the same live events the chat receives: a new status message joins, an update changes its rows
  useBus((e) => {
    if (e.type === "hello") load();
    if ((e.type === "message" || e.type === "message_updated") && e.chatId === chatId) setList((l) => (l ? storyUpdate(l, e.message) : l));
  });
  const voice = useAgentVoice(list ?? [], { story: true });
  const items = (list ?? []).map((m) => ({ m, node: voice(m) })).filter((x) => !!x.node);
  const pick = (m: Message) => {
    setPicked(m.id);
    onJump(m);
  };
  // a click anywhere on an item but its links and buttons (a helper's card, Stop) shows it in the chat
  const onClick = (m: Message) => (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest("a, button")) return;
    e.stopPropagation();
    pick(m);
  };
  const onKey = (m: Message) => (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    pick(m);
  };
  return (
    <aside className="drawer-p story-p" aria-label="Story">
      <div className="story-head">
        <div>
          <h3>Story</h3>
          <div className="small muted">The agents' status updates, oldest first. Click one to see it in the chat.</div>
        </div>
        <button className="btn icon ghost" aria-label="Close the story" title="Close" onClick={onClose}>
          <Icon n="x" />
        </button>
      </div>
      <div className="story-list" data-story-list>
        {more && <div className="small muted story-note">Showing the latest {items.length} updates.</div>}
        {list === null ? (
          <div className="small muted story-note">Loading…</div>
        ) : err ? (
          <Empty icon="alert">{err}</Empty>
        ) : items.length === 0 ? (
          <div data-story-empty>
            <Empty icon="list">No status updates in this chat yet. When an agent posts one about its work, it shows up here.</Empty>
          </div>
        ) : (
          items.map(({ m, node }, i) => (
            <div key={m.id}>
              {newDay(m.ts, items[i - 1]?.m.ts) && (
                <div className="when" title={fullTime(m.ts)}>
                  {dayLabel(m.ts).replace(/^./, (c) => c.toUpperCase())}
                </div>
              )}
              <div
                className={"story-item" + (picked === m.id ? " on" : "")}
                role="button"
                tabIndex={0}
                data-story={m.id}
                aria-current={picked === m.id ? "true" : undefined}
                title="Show this in the chat"
                onClickCapture={onClick(m)}
                onKeyDown={onKey(m)}
              >
                {node}
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}

/** Pages of earlier messages, back to and including `target`: what the chat must load before it can show it. */
async function loadBackTo(chatId: string, target: Message, before: number): Promise<{ messages: Message[]; more: boolean }> {
  const out: Message[] = [];
  let more = true;
  for (let page = 0; page < 100 && more; page++) {
    const r = await api.get(`/api/chats/${chatId}/messages?limit=200&before=${before}`);
    const got = r.messages as Message[];
    out.unshift(...got);
    more = got.length >= 200;
    if (!got.length || got.some((x) => x.id === target.id) || got[0].ts < target.ts) break;
    before = got[0].ts;
  }
  return { messages: out, more };
}

/**
 * For the chat: the jump from a story item to its message in the thread. Loads earlier messages when the
 * message is older than the ones on screen, then scrolls it to the middle and highlights it briefly.
 */
export function useStoryJump(o: {
  chatId: string;
  msgs: Message[];
  setMsgs: Dispatch<SetStateAction<Message[]>>;
  setMore: (more: boolean) => void;
  threadRef: RefObject<HTMLDivElement | null>;
  stick: MutableRefObject<boolean>;
}): (m: Message) => void {
  const { fail } = useStore();
  const ref = useRef(o);
  ref.current = o;
  const [target, setTarget] = useState<{ id: string; at: number } | null>(null);
  useEffect(() => {
    if (!target) return;
    let raf = 0;
    let frames = 0;
    let timer: number | undefined;
    const find = () => {
      const el = ref.current.threadRef.current?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(target.id)}"]`);
      if (!el) {
        if (++frames < 120) raf = requestAnimationFrame(find);
        return;
      }
      ref.current.stick.current = false;
      const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
      el.classList.remove("story-flash");
      void el.offsetWidth; // a second click on the same item highlights it again
      el.classList.add("story-flash");
      timer = window.setTimeout(() => el.classList.remove("story-flash"), 2400);
    };
    find();
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [target]);
  return useCallback(
    async (m: Message) => {
      const { chatId, msgs, setMsgs, setMore, stick } = ref.current;
      if (!msgs.some((x) => x.id === m.id)) {
        try {
          const earlier = await loadBackTo(chatId, m, msgs[0]?.ts ?? Number.MAX_SAFE_INTEGER);
          stick.current = false;
          setMsgs((l) => [...earlier.messages.filter((x) => !l.some((y) => y.id === x.id)), ...l]);
          setMore(earlier.more);
        } catch (e) {
          fail(e);
          return;
        }
      }
      ref.current.stick.current = false;
      setTarget({ id: m.id, at: Date.now() });
    },
    [fail],
  );
}
