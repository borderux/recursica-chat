// SPDX-License-Identifier: AGPL-3.0-only
// A picture in an agent's own message: POST /api/service/chats/:id/agent-messages takes
// picture: { taskId, file, alt }, a PNG or JPEG on a task of this chat, and what it shows. `text` may be left out then,
// so the message is the picture alone. The chat shows it small, and big after a click (web/src/ui/questionpicture.tsx).
// GET /api/service/features says messagePictures: true where this is.
import type { App } from "./app.ts";
import { CommentRefusal } from "./taskcomments.ts";
import { parsePicture } from "./questionseries.ts";

type Shown = { file: string; alt: string };

export function messagePicture(app: App, chatId: string, b: any): Shown | { refused: string } | undefined {
  try {
    return checked(app, chatId, b);
  } catch (e) {
    if (e instanceof CommentRefusal) return { refused: e.message };
    throw e;
  }
}

function checked(app: App, chatId: string, b: any): Shown | undefined {
  const p = b.picture;
  if (p === undefined || p === null) return undefined;
  if (b.question !== undefined) throw new CommentRefusal(400, "a question has its picture on its card");
  const { taskId, ...rest } = typeof p === "object" ? p : ({} as any);
  if (typeof taskId !== "string" || app.svc.task(taskId)?.chatId !== chatId) throw new CommentRefusal(400, "picture.taskId is the id of a task in this chat");
  if (rest.spot !== undefined) throw new CommentRefusal(400, "a message's picture has no spot");
  return parsePicture(app.db, taskId, rest, true) as Shown;
}
