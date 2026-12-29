// SPDX-License-Identifier: AGPL-3.0-only
// The Board's columns, its address and its moves (screens/Board.tsx; the data: server/src/board.ts).
import type { Task } from "./api.ts";
import { PLAN_GROUP_WORD, PLAN_GROUP_WORDS, planGroupWord, planGroupWords } from "./plangroupword.ts";
import { PLAN_WORD, PLAN_WORDS, planWord, planWords } from "./planword.ts";

export type Status = Task["status"];
export type ColumnKey = "needs_you" | "todo" | "progress" | "done";

export interface Column {
  key: ColumnKey;
  label: string;
  /** the statuses whose cards sit in this column */
  statuses: Status[];
  /** the status a card dropped here gets */
  target: Status;
}

/**
 * 2.0's task states, in four columns: checking sits with working, cancelled with done. Needs input sits
 * between To do and In progress, where a task waiting on a person stands in its work.
 */
export const COLUMNS: Column[] = [
  { key: "todo", label: "To do", statuses: ["todo"], target: "todo" },
  { key: "needs_you", label: "Needs input", statuses: ["needs_you"], target: "needs_you" },
  { key: "progress", label: "In progress", statuses: ["working", "checking"], target: "working" },
  { key: "done", label: "Done", statuses: ["done", "cancelled"], target: "done" },
];

/** The statuses a person may set, as the Tasks screen offers them (the card's status menu). */
export const STATUS_LABELS: [Status, string][] = [
  ["todo", "To do"],
  ["working", "In progress"],
  ["checking", "Checking"],
  ["needs_you", "Needs input"],
  ["done", "Done"],
  ["cancelled", "Canceled"],
];

export const columnOf = (s: Status): ColumnKey => COLUMNS.find((c) => c.statuses.includes(s))?.key ?? "todo";

/** The status a card gets when it's dropped on a column, or null when it's already there. */
export function dropStatus(from: Status, to: ColumnKey): Status | null {
  if (columnOf(from) === to) return null;
  return COLUMNS.find((c) => c.key === to)!.target;
}

export interface BoardQuery {
  agent: string;
  chat: string;
  person: string;
  plan: string;
  /** a plan group's id: the tasks of its plans */
  group: string;
  /** one column only, or "" for all four */
  column: ColumnKey | "";
  /** every done and cancelled task, not only the last 14 days */
  allDone: boolean;
}
const KEYS = ["agent", "chat", "person", "plan", "group", "column"] as const;

/** Every filter off (the Done window stays as it is). */
export const NO_FILTERS = { agent: "", chat: "", person: "", plan: "", group: "", column: "" } as const;

/** A column's key from an address, or "" for none or one the board doesn't have. */
const readColumn = (v: string | null): ColumnKey | "" => COLUMNS.find((c) => c.key === v)?.key ?? "";

/** The board's filters from its address: /board?agent=…&chat=…&person=…&plan=…&group=…&column=…&done=all */
export function readQuery(search: string): BoardQuery {
  const p = new URLSearchParams(search);
  return { agent: p.get("agent") ?? "", chat: p.get("chat") ?? "", person: p.get("person") ?? "", plan: p.get("plan") ?? "", group: p.get("group") ?? "", column: readColumn(p.get("column")), allDone: p.get("done") === "all" };
}

/** The columns the board shows for these filters: all four, or the one chosen. */
export const shownColumns = (q: Pick<BoardQuery, "column">) => (q.column ? COLUMNS.filter((c) => c.key === q.column) : COLUMNS);

/** The whole board, or one chat's part of it, with a card open (`task`) or none. */
export const boardOf = (chat = "", task = "") => boardUrl({ ...NO_FILTERS, chat, allDone: false }, task);

/**
 * Where an address of the Tasks screen leads now that the board has its work: /tasks to the board,
 * /tasks/<chat> to that chat's part, and a task's id, there or in ?task=, to its card.
 */
export function boardForTasks(id = "", task = ""): string {
  if (id.startsWith("t_")) return boardOf("", id);
  return boardOf(id, task);
}

