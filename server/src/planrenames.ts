// SPDX-License-Identifier: AGPL-3.0-only
// Plan names: the distinct name a plan an agent starts on its own gets, and renaming a plan or a plan
// group (plangroups.ts).
//
// - A service may send `subject` in place of a plan's title (serviceplans.ts). With no person's message
//   behind the plan (its planGroup has no messageId), the server names it "<agent> · <subject> ·
//   <start>", the start short and in the server's own time zone ("Dec 1 08:12"). A name some plan card
//   already has gets " (2)", " (3)" and so on, so two never collide. With a person's message behind it,
//   the subject is the name. A title, when sent, is the name as before.
// - Anyone who may see a plan may rename it: PATCH /api/plans/:id { title }. A person sees a plan whose
//   chat they may see, the Board's rule (svc.chatsForUser); admins get no extra right. One name per plan:
//   its plan card's text changes, and a message_updated event takes it to every client that shows it
//   (the chat's card, the Board, the plan menu).
// - Anyone who may see a plan group may rename it: PATCH /api/plan-groups/:id { name }. A group is
//   visible when at least one of its plans is. Each chat of its plans gets a plan_group event. When the
//   person asked to name the group renames it, their question is answered (plangroupnaming.ts).
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { MAX_PLAN_TEXT } from "./serviceplans.ts";
import { groupById, parseGroupName, renameGroup } from "./plangroups.ts";
import { answeredByRename } from "./plangroupnaming.ts";
import { planWord } from "./planword.ts";

export const MAX_SUBJECT = 120;
const pad = (n: number) => String(n).padStart(2, "0");

/** A plan's start, short, in the server's own time zone: "Dec 1 08:12". */
export function startStamp(ts: number): string {
  const d = new Date(ts);
  return `${d.toLocaleString("en-US", { month: "short" })} ${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A subject from a request, trimmed; or the reason it's refused. */
export function parseSubject(v: unknown): string | { error: string } {
  if (typeof v !== "string") return { error: `subject is text, 1 to ${MAX_SUBJECT} characters` };
  const t = v.replace(/\s+/g, " ").trim();
  if (!t) return { error: "subject is empty" };
  if (t.length > MAX_SUBJECT) return { error: `subject is longer than ${MAX_SUBJECT} characters` };
  return t;
}

/** `name`, or `name (2)`, `name (3)` and so on: the first no plan card has. */
export function distinctPlanName(db: DB, name: string): string {
  const taken = db.prepare("SELECT 1 FROM messages WHERE kind = 'plan' AND body = ? LIMIT 1");
  const base = name.slice(0, MAX_PLAN_TEXT);
  if (!taken.get(base)) return base;
  for (let n = 2; ; n++) {
    const tail = ` (${n})`;
    const next = base.slice(0, MAX_PLAN_TEXT - tail.length) + tail;
    if (!taken.get(next)) return next;
  }
}

/** The name of a plan an agent starts on its own: "<agent> · <subject> · <start>", distinct. */
export const ownPlanName = (db: DB, agentName: string, subject: string, at = now()) => distinctPlanName(db, `${agentName} · ${subject} · ${startStamp(at)}`);

const visibleChats = (app: App, uid: string) => new Set(app.svc.chatsForUser(uid).map((c: any) => c.id as string));

export function registerPlanRenames(api: Hono<any>, app: App): void {
  const { db, svc } = app;
  const body = async (c: any) => {
    try {
      return await c.req.json();
    } catch {
      return undefined;
    }
  };

  api.patch("/api/plans/:id", async (c) => {
    const pid = c.req.param("id");
    const cards = db.prepare("SELECT id, chat_id FROM messages WHERE kind = 'plan' AND json_extract(meta, '$.planId') = ?").all(pid) as any[];
    const seen = visibleChats(app, c.get("user").id);
    if (!cards.some((m) => seen.has(m.chat_id))) return c.json({ error: `no such ${planWord}` }, 404);
    const b = await body(c);
    if (b === undefined) return c.json({ error: "the body must be JSON" }, 400);
    const title = parseGroupName(b?.title, `the ${planWord}'s title`);
    if (title === undefined) return c.json({ error: `title is missing: text, 1 to ${MAX_PLAN_TEXT} characters` }, 400);
    if (typeof title === "object") return c.json({ error: title.error }, 400);
    // one name per plan: every card of it, each sent live where it shows
    for (const m of cards) {
      db.prepare("UPDATE messages SET body = ? WHERE id = ?").run(title, m.id);
      const msg = svc.message(m.id);
      if (msg) app.bus.emitEvent({ type: "message_updated", chatId: msg.chatId, message: msg });
    }
    return c.json({ plan: { id: pid, title } });
  });

  api.patch("/api/plan-groups/:id", async (c) => {
    const gid = c.req.param("id");
    const uid = c.get("user").id;
    const seen = visibleChats(app, uid);
    const plans = db.prepare("SELECT chat_id FROM plan_group_plans WHERE group_id = ?").all(gid) as any[];
    if (!groupById(db, gid) || !plans.some((p) => seen.has(p.chat_id))) return c.json({ error: "no such plan group" }, 404);
    const b = await body(c);
    if (b === undefined) return c.json({ error: "the body must be JSON" }, 400);
    const name = parseGroupName(b?.name, "the name");
    if (name === undefined) return c.json({ error: "name is missing" }, 400);
    if (typeof name === "object") return c.json({ error: name.error }, 400);
    const group = renameGroup(app, gid, name)!;
    answeredByRename(app, uid, gid);
    return c.json({ group: { id: group.id, name: group.name, createdAt: group.createdAt } });
  });
}
