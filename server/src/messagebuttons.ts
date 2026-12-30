// SPDX-License-Identifier: AGPL-3.0-only
// Buttons under an agent's message: one or two things a person may do with it, such as "Save it". Not a
// question: no task, nothing on the Board, nothing under "Needs input", and nobody has to press one.
//
// - A service gives them with its agent's message (agentvoice.ts): `buttons: [{ value, label }]` on
//   POST /api/service/chats/:id/agent-messages, or on PATCH /api/service/status/:messageId when the
//   status message ends as the answer. Not together with `question`. `workRoles` beside them, with a
//   question's names and checks (workroles.ts): only a person who holds one of them may press. Left out,
//   anyone in the chat may, also a person with no role; an empty list is a 400.
// - Only this field makes a button. Words in a message, a quote or a file never do.
// - POST /api/messages/:messageId/press { value }, for a person in the message's chat → 200 with the
//   state. The first press counts, for both buttons: a later one is 409. Someone who may not press gets
//   403, and the button stays for the others.
// - A press is recorded and told to the service that drives the agent, nothing more: what it does, and
//   whether this person may start that, is the service's to decide.
//     on its socket: { type: "button_pressed", ...state }
//     GET /api/service/messages/:messageId/buttons → the state, for a press it missed
//     state: { messageId, chatId, buttons, workRoles?, pressed: { value, label, by: { type, id, handle, name, workRoles }, at } | null }
// - PATCH /api/service/messages/:messageId/buttons { buttons: [] } takes them away; the message stays.
//   Once pressed, the line that says so stays too.
// - Stored in the message's own meta (meta.buttons), so it needs no table and goes with the message.
// - GET /api/service/features says messageButtons, true while agent voice is on.
import type { Hono } from "hono";
import type { App } from "./app.ts";
import type { DB } from "./db.ts";
import { now } from "./db.ts";
import { sayAnswer } from "./answerbubble.ts";
import { personHandle } from "./profile.ts";
import { driverOf, type ServiceAccount } from "./serviceaccounts.ts";
import { answerRefusal, orList, parseQuestionRoles, questionRoles, rolesOfPerson, shownRoles, workRolesOf, WorkRolesRefusal } from "./workroles.ts";

export const MAX_BUTTONS = 2;
export const MAX_BUTTON_LABEL = 40;
const VALUE = /^[A-Za-z0-9_.-]{1,64}$/;

export interface MessageButton {
  value: string;
  label: string;
}
/** What the message keeps. `by` is the person's id: their name is looked up when it's shown. */
export interface KeptButtons {
  list: MessageButton[];
  workRoles?: string[];
  pressed?: { value: string; label: string; by: string; at: number };
}

/** The buttons from a service's request, checked: undefined for none, or the reason they're refused, as a 400. */
export function parseButtons(db: DB, b: any): KeptButtons | undefined | { refused: string } {
  if (b?.buttons === undefined || b.buttons === null) return b?.workRoles === undefined ? undefined : { refused: "workRoles go only beside buttons here" };
  if (b.question !== undefined) return { refused: "a message carries a question or buttons, not both" };
  if (!Array.isArray(b.buttons) || !b.buttons.length || b.buttons.length > MAX_BUTTONS) return { refused: `buttons is a list of 1 to ${MAX_BUTTONS} of { value, label }` };
  const list: MessageButton[] = [];
  for (const raw of b.buttons) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { refused: "a button is { value, label }" };
    const { value, label, ...rest } = raw as Record<string, unknown>;
    if (Object.keys(rest).length) return { refused: "a button takes value and label only" };
    if (typeof value !== "string" || !VALUE.test(value)) return { refused: "a button's value is 1 to 64 of letters, digits, _ . and -" };
    if (list.some((x) => x.value === value)) return { refused: `the value ${value} is used twice` };
    const words = typeof label === "string" ? label.replace(/\s+/g, " ").trim() : "";
    if (!words || words.length > MAX_BUTTON_LABEL) return { refused: `a button's label is 1 to ${MAX_BUTTON_LABEL} characters` };
    list.push({ value, label: words });
  }
  // an empty list may be a service that looked for its roles and found none: it never opens a button to all
  if (Array.isArray(b.workRoles) && !b.workRoles.length) return { refused: "workRoles names no role: leave it out when anyone in the chat may press" };
  try {
    const roles = parseQuestionRoles(db, b.workRoles, true);
    return { list, ...(roles ? { workRoles: JSON.parse(roles) as string[] } : {}) };
  } catch (e) {
    if (e instanceof WorkRolesRefusal) return { refused: e.message };
    throw e;
  }
}

