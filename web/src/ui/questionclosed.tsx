// SPDX-License-Identifier: AGPL-3.0-only
// A question nobody answered in time (../questionclosed.ts), on its card and in the chat: its choices, to
// read and not to pick, the one its agent took marked, and one line that says nobody answered. The same for
// every kind of question: a table of options, a row of buttons, a dropdown or small menus. `short`, in the
// chat: only one line, as for an answered question.
import type { TaskComment } from "../api.ts";
import { CLOSED_ROWS, NEWER, closedLine, closedWords } from "../questionclosed.ts";
import { choiceText } from "../questionmenus.ts";
import { ToQuestion } from "./questionlink.tsx";

/** A sentence about a closed question. Where it says that a newer version took its place, those words lead there. */
export function Newest({ q, chatId, text }: { q: TaskComment; chatId: string; text: string }) {
  const task = q.closed?.by ? q.taskId : "";
  const at = task ? text.lastIndexOf(NEWER) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <ToQuestion t={{ id: task, chatId }}>{NEWER}</ToQuestion>
      {text.slice(at + NEWER.length)}
    </>
  );
}

export function ClosedQuestion({ q, short = false }: { q: TaskComment; short?: boolean }) {
  if (short)
    return (
      <p className="q-said" role="status" data-closed-question={q.id} data-closed-words>
        {closedLine(q)}
      </p>
    );
  const all = q.choices ?? [];
  const taken = q.closed?.choices ?? (q.closed?.choice ? [q.closed.choice] : []);
  const long = all.length > CLOSED_ROWS;
  const rows = long ? all.filter((c) => taken.includes(c.value)) : all;
  return (
    <>
      {rows.length > 0 && (
        <table className="q-options" data-closed-question={q.id}>
          <tbody>
            {rows.map((c) => (
              <tr key={c.value} data-option={c.value} className={taken.includes(c.value) ? "q-chosen" : "q-not"}>
                <th scope="row">
                  <div className="q-name">{choiceText(c)}</div>
                  {taken.includes(c.value) && <span className="small q-by" data-taken>Taken</span>}
                </th>
                <td>{c.description ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {long && (
        <details className="q-details">
          <summary className="small">All {all.length} choices</summary>
          <ul className="q-pick-names small muted">{all.map((c) => <li key={c.value}>{choiceText(c)}</li>)}</ul>
        </details>
      )}
      <p className="small q-next" role="status" data-closed-words>{closedWords(q)}</p>
    </>
  );
}
