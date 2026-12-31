// SPDX-License-Identifier: AGPL-3.0-only
// Who answered a question, or asked an agent to try again, by name, and the answered line as one
// sentence that stands alone (../answersentence.ts): on the question card, in the record of questions
// and answers, and on the task's card and window once the answer moves it on.
import type { AnswerFile, TaskComment } from "../api.ts";
import { useStore } from "../store.tsx";
import { answerParts, answeredLead, chosenLine, ended, shortLead } from "../answersentence.ts";
import { friendlyTime } from "../localtime.ts";
import { LocalTime } from "./localtime.tsx";

/** A person as cards name them: their name; their @username only when they have none. */
export function usePersonName() {
  const { user, profiles } = useStore();
  return (by: { id: string; name?: string; handle?: string }) => {
    const name = user(by.id)?.name || by.name;
    if (name) return name;
    const handle = profiles[by.id]?.handle || by.handle;
    return handle ? `@${handle}` : "Someone";
  };
}

/** The question's answered line: "<decision> Person A chose this, today at 9:52 PM.", its files as downloads. `short`: the question is said right above it. */
export function AnswerSentence({ q, files = false, short = false }: { q: TaskComment; files?: boolean; short?: boolean }) {
  const nameOf = usePersonName();
  const a = q.answer;
  const p = a ? answerParts(q) : null;
  if (!a || !p) return null;
  return (
    <>
      {(short ? shortLead : answeredLead)(p, nameOf(a.by))}
      {files && a.files?.length ? <FileLinks files={a.files} /> : null}, <LocalTime ms={a.at} iso={new Date(a.at).toISOString()} kind="time" />.{p.why ? ` ${ended(p.why)}` : ""}
    </>
  );
}

/** The answered question in the chat: one line, when on hover (../answersentence.ts chosenLine). `href`: its card; where all of it stands above, none. */
export function ChosenLine({ q, href }: { q: TaskComment; href?: string }) {
  const nameOf = usePersonName();
  const p = answerParts(q);
  if (!q.answer || !p) return null;
  return (
    <>
      {href ? (
        <a className="q-chosen" href={href} title={`Answered ${friendlyTime(q.answer.at, "time").title}`}>
          {chosenLine(p, nameOf(q.answer.by))}
        </a>
      ) : (
        <span title={`Answered ${friendlyTime(q.answer.at, "time").title}`}>{chosenLine(p, nameOf(q.answer.by))}</span>
      )}
      {p.why && <span className="q-why">{ended(p.why)}</span>}
    </>
  );
}

function FileLinks({ files }: { files: AnswerFile[] }) {
  return (
    <>
      {" ("}
      {files.map((f, i) => (
        <span key={f.id}>
          {i ? ", " : ""}
          <a href={`/api/files/${encodeURIComponent(f.id)}`} download={f.name} rel="noopener">
            {f.name}
          </a>
        </span>
      ))}
      {")"}
    </>
  );
}
