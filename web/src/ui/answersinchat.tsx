// SPDX-License-Identifier: AGPL-3.0-only
// A person's answer with a button stands in the chat as their own message (server/src/answerbubble.ts), so what
// it answers needs no line that says who chose what. Answers from before that keep the line.
import { createContext, useState } from "react";
import { api, type Message, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { answerParts, ended } from "../answersentence.ts";
import { boardUrl, NO_FILTERS } from "../board.ts";
import { textUnderTitle, wholeTitle } from "../questionsaid.ts";
import { Markdown } from "./Markdown.tsx";
import { fullTime } from "./ui.tsx";
import { usePersonName } from "./answersentence.tsx";
import "../answersinchat.css";

/** What the chat has an answer bubble for: the questions' comments and the messages with buttons, by id. */
export const AnswersInChat = createContext<ReadonlySet<string>>(new Set());
export const answersIn = (msgs: Pick<Message, "meta">[]): Set<string> => new Set(msgs.map((m) => m.meta?.answers?.commentId ?? m.meta?.answers?.messageId).filter(Boolean));

/** An answered question in the chat: what was asked, in the agent's bubble, once. The person's own bubble has the answer. */
export function AskedBubble({ q, said }: { q: TaskComment; said: boolean }) {
  const { go } = useStore();
  const href = boardUrl({ ...NO_FILTERS, allDone: false }, q.taskId);
  const title = wholeTitle(q);
  // its agent couldn't do it: what came out instead, and why (choiceinputs.ts)
  const { label, why } = answerParts(q) ?? {};
  // one of a series: each answer names its question itself
  return (
    <>
      {!said && !q.series && (
        <div className="bub agent md-bub asked" title="Open the card" onClick={(e) => !(e.target as HTMLElement).closest("a") && go(href)} data-asked={q.id}>
          {title || <Markdown text={textUnderTitle(title, q.body)} />}
        </div>
      )}
      {why && <span className="small asked-why">{ended(label ?? "")} {ended(why)}</span>}
    </>
  );
}

/** "Undo" under the line of an agent that brought another one into the chat (server/src/bringagent.ts). */
export function UndoBring({ m, here }: { m: Message; here: boolean }) {
  const { fail } = useStore();
  const nameOf = usePersonName();
  const [busy, setBusy] = useState(false);
  const b = m.meta?.brought as { agentId: string; undone?: { by: string; at: number } } | undefined;
  if (!b) return null;
  if (b.undone)
    return (
      <div className="mb-line" title={fullTime(b.undone.at)}>
        Undone by {nameOf({ id: b.undone.by })}
      </div>
    );
  if (!here) return null;
  const undo = () => {
    setBusy(true);
    api
      .post(`/api/messages/${m.id}/undo-bring`, {})
      .catch(fail)
      .finally(() => setBusy(false));
  };
  return (
    <div className="mb-row">
      <button type="button" className="btn sm" disabled={busy} onClick={undo} data-undo-bring>
        Undo
      </button>
    </div>
  );
}
