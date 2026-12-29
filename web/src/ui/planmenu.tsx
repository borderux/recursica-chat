// SPDX-License-Identifier: AGPL-3.0-only
// The Board's plan menu (screens/Board.tsx): the plan groups, newest first, each opening to its plans,
// then the plans in no group. Choosing a group shows the tasks of its plans; choosing a plan, that
// plan's. On a wide screen it's a button that opens the menu below it; in the filter sheet (a phone or a
// tablet) it's a plain menu like the other filters (PlanSelect). The choices and their text: web/src/board.ts.
//
// Keyboard: every entry is a button, so Tab and Enter work. In the menu, the up and down arrows move
// between entries, Home and End go to the first and last, right opens a group and left closes it (or
// goes back to its group from one of its plans). Escape closes the menu and gives focus back to its
// button. The group toggles say whether they're open (aria-expanded); the chosen entry is pressed.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "./ui.tsx";
import { planWord, planWords } from "../planword.ts";
import { PLAN_MENU_TEXT, openGroups, pickGroup, pickPlan, planMenuLabel, type BoardQuery, type PlanMenu as Menu } from "../board.ts";

type Choice = Pick<BoardQuery, "group" | "plan">;

export function PlanMenu({ q, menu, onChange }: { q: Choice; menu: Menu; onChange: (p: Choice) => void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const label = planMenuLabel(q, menu);
  const on = !!(q.group || q.plan);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    // the chosen entry, or the first, takes focus
    const first = box.current?.querySelector<HTMLButtonElement>(".pm-panel [aria-pressed=true]") ?? box.current?.querySelector<HTMLButtonElement>(".pm-panel button");
    first?.focus();
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const choose = (p: Choice) => {
    onChange(p);
    setOpen(false);
    btn.current?.focus();
  };
  return (
    <div className="pm" ref={box}>
      <button
        ref={btn}
        type="button"
        className={"input sm pm-btn" + (on ? " on" : "")}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`${PLAN_MENU_TEXT.label}: ${label}`}
        title={label}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{label}</span>
        <Icon n="down" size="sm" />
      </button>
      {open && (
        <div className="pm-pop">
          <Panel
            q={q}
            menu={menu}
            choose={choose}
            onEscape={() => {
              setOpen(false);
              btn.current?.focus();
            }}
          />
        </div>
      )}
    </div>
  );
}

/** The same choices as a plain menu: the groups, each group's plans, then the plans in none. */
export function PlanSelect({ q, menu, onChange }: { q: Choice; menu: Menu; onChange: (p: Choice) => void }) {
  const value = q.group ? `g:${q.group}` : q.plan ? `p:${q.plan}` : "";
  const known = !value || (q.group ? menu.groups.some((g) => g.id === q.group) : [...menu.groups.flatMap((g) => g.plans), ...menu.loose].some(([p]) => p === q.plan));
  const plans = (l: [string, string][]) => l.map(([id, text]) => <option key={id} value={`p:${id}`}>{text}</option>);
  return (
    <select className={"input sm" + (value ? " on" : "")} aria-label={PLAN_MENU_TEXT.label} value={value} onChange={(e) => onChange(e.target.value.startsWith("g:") ? pickGroup(e.target.value.slice(2)) : pickPlan(e.target.value.slice(2)))}>
      <option value="">{PLAN_MENU_TEXT.all}</option>
      {!known && <option value={value}>{PLAN_MENU_TEXT.missing}</option>}
      {menu.groups.length > 0 && <optgroup label={PLAN_MENU_TEXT.groups}>{menu.groups.map((g) => <option key={g.id} value={`g:${g.id}`}>{g.name}</option>)}</optgroup>}
      {menu.groups.filter((g) => g.plans.length > 1).map((g) => <optgroup key={g.id} label={g.name}>{plans(g.plans)}</optgroup>)}
      {menu.loose.length > 0 && <optgroup label={menu.groups.length ? PLAN_MENU_TEXT.loose : PLAN_MENU_TEXT.plans}>{plans(menu.loose)}</optgroup>}
    </select>
  );
}

