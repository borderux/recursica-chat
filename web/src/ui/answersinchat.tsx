// SPDX-License-Identifier: AGPL-3.0-only
// A person's answer with a button stands in the chat as their own message (server/src/answerbubble.ts), so what
// it answers needs no line that says who chose what. Answers from before that keep the line.
import { createContext, useState, type ReactNode } from "react";
import { api, type Message, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { answerParts, ended } from "../answersentence.ts";
import { askedWords } from "../questionsaid.ts";
import { MentionedAgents } from "./mention.tsx";
import { QuestionPicture } from "./questionpicture.tsx";
import { QuestionPictures } from "./questionpictures.tsx";
import { DecidedList } from "./decidedlist.tsx";
import { PageList } from "./pagelist.tsx";
import { Markdown } from "./Markdown.tsx";
import { fullTime, Icon } from "./ui.tsx";
import { usePersonName } from "./answersentence.tsx";
import "../answersinchat.css";

/** What the chat has an answer bubble for: the questions' comments and the messages with buttons, by id. */
export const AnswersInChat = createContext<ReadonlySet<string>>(new Set());
export const answersIn = (msgs: Pick<Message, "meta">[]): Set<string> => new Set(msgs.map((m) => m.meta?.answers?.commentId ?? m.meta?.answers?.messageId).filter(Boolean));

/**
 * A question in the chat that takes no answer any more: whole, as a message of its agent, with what it was about: the
 * agent's message (`said`), its text, its link and its pictures. The person's own bubble below has the answer.
 * Nothing folds it. A picture that is gone leaves no gap.
 */
export function AskedBubble({ q, said }: { q: TaskComment; said: ReactNode }) {
  // one that shows as a message has no title of its own: its text is all there is
  const { heading, text } = q.asMessage ? { heading: "", text: q.body } : askedWords(q);
  // its agent couldn't do it: what came out instead, and why (choiceinputs.ts)
  const { label, why } = answerParts(q) ?? {};
  return (
    <>
      {said}
      <div className="bub agent md-bub asked" data-asked={q.id}>
        {heading && <p className="asked-q">{heading}</p>}
        {(!heading || text) && (
          <MentionedAgents.Provider value={q.mentioned}>
            <Markdown text={heading ? text : q.body} />
          </MentionedAgents.Provider>
        )}
        {q.picture && <QuestionPicture picture={q.picture} quiet />}
        {q.pictures && <QuestionPictures pictures={q.pictures} quiet />}
        {q.pages && <PageList q={q} />}
        {q.decided && <DecidedList q={q} />}
        {q.link && (
          <a className="btn sm q-look" href={q.link.url} target="_blank" rel="noopener noreferrer nofollow" data-question-link>
            {q.link.label}
            <Icon n="arrow" size="sm" />
          </a>
        )}
      </div>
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
