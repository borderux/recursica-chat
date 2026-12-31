// SPDX-License-Identifier: AGPL-3.0-only
// The way from whatever says "Needs your answer" to the question itself (questionlink.ts): the link, the chat's jump to
// the card, and the button "New question" for a reader who has scrolled up when one comes.
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Message, Task } from "../api.ts";
import { useStore } from "../store.tsx";
import { boardUrl, NO_FILTERS } from "../board.ts";
import { asks, askedIn, askPath, needsWords } from "../questionlink.ts";
import { openQuestions } from "../worklast.ts";
import "../questionlink.css";

/** Goes to a task's question: in its chat, at its card. */
export function useToQuestion(): (t: Pick<Task, "id" | "chatId">) => void {
  const { go, path } = useStore();
  // in the same chat the address only changes for a moment, so it leaves nothing to go back to
  return (t) => go(askPath(t), path.split("?")[0] === `/chats/${t.chatId}`);
}

/** "Needs your answer", as a link to the question; nothing for a task that asks nothing. */
export function NeedsAnswer({ t }: { t: Task | undefined }) {
  const { me } = useStore();
  if (!t || !asks(t)) return null;
  return <ToQuestion t={t} needs>{needsWords(t, me.workRoles ?? null)}</ToQuestion>;
}

/** Words that lead to a task's question: the open one in its chat, else the task on the board, with what was asked there. */
export function ToQuestion({ t, needs, children }: { t: Pick<Task, "id" | "chatId">; needs?: true; children: ReactNode }) {
  const to = useToQuestion();
  return (
    <a
      className="needs-answer"
      href={askPath(t)}
      data-needs-answer={needs && t.id}
      data-to-question={needs ? undefined : t.id}
      onClick={(e) => {
        e.stopPropagation();
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // a new tab opens it the browser's way
        e.preventDefault();
        to(t);
      }}
    >
      {children}
    </a>
  );
}

const rowOf = (thread: HTMLElement | null, id: string) => thread?.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(id)}"]`) ?? null;

/**
 * For the chat: takes the reader to the question its address asks for, lit up briefly, and tells which question came
 * while they read further up. One that isn't in the chat opens on the board.
 */
export function useQuestionJump(o: { chatId: string; msgs: Message[]; tasks: Task[]; threadRef: RefObject<HTMLDivElement | null>; stick: { current: boolean } }): { news: Task | undefined; seen: () => void } {
  const { go, path } = useStore();
  const { chatId, msgs, tasks, threadRef, stick } = o;
  const wanted = path.startsWith(`/chats/${chatId}?`) ? askedIn(path) : "";
  useEffect(() => {
    if (!wanted || !msgs.length || !tasks.length) return;
    const t = tasks.find((x) => x.id === wanted);
    const m = t && openQuestions(msgs, tasks).find((x) => x.meta.question?.taskId === wanted);
    if (!m) return go(t ? boardUrl({ ...NO_FILTERS, allDone: false }, wanted) : `/chats/${chatId}`, true);
    // after the chat's own scrolling to its end
    const soon = window.setTimeout(() => {
      const el = rowOf(threadRef.current, m.id);
      if (el) {
        stick.current = false;
        const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        // the thread alone scrolls: scrollIntoView moves the page behind it too, on a phone
        const thread = threadRef.current!;
        const room = thread.clientHeight - el.offsetHeight;
        thread.scrollTo({ top: thread.scrollTop + el.getBoundingClientRect().top - thread.getBoundingClientRect().top - Math.max(0, room / 2), behavior: still ? "auto" : "smooth" });
        el.classList.remove("ask-flash");
        void el.offsetWidth; // a second click lights it up again
        el.classList.add("ask-flash");
        window.setTimeout(() => el.classList.remove("ask-flash"), 2400);
      }
      go(`/chats/${chatId}`, true);
    });
    return () => window.clearTimeout(soon);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, msgs, tasks, chatId]);

  // the questions that were there when the chat opened are no news
  const known = useRef<{ chatId: string; ids: Set<string> } | null>(null);
  const [news, setNews] = useState("");
  useEffect(() => {
    if (!tasks.length) return;
    const open = tasks.filter(asks);
    const before = known.current?.chatId === chatId ? known.current.ids : undefined;
    known.current = { chatId, ids: new Set(open.map((t) => t.openQuestion!.id)) };
    if (!before) return setNews("");
    const came = open.find((t) => !before.has(t.openQuestion!.id));
    if (came && !stick.current) setNews(came.openQuestion!.id);
  }, [tasks, chatId, stick]);
  const t = tasks.find((x) => asks(x) && x.openQuestion!.id === news);
  // scrolled to it by hand: nothing to say any more
  const seen = useCallback(() => {
    if (!t) return;
    const m = openQuestions(msgs, tasks).find((x) => x.meta.question?.taskId === t.id);
    const el = m && rowOf(threadRef.current, m.id);
    const list = threadRef.current?.getBoundingClientRect();
    if (el && list && el.getBoundingClientRect().top < list.bottom - 40) setNews("");
  }, [t, msgs, tasks, threadRef]);
  return { news: t, seen };
}