function Panel({ q, menu, choose, onEscape }: { q: Choice; menu: Menu; choose: (p: Choice) => void; onEscape?: () => void }) {
  const [shown, setShown] = useState(() => openGroups(q, menu));
  const ref = useRef<HTMLDivElement>(null);
  const uid = useId();
  const toggle = (id: string, to?: boolean) =>
    setShown((s) => {
      const n = new Set(s);
      if (to ?? !n.has(id)) n.add(id);
      else n.delete(id);
      return n;
    });
  const stale = (q.plan && ![...menu.groups.flatMap((g) => g.plans), ...menu.loose].some(([p]) => p === q.plan)) || (q.group && !menu.groups.some((g) => g.id === q.group));

  const keys = (e: KeyboardEvent) => {
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (i: number) => items[Math.max(0, Math.min(items.length - 1, i))]?.focus();
    const group = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-group]")?.dataset.group;
    if (e.key === "ArrowDown") focus(at + 1);
    else if (e.key === "ArrowUp") focus(at - 1);
    else if (e.key === "Home") focus(0);
    else if (e.key === "End") focus(items.length - 1);
    else if (e.key === "ArrowRight" && group) toggle(group, true);
    else if (e.key === "ArrowLeft" && group) {
      // from a plan, back to its group's entry; on the group, close it
      const inPlans = (document.activeElement as HTMLElement).closest(".pm-plans");
      if (inPlans) ref.current?.querySelector<HTMLButtonElement>(`[data-group="${group}"] .pm-row .pm-item`)?.focus();
      else toggle(group, false);
    } else if (e.key === "Escape" && onEscape) {
      e.stopPropagation();
      onEscape();
    } else return;
    e.preventDefault();
  };

  const item = (key: string, text: string, pressed: boolean, pick: Choice, extra = "") => (
    <button key={key} type="button" className={"pm-item" + extra} aria-pressed={pressed} onClick={() => choose(pick)}>
      <span>{text}</span>
      {pressed && <Icon n="check" size="sm" />}
    </button>
  );

  return (
    <div className="pm-panel" ref={ref} role="group" aria-label={PLAN_MENU_TEXT.label} onKeyDown={keys}>
      {item("all", PLAN_MENU_TEXT.all, !q.group && !q.plan, { group: "", plan: "" })}
      {menu.groups.length > 0 && <div className="pm-h">{PLAN_MENU_TEXT.groups}</div>}
      {menu.groups.map((g) => {
        const isOpen = shown.has(g.id);
        const list = `${uid}-${g.id}`;
        return (
          <div key={g.id} className="pm-group" data-group={g.id}>
            <div className="pm-row">
              <button type="button" className="pm-toggle" aria-expanded={isOpen} aria-controls={list} aria-label={`${g.name}: ${isOpen ? "hide" : "show"} its ${planWords}`} onClick={() => toggle(g.id)}>
                <Icon n={isOpen ? "down" : "right"} size="sm" />
              </button>
              <button type="button" className="pm-item" aria-pressed={q.group === g.id} onClick={() => choose(pickGroup(g.id))}>
                <span>{g.name}</span>
                <span className="pm-n num" aria-label={`${g.plans.length} ${g.plans.length === 1 ? planWord : planWords}`}>
                  {g.plans.length}
                </span>
                {q.group === g.id && <Icon n="check" size="sm" />}
              </button>
            </div>
            {isOpen && (
              <div id={list} className="pm-plans">
                {g.plans.map(([id, text]) => item(id, text, q.plan === id, pickPlan(id), " pm-plan"))}
              </div>
            )}
          </div>
        );
      })}
      {menu.loose.length > 0 && <div className="pm-h">{menu.groups.length ? PLAN_MENU_TEXT.loose : PLAN_MENU_TEXT.plans}</div>}
      {menu.loose.map(([id, text]) => item(id, text, q.plan === id, pickPlan(id)))}
      {stale && item("stale", PLAN_MENU_TEXT.missing, true, q)}
    </div>
  );
}
