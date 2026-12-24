// SPDX-License-Identifier: AGPL-3.0-only
// A link to a card, clicked in a chat, opens the card over that chat (ui/cardinchat.tsx), so people keep
// their place: the address is /chats/<chat>?task=<id>. Closing it, Escape and Back all lead back to the same
// spot. From the card people may go on to the Board, which then shows only its plan group. Pure, for the tests.
import { boardUrl, groupOfTask, NO_FILTERS, readTask, type PlanGroupInfo } from "./board.ts";
import type { Task } from "./api.ts";

/** The task a link opens, when it's this server's link to one card on the Board; else "". */
export function cardOf(href: string, origin: string): string {
  let u: URL;
  try {
    u = new URL(href, origin);
  } catch {
    return "";
  }
  return u.origin === origin && u.pathname.replace(/\/+$/, "") === "/board" ? readTask(u.search) : "";
}

/** The chat's address with this card open over it, or with none (""). What else the address says stays. */
export function chatWithCard(chatId: string, search: string, taskId: string): string {
  const p = new URLSearchParams(search);
  if (taskId) p.set("task", taskId);
  else p.delete("task");
  const s = p.toString();
  return `/chats/${chatId}${s ? `?${s}` : ""}`;
}

/** The Board from a card in a chat: only the card's plan group, or its chat when it's in none. */
export function boardOfCard(t: Pick<Task, "chatId" | "planId" | "planGroupId">, groups: PlanGroupInfo[]): string {
  const g = groupOfTask(groups, t);
  return boardUrl({ ...NO_FILTERS, ...(g ? { group: g.id } : { chat: t.chatId }), allDone: false });
}