const keptOn = (m: { meta?: Record<string, any> } | undefined): KeptButtons | undefined => (Array.isArray(m?.meta?.buttons?.list) ? (m!.meta!.buttons as KeptButtons) : undefined);

/** Why this person may not press these buttons, or "" when they may. */
export function pressRefusal(db: DB, kept: Pick<KeptButtons, "workRoles">, userId: string): string {
  if (!kept.workRoles?.length) return "";
  const stored = JSON.stringify(kept.workRoles);
  if (!answerRefusal(db, stored, userId)) return "";
  const left = questionRoles(db, stored);
  return left.length ? `This button is for people with the role ${orList(shownRoles(workRolesOf(db), left))}. An admin can give you a role on the People page.` : "This button is for a role that is no longer on this server, so no one can press it.";
}

/** The state a service reads, and its event carries. */
function state(app: App, m: { id: string; chatId: string; meta: Record<string, any> }) {
  const kept = keptOn(m);
  const p = kept?.pressed;
  const name = p ? ((app.db.prepare("SELECT name FROM users WHERE id = ?").get(p.by) as { name: string } | undefined)?.name ?? "") : "";
  return {
    messageId: m.id,
    chatId: m.chatId,
    buttons: kept?.list ?? [],
    ...(kept?.workRoles ? { workRoles: kept.workRoles } : {}),
    pressed: p ? { value: p.value, label: p.label, by: { type: "user", id: p.by, handle: personHandle(app.db as any, p.by) ?? "", name, workRoles: rolesOfPerson(app.db, p.by) }, at: p.at } : null,
  };
}

/** The service's two routes. Called from drivenagents.ts, before the session check. */
export function registerServiceMessageButtons(api: Hono<any>, app: App, chatIds: (sid: string) => Set<string>): void {
  const own = (c: any) => {
    const s = c.get("service") as ServiceAccount;
    const m = app.svc.message(c.req.param("messageId"));
    return m && m.authorType === "agent" && driverOf(app.db, m.authorId) === s.id && chatIds(s.id).has(m.chatId) ? m : undefined;
  };
  api.get("/api/service/messages/:messageId/buttons", (c) => {
    const m = own(c);
    return m ? c.json(state(app, m)) : c.json({ error: "no such message" }, 404);
  });
  api.patch("/api/service/messages/:messageId/buttons", async (c) => {
    const b: any = await c.req.json().catch(() => null);
    if (!Array.isArray(b?.buttons) || b.buttons.length || Object.keys(b).length !== 1) return c.json({ error: "the body is { buttons: [] }: it takes the buttons away" }, 400);
    const m = own(c);
    if (!m) return c.json({ error: "no such message" }, 404);
    const kept = keptOn(m);
    if (kept && !kept.pressed) app.svc.updateMessageMeta(m.id, { buttons: undefined });
    return c.json(state(app, app.svc.message(m.id)!));
  });
}

/** The person's route. Called from api.ts after the session check. */
export function registerMessageButtonPress(api: Hono<any>, app: App, can: { seesChat: (u: any, chatId: string) => boolean }): void {
  const { db, svc } = app;
  api.post("/api/messages/:messageId/press", async (c: any) => {
    const u = c.get("user");
    const value = ((await c.req.json().catch(() => null)) as any)?.value;
    // no await from here on: two presses at once are taken one after the other
    const m = svc.message(c.req.param("messageId"));
    if (!m || !can.seesChat(u, m.chatId)) return c.json({ error: "no such message" }, 404);
    if (!svc.isMember(m.chatId, "user", u.id)) return c.json({ error: "Only people in this chat can press this button." }, 403);
    const kept = m.authorType === "agent" ? keptOn(m) : undefined;
    if (!kept) return c.json({ error: "This button isn't there any more." }, 409);
    if (kept.pressed) return c.json({ error: "Someone pressed this already." }, 409);
    if ((svc.chat(m.chatId) as any)?.archivedAt) return c.json({ error: "This chat is archived. Restore it first." }, 409);
    const button = kept.list.find((x) => x.value === value);
    if (!button) return c.json({ error: "no such button" }, 400);
    const why = pressRefusal(db, kept, u.id);
    if (why) return c.json({ error: why }, 403);
    // nobody would act on it: say so, and leave the button
    const service = driverOf(db, m.authorId);
    if (!service || !svc.isMember(m.chatId, "agent", m.authorId)) return c.json({ error: "The agent isn't in this chat any more, so nothing would happen." }, 409);
    svc.updateMessageMeta(m.id, { buttons: { ...kept, pressed: { ...button, by: u.id, at: now() } } });
    sayAnswer(app, m.chatId, u.id, button.label, { messageId: m.id });
    const s = state(app, svc.message(m.id)!);
    app.driven.buttonPressed(service, s);
    return c.json(s);
  });
}
