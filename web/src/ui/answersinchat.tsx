// SPDX-License-Identifier: AGPL-3.0-only
// A person's answer with a button stands in the chat as their own message (server/src/answerbubble.ts), so what
// it answers needs no line that says who chose what. Answers from before that keep the line.
import { createContext, useState, type ReactNode } from "react";
import { api, type Message, type TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { answerParts, ended } from "../answersentence.ts";
import { boardUrl, NO_FILTERS } from "../board.ts";
import { askedWords } from "../questionsaid.ts";
import { MentionedAgents } from "./mention.tsx";
import { QuestionPicture } from "./questionpicture.tsx";
import { QuestionPictures } from "./questionpictures.tsx";
import { Markdown } from "./Markdown.tsx";
import { fullTime, Icon } from "./ui.tsx";
import { usePersonName } from "./answersentence.tsx";
import "../answersinchat.css";

/** What the chat has an answer bubble for: the questions' comments and the messages with buttons, by id. */
export const AnswersInChat = createContext<ReadonlySet<string>>(new Set());
export const answersIn = (msgs: Pick<Message, "meta">[]): Set<string> => new Set(msgs.map((m) => m.meta?.answers?.commentId ?? m.meta?.answers?.messageId).filter(Boolean));

/**
 * An answered question in the chat: the question alone, in the agent's bubble. The person's own bubble has the answer.
 * One click opens what it was about: the agent's message (`said`), the question's text and its pictures, right under
 * it. Its link, such as "Full brief", stays a button.
 */
export function AskedBubble({ q, said }: { q: TaskComment; said: ReactNode }) {
  const { go } = useStore();
  const [open, setOpen] = useState(false);
  const href = boardUrl({ ...NO_FILTERS, allDone: false }, q.taskId);
  const { heading, text } = askedWords(q);
  // its agent couldn't do it: what came out instead, and why (choiceinputs.ts)
  const { label, why } = answerParts(q) ?? {};
  const more = !!said || !!text || !!q.picture || !!q.pictures;
  return (
    <>
      {/* one of a series: each answer names its question itself, so only what its message says stays */}
      {q.series ? (
        said
      ) : (
        <div className="bub agent md-bub asked" data-asked={q.id}>
          {heading && (
            <button type="button" className="asked-q" aria-expanded={more ? open : undefined} title={more ? undefined : "Open the card"} onClick={() => (more ? setOpen(!open) : go(href))}>
              {heading}
              {more && <Icon n="down" size="sm" />}
            </button>
          )}
          {!heading && <Markdown text={q.body} />}
          {q.link && (
            <a className="btn sm q-look" href={q.link.url} target="_blank" rel="noopener noreferrer nofollow" data-question-link>
              {q.link.label}
              <Icon n="arrow" size="sm" />
            </a>
          )}
        </div>
      )}
      {open && more && !q.series && (
        <div className="asked-more" data-asked-more>
          {said}
          {(text || q.picture || q.pictures) && (
            <div className="bub agent md-bub">
              {text && (
                <MentionedAgents.Provider value={q.mentioned}>
                  <Markdown text={text} />
                </MentionedAgents.Provider>
              )}
              {q.picture && <QuestionPicture picture={q.picture} />}
              {q.pictures && <QuestionPictures pictures={q.pictures} />}
            </div>
          )}
          {/* who answered, when, and the details */}
          <button type="button" className="linkbtn small asked-card" onClick={() => go(href)} data-open-card>
            Open the card
          </button>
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
