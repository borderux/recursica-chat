// SPDX-License-Identifier: AGPL-3.0-only
// The pages a question is about (server/src/pagelist.ts), as a numbered list: what opens from a page stands below it. On
// a card that takes it, each page can be removed or made a dialog, and one can be added: at once, and it's no answer.
import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { api, ApiError, type ListedPage, type TaskComment } from "../api.ts";
import { opensFrom, pageCount, pageRows, type PageRow } from "../pagelist.ts";
import { Icon } from "./ui.tsx";
import "../pagelist.css";

type Change = ({ do: "remove" | "back" | "dialog" | "page"; page: string } | { do: "add"; name: string; from?: string }) & { sure?: true };
/** What came of a change at one page, or at "Add a page": why not, or what its agent asks first. */
interface Said {
  at: string;
  text: string;
  button?: string;
  change: Change;
}
const DOES = { remove: "Remove", dialog: "Make it a dialog", page: "Make it a page", back: "Put it back" } as const;
const doable = (p: ListedPage): (keyof typeof DOES)[] => (p.mark === "removed" ? ["back"] : (["remove", p.dialog ? "page" : "dialog"] as const).filter((x) => p.can?.includes(x)));

/** `onChanged`: the question with its new list. Without it, the list is only shown. */
export function PageList({ q, onChanged }: { q: Pick<TaskComment, "id" | "taskId" | "pages">; onChanged?: (q: TaskComment) => void }) {
  const pages = q.pages!;
  const box = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [adding, setAdding] = useState(false);
  // on a phone a page's buttons show once its own is pressed
  const [open, setOpen] = useState("");
  // where the focus goes once the list is a new one: the button that had it may be gone
  const back = useRef("");
  useEffect(() => {
    if (busy || !back.current) return; // a button out of use takes no focus
    const at = box.current?.querySelector<HTMLElement>(`[data-page="${CSS.escape(back.current)}"] > .pl-row button:not(.pl-more)`) ?? box.current?.querySelector<HTMLElement>("[data-add-page], .pl-form input");
    back.current = "";
    at?.focus();
  }, [pages, adding, busy, said]);

  const change = (c: Change) => {
    if (busy || !onChanged) return;
    const at = c.do === "add" ? "" : c.page;
    setBusy(true);
    setSaid(null);
    api
      .post<{ comment: TaskComment }>(`/api/tasks/${q.taskId}/comments/${q.id}/pages`, c)
      .then((r) => {
        onChanged(r.comment);
        if (c.do === "add") setAdding(false);
      })
      .catch((e) => setSaid({ at, text: e instanceof ApiError ? e.message : "The change wasn't made. Please try again.", ...(e instanceof ApiError && e.data?.confirm ? { button: e.data.confirm } : {}), change: c }))
      .finally(() => {
        back.current = at || "add";
        setBusy(false);
      });
  };
  const saidAt = (at: string) =>
    said?.at === at && (
      <div className="pl-said" role="alert" data-page-said={at}>
        <span>{said.text}</span>
        {said.button && (
          <span className="pl-ask">
            <button type="button" className="btn sm" disabled={busy} onClick={() => change({ ...said.change, sure: true })}>
              {said.button}
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => ((back.current = at), setSaid(null))}>
              Keep the page
            </button>
          </span>
        )}
      </div>
    );
  // the numbers of one level take the same room, so its names start at one edge
  const rows = (list: PageRow[]) => (
    <ul style={{ "--pl-no": `${Math.max(...list.map((r) => r.number.replaceAll(".", "").length + (r.number.split(".").length - 1) * 0.5))}ch` } as CSSProperties}>
      {list.map(({ page: p, number, below }) => {
        const gone = p.mark === "removed", can = onChanged ? doable(p) : [];
        return (
          <li key={p.id} data-page={p.id}>
            <div className={"pl-row" + (open === p.id ? " open" : "")}>
              <span className="pl-no">{number}</span>
              <span className="pl-name">
                {gone ? <del>{p.name}</del> : p.name}
                {p.dialog && <span className="pl-gray"> (dialog)</span>}
                {p.mark && <span className={"pl-mark " + p.mark}> {p.mark}</span>}
                {p.note && <span className="pl-gray pl-note"> {p.note}</span>}
              </span>
              {can.length > 0 && (
                <button type="button" className="pl-more" aria-expanded={open === p.id} aria-label={`Change ${p.name}`} onClick={() => setOpen((x) => (x === p.id ? "" : p.id))}>
                  <Icon n="more" size="sm" />
                </button>
              )}
              {can.length > 0 && (
                <span className="pl-can">
                  {can.map((x) => (
                    <button key={x} type="button" className="linkbtn" disabled={busy} aria-label={`${DOES[x]}: ${p.name}`} data-do={x} onClick={() => change({ do: x, page: p.id })}>
                      {DOES[x]}
                    </button>
                  ))}
                </span>
              )}
            </div>
            {saidAt(p.id)}
            {below.length > 0 && rows(below)}
          </li>
        );
      })}
    </ul>
  );
  return (
    <section className="pl" ref={box} aria-label="Pages" aria-busy={busy || undefined} data-page-list={pages.length}>
      <div className="pl-count" role="status">
        {pageCount(pages)}
      </div>
      {rows(pageRows(pages))}
      {onChanged && (adding ? <AddPage pages={pages} busy={busy} onAdd={(name, from) => change({ do: "add", name, ...(from ? { from } : {}) })} onClose={() => ((back.current = "add"), setSaid(null), setAdding(false))} /> : (
        <button type="button" className="linkbtn pl-add" disabled={busy} onClick={() => (setSaid(null), setAdding(true))} data-add-page>
          Add a page
        </button>
      ))}
      {saidAt("")}
    </section>
  );
}

function AddPage({ pages, busy, onAdd, onClose }: { pages: ListedPage[]; busy: boolean; onAdd: (name: string, from: string) => void; onClose: () => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [from, setFrom] = useState("");
  const [empty, setEmpty] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) return onAdd(name.trim(), from);
    setEmpty(true);
    field.current?.focus();
  };
  return (
    <form
      className="pl-form"
      onSubmit={send}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation(); // the form alone, not the window its card is in
        onClose();
      }}
    >
      <label htmlFor={`${id}-n`}>Name of the page</label>
      <input ref={field} id={`${id}-n`} className="input" type="text" value={name} maxLength={60} autoFocus aria-invalid={empty || undefined} aria-describedby={empty ? `${id}-e` : undefined} onChange={(e) => (setName(e.target.value), setEmpty(false))} />
      {empty && <span id={`${id}-e`} className="small wr-refused" role="alert">Give the page a name</span>}
      <label htmlFor={`${id}-f`}>Opens from</label>
      <select id={`${id}-f`} className="input" value={from} onChange={(e) => setFrom(e.target.value)}>
        <option value="">The menu, as a main page</option>
        {opensFrom(pages).map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <div className="pl-ask">
        <button type="submit" className="btn sm" disabled={busy}>
          Add page
        </button>
        <button type="button" className="btn sm" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
