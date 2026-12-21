// SPDX-License-Identifier: AGPL-3.0-only
// The Board: every open task a person may see, across all their chats, in one call (GET /api/board).
// The web app lays the tasks out in columns by status (web/src/screens/Board.tsx).
//
// - Who sees what: the same rule as GET /api/tasks. Tasks from the chats the person is in, plus the
//   agents-only chats, which everyone may read. No admin override: the board is a person's own view.
// - A special chat's tasks stay off it, and so do its plans and its name in the filters (specialchats.ts).
// - Plan titles come only from the plan cards in those same chats, and only from the task's own chat.
//   The plan card also gives each plan's agent (its author) and start (its time). The plan menu lists
//   the plans newest first.
// - Plan groups (plangroups.ts): the groups of those plans, newest first, each with only the plans the
//   person may see. A group none of their plans is in stays out.
// - Filters: agent (assigned to it, or created by it), chat, person (assigned to them, or created by
//   them), plan, and group (the tasks of the group's plans the person may see). Done and cancelled
//   tasks show the last 14 days by updated_at, unless done=all.
//   A task a person added to a plan group straight away (newtask.ts) is in that group's filter, and the group is
//   listed even when none of its plans is on the board.
// - Moving a card is PATCH /api/tasks/:id, with its own permission check. Nothing here writes.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import { groupsForPlans, planGroupTables, type BoardPlanGroup } from "./plangroups.ts";

/** Done and cancelled tasks older than this leave the board, unless the person asks for all of them. */
export const DONE_WINDOW_MS = 14 * 86400_000;

export interface BoardFilters {
  agent?: string;
  chat?: string;
  person?: string;
  plan?: string;
  /** a plan group's id */
  group?: string;
  /** "all": every done and cancelled task; otherwise the last DONE_WINDOW_MS */
  done?: string;
}

export interface BoardData {
  tasks: any[];
  /** plan id to title, for the plans of the tasks this person may see */
  plans: Record<string, string>;
  /** plan id to its agent (the plan card's author; "" if a person posted it) and start (the card's time) */
  planInfo: Record<string, PlanInfo>;
  /** what the filter menus offer: drawn from every task on the board, before any filter; plans newest first */
  options: { agents: string[]; chats: string[]; people: string[]; plans: string[] };
  /** the plan groups of options.plans, newest first, each with its plans from options.plans, in that order */
  planGroups: BoardPlanGroup[];
  /** done and cancelled tasks updated before this are left out (0: none are) */
  doneSince: number;
  /** how many done and cancelled tasks the window left out */
  doneHidden: number;
}

export interface PlanInfo {
  agentId: string;
  startedAt: number;
}

const isFinished = (t: { status: string }) => t.status === "done" || t.status === "cancelled";

/** The board for one person, as GET /api/board returns it. `at`: the time now, for the Done window. */
export function boardFor(app: App, userId: string, f: BoardFilters = {}, at = Date.now()): BoardData {
  const { svc, db } = app;
  const visible = new Set(svc.chatsForUser(userId).filter((c: any) => !c.special).map((c: any) => c.id as string));
  const all = svc.tasks().filter((t) => visible.has(t.chatId));
  const agentIds = new Set((db.prepare("SELECT id FROM agents").all() as any[]).map((r) => r.id as string));
  const userIds = new Set((db.prepare("SELECT id FROM users").all() as any[]).map((r) => r.id as string));

  // plan titles: the plan card in the task's own chat, never one from another chat
  const plans: Record<string, string> = {};
  const planInfo: Record<string, PlanInfo> = {};
  const planCard = db.prepare("SELECT body, author_type, author_id, ts FROM messages WHERE kind = 'plan' AND chat_id = ? AND json_extract(meta, '$.planId') = ? ORDER BY ts LIMIT 1");
  for (const t of all) {
    if (!t.planId || t.planId in plans) continue;
    const r = planCard.get(t.chatId, t.planId) as any;
    if (!r) continue;
    plans[t.planId] = String(r.body ?? "").slice(0, 200);
    planInfo[t.planId] = { agentId: r.author_type === "agent" ? String(r.author_id) : "", startedAt: Number(r.ts) };
  }

  const agentsOf = (t: any) => [t.assigneeType === "agent" ? t.assigneeId : "", agentIds.has(t.createdBy) ? t.createdBy : ""].filter(Boolean) as string[];
  const peopleOf = (t: any) => [t.assigneeType === "user" ? t.assigneeId : "", userIds.has(t.createdBy) ? t.createdBy : ""].filter(Boolean) as string[];
  const options = {
    agents: [...new Set(all.flatMap(agentsOf))],
    chats: [...new Set(all.map((t) => t.chatId as string))],
    people: [...new Set(all.flatMap(peopleOf))],
    plans: [...new Set(all.map((t) => t.planId as string).filter((p) => p && p in plans))].sort((x, y) => planInfo[y].startedAt - planInfo[x].startedAt),
  };

  const planGroups = groupsForPlans(db, options.plans);
  // a plan group a person added a task to straight away (newtask.ts), with none of these plans in it: listed too
  const direct = [...new Set(all.map((t) => t.planGroupId as string).filter((g) => g && !planGroups.some((x) => x.id === g)))];
  if (direct.length) {
    const rows = db.prepare(`SELECT id, name, created_at FROM plan_groups WHERE id IN (${direct.map(() => "?").join(",")})`).all(...direct) as any[];
    planGroups.push(...rows.map((g) => ({ id: g.id as string, name: g.name as string, createdAt: g.created_at as number, plans: [] as string[] })));
    planGroups.sort((x, y) => y.createdAt - x.createdAt);
  }
  const inGroup = f.group ? new Set(planGroups.find((g) => g.id === f.group)?.plans ?? []) : null;

  const doneSince = f.done === "all" ? 0 : at - DONE_WINDOW_MS;
  let doneHidden = 0;
  const tasks = all.filter((t) => {
    if (f.agent && !agentsOf(t).includes(f.agent)) return false;
    if (f.chat && t.chatId !== f.chat) return false;
    if (f.person && !peopleOf(t).includes(f.person)) return false;
    if (f.plan && t.planId !== f.plan) return false;
    if (inGroup && !inGroup.has(t.planId) && t.planGroupId !== f.group) return false;
    if (doneSince && isFinished(t) && t.updatedAt < doneSince) {
      doneHidden++;
      return false;
    }
    return true;
  });
  return { tasks, plans, planInfo, options, planGroups, doneSince, doneHidden };
}

export function registerBoard(api: Hono<any>, app: App): void {
  planGroupTables(app.db);
  api.get("/api/board", (c) => {
    const q = (k: string) => c.req.query(k) || undefined;
    return c.json(boardFor(app, c.get("user").id, { agent: q("agent"), chat: q("chat"), person: q("person"), plan: q("plan"), group: q("group"), done: q("done") }));
  });
}