/** The address part for these filters: empty ones and the default Done window stay out of it. */
export function writeQuery(q: BoardQuery): string {
  const p = new URLSearchParams();
  for (const k of KEYS) if (q[k]) p.set(k, q[k]);
  if (q.allDone) p.set("done", "all");
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** How many filters are on (the Done window doesn't count). */
export const filterCount = (q: BoardQuery) => KEYS.filter((k) => q[k]).length;

/** The agent a card names: the one it's assigned to, else the one that created it, if any. */
export function cardAgent(t: Pick<Task, "assigneeType" | "assigneeId" | "createdBy">, isAgent: (id: string) => boolean): string {
  if (t.assigneeType === "agent" && t.assigneeId) return t.assigneeId;
  return isAgent(t.createdBy) ? t.createdBy : "";
}

/** The open task's id from the board's address (/board?…&task=…), or "". */
export const readTask = (search: string) => new URLSearchParams(search).get("task") ?? "";

/** The board's address for these filters, with a task open (`id`) or none (""). */
export function boardUrl(q: BoardQuery, id = ""): string {
  const s = writeQuery(q);
  if (!id) return `/board${s}`;
  return `/board${s ? `${s}&` : "?"}task=${encodeURIComponent(id)}`;
}

/** A plan's agent and start, from its plan card (server/src/board.ts). */
export interface PlanInfo {
  agentId: string;
  startedAt: number;
}

/**
 * The plan menu's entries, in the order given (the server sends the newest first): each plan's title,
 * its agent and its start, so two plans of the same name tell apart. `agentName` and `when` are the
 * screen's own: the agent's name, and a time as the app writes it.
 */
export function planOptions(ids: string[], titles: Record<string, string>, info: Record<string, PlanInfo>, agentName: (id: string) => string, when: (ts: number) => string): [string, string][] {
  return ids.map((id) => {
    const i = info[id];
    const parts = [titles[id] || `A ${planWord}`, i?.agentId ? agentName(i.agentId) : "", i?.startedAt ? when(i.startedAt) : ""].filter(Boolean);
    return [id, parts.join(" · ")];
  });
}

/** A plan group as the board gets it (server/src/board.ts): its plans are the ones this person may see. */
export interface PlanGroupInfo {
  id: string;
  name: string;
  createdAt: number;
  plans: string[];
}

/** The plan menu: the plan groups, newest first, each with its plans, then the plans in no group. */
export interface PlanMenu {
  groups: { id: string; name: string; plans: [string, string][] }[];
  loose: [string, string][];
}

/**
 * The plan menu's entries. `planIds` are the board's plans, newest first; `groups` the board's plan
 * groups, newest first. Each plan is labelled as planOptions labels it.
 */
export function planMenu(groups: PlanGroupInfo[], planIds: string[], titles: Record<string, string>, info: Record<string, PlanInfo>, agentName: (id: string) => string, when: (ts: number) => string): PlanMenu {
  const label = new Map(planOptions(planIds, titles, info, agentName, when));
  const grouped = new Set(groups.flatMap((g) => g.plans));
  return {
    groups: groups.map((g) => ({ id: g.id, name: g.name, plans: g.plans.filter((p) => label.has(p)).map((p) => [p, label.get(p)!] as [string, string]) })),
    loose: planIds.filter((p) => !grouped.has(p)).map((p) => [p, label.get(p)!] as [string, string]),
  };
}

/** Choosing a plan group shows its plans' tasks; choosing a plan shows that plan's. One at a time. */
export const pickGroup = (id: string) => ({ group: id, plan: "" });
export const pickPlan = (id: string) => ({ plan: id, group: "" });

/** The plan groups that start open: the chosen one, or the one the chosen plan is in. */
export function openGroups(q: Pick<BoardQuery, "group" | "plan">, menu: PlanMenu): Set<string> {
  const open = new Set<string>();
  for (const g of menu.groups) if (g.id === q.group || (q.plan && g.plans.some(([p]) => p === q.plan))) open.add(g.id);
  return open;
}

/** The menu's text, every word of it about plan groups from plangroupword.ts, about plans from planword.ts. */
export const PLAN_MENU_TEXT = {
  label: `${PLAN_GROUP_WORD} or ${planWord}`,
  all: `All ${planGroupWords} and ${planWords}`,
  groups: PLAN_GROUP_WORDS,
  loose: `${PLAN_WORDS} in no ${planGroupWord}`,
  plans: PLAN_WORDS,
  missing: "Not on the board",
};

/** What the menu's button says for the board's choice. */
export function planMenuLabel(q: Pick<BoardQuery, "group" | "plan">, menu: PlanMenu): string {
  if (q.group) {
    const g = menu.groups.find((x) => x.id === q.group);
    return g ? `${PLAN_GROUP_WORD}: ${g.name}` : `${PLAN_GROUP_WORD}: ${PLAN_MENU_TEXT.missing}`;
  }
  if (q.plan) return [...menu.groups.flatMap((g) => g.plans), ...menu.loose].find(([p]) => p === q.plan)?.[1] ?? PLAN_MENU_TEXT.missing;
  return PLAN_MENU_TEXT.all;
}

/** The plan group a plan is in, among the board's, if any. */
export const groupOfPlan = (groups: PlanGroupInfo[], planId: string) => (planId ? groups.find((g) => g.plans.includes(planId)) : undefined);

/** A task's plan group, among the board's: its plan's, else the one a person added the task to (server/src/newtask.ts). */
export const groupOfTask = (groups: PlanGroupInfo[], t: Pick<Task, "planId" | "planGroupId">) =>
  groupOfPlan(groups, t.planId) ?? (t.planGroupId ? groups.find((g) => g.id === t.planGroupId) : undefined);

/** What a card says its task is part of: its plan group, else its plan, else nothing (null). A task that is only a question has no plan to name: it would say the question again. */
export function cardPlan(t: Pick<Task, "planId" | "planGroupId" | "asks">, groups: PlanGroupInfo[], plans: Record<string, string>): { label: string; name: string } | null {
  const g = groupOfTask(groups, t);
  if (g?.name) return { label: PLAN_GROUP_WORD, name: g.name };
  const plan = t.asks ? "" : plans[t.planId];
  return plan ? { label: PLAN_WORD, name: plan } : null;
}
