// SPDX-License-Identifier: AGPL-3.0-only
// view_file: an agent looks at a picture, or at a PDF's page drawn as a picture, through a vision
// model, and gets back what the model sees as text. Every engine gets it, as it gets read_file.
//
// - What: a .png or .jpg in a chat the agent is in (a person's upload, uploads.ts, or an agent's or a
//   service's file), checked by its bytes, or a page of a PDF there, drawn in the PDF reader's
//   container (pdfpages.ts). A PDF with no page asked for gives its text, as read_file does.
// - Where it goes: one OpenAI-style chat request, the picture in it as a data: URL, to the agent's
//   own model provider, at the address and with the key the model proxy uses for the agent's turns
//   (modelproxy.ts), with the model set to the vision route: CIRCLECHAT_VISION_ROUTE, "vision" by
//   default. So the picture goes where the agent's every turn already goes, and nowhere else; a model
//   gateway in front of the agents decides, per agent, who may use the route. The picture never
//   enters the agent's sandbox, and no address comes from the agent.
// - An agent with no provider, a provider that isn't OpenAI-compatible, or a gateway that refuses
//   the route is told so in a sentence, and to ask a person.
// - Limits: the file's own (10 MB), a page's (pdfpages.ts), a question of at most 2,000 characters,
//   at most 20,000 characters of answer, and 3 minutes for the model.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { App } from "./app.ts";
import type { CallContext, ToolDef } from "./gateway.ts";
import { filesDir } from "./attachfiles.ts";
import { pictureType } from "./taskimages.ts";
import { isPictureName, readFileTool } from "./uploads.ts";
import { engineById, type ModelProvider } from "./agents/engines.ts";
import { pickProvider } from "./agents/runtime.ts";

export const VIEW = {
  questionChars: 2000,
  answerChars: 20_000,
  maxTokens: 2000,
  /** how long the vision model has to answer; changed by the tests only */
  timeoutMs: 3 * 60_000,
};

/** The vision route's name, as the model gateway knows it: CIRCLECHAT_VISION_ROUTE, or "vision". */
export function visionRoute(): string {
  const v = String(process.env.CIRCLECHAT_VISION_ROUTE ?? "").trim();
  return v && v.length <= 200 ? v : "vision";
}

export const DEFAULT_QUESTION = "Describe this picture fully: what it shows, how it is laid out, and every piece of text in it, word for word.";

/** The chat request that asks the vision model about one picture. */
export function visionRequest(route: string, mime: "image/png" | "image/jpeg", data: Buffer, question: string): any {
  return {
    model: route,
    stream: false,
    max_tokens: VIEW.maxTokens,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: question },
          { type: "image_url", image_url: { url: `data:${mime};base64,${data.toString("base64")}` } },
        ],
      },
    ],
  };
}

/** The model's answer from an OpenAI-style chat response, as text: "" when there is none. */
export function answerText(j: any): string {
  const c = j?.choices?.[0]?.message?.content;
  if (typeof c === "string") return c.trim();
  if (Array.isArray(c))
    return c
      .map((p: any) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : ""))
      .join("")
      .trim();
  return "";
}

const errorText = (j: any, raw: string) => String(j?.error?.message ?? j?.error ?? j?.detail ?? j?.message ?? raw).replace(/\s+/g, " ").trim().slice(0, 300);

/**
 * Asks the agent's vision route about a picture. Returns the model's answer, or a sentence for the
 * agent that says why there is none.
 */
export async function askVision(app: App, agent: { engine: string; model: string }, mime: "image/png" | "image/jpeg", data: Buffer, question: string): Promise<{ answer: string } | { refusal: string }> {
  const route = visionRoute();
  let p: ModelProvider | undefined;
  try {
    p = pickProvider(app.providers(true) as ModelProvider[], engineById(agent.engine)?.providerKinds ?? ["openai-compatible"], agent.model);
  } catch (e) {
    return { refusal: `You can't look at pictures: ${(e as Error).message}` };
  }
  if (!p) return { refusal: "You can't look at pictures: no model provider is set up for you. Ask a person to describe it, or an admin to set one up." };
  if (p.kind !== "openai-compatible")
    return { refusal: `You can't look at pictures: your model provider isn't an OpenAI-compatible model gateway, so it has no "${route}" route. Ask a person to describe it.` };
  let url: string;
  try {
    url = app.runtime.modelProxy.upstream(p, "v1", "/chat/completions");
  } catch (e) {
    return { refusal: `You can't look at pictures: ${(e as Error).message}` };
  }
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (p.apiKey) headers.authorization = `Bearer ${p.apiKey}`;
  let res: Response;
  let raw = "";
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(visionRequest(route, mime, data, question)), redirect: "manual", signal: AbortSignal.timeout(VIEW.timeoutMs) });
    raw = await res.text();
  } catch (e) {
    const slow = (e as Error).name === "TimeoutError";
    return { refusal: slow ? `The vision model didn't answer within ${Math.round(VIEW.timeoutMs / 1000)} seconds. Try again later, or ask a person to describe it.` : `Couldn't reach the vision model: ${(e as Error).message}` };
  }
  let j: any;
  try {
    j = JSON.parse(raw);
  } catch {}
  if (!res.ok) {
    const msg = errorText(j, raw);
    if ([401, 403, 404].includes(res.status) || (res.status === 400 && /model|route|access/i.test(msg)))
      return { refusal: `You have no vision route: the model gateway refused the "${route}" route (${res.status}${msg ? `: ${msg}` : ""}). Ask a person to describe it, or an admin to give you the route.` };
    return { refusal: `The vision model couldn't look at it (${res.status}${msg ? `: ${msg}` : ""}).` };
  }
  const answer = answerText(j);
  if (!answer) return { refusal: "The vision model gave no answer. Try again with a question, or ask a person to describe it." };
  return { answer: answer.length > VIEW.answerChars ? answer.slice(0, VIEW.answerChars) + "…" : answer };
}

export function viewFileTool(app: App): ToolDef {
  const readFile = readFileTool(app.uploads);
  return {
    name: "view_file",
    category: "core",
    description:
      "Look at a picture (a .png or .jpg) in a chat you are in, or at one page of a PDF there drawn as a picture, through the vision model; " +
      "you get back what it sees, as text. Ask a question to get a pointed answer, such as what a chart's numbers are. " +
      "Give page for a PDF's page, where its layout, pictures or a scan matter; without page, a PDF gives its text, as read_file does.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "the file's id, such as f_…" },
        page: { type: "number", description: "a PDF's page, from 1" },
        question: { type: "string", description: "what to look for; by default, a full description with every piece of text" },
        dpi: { type: "number", description: "a PDF page's sharpness, 50 to 200; 100 by default" },
      },
      required: ["id"],
    },
    run: async (a: any, ctx: CallContext) => {
      const { db, svc } = app;
      const r = db.prepare("SELECT * FROM files WHERE id = ?").get(String(a.id ?? "")) as any;
      if (!r || !svc.isMember(r.chat_id, "agent", ctx.agent.id)) throw new Error(`there is no file ${String(a.id)} in a chat you are in`);
      const question = String(a.question ?? "").trim().slice(0, VIEW.questionChars);
      const isPdf = /\.pdf$/i.test(r.name);
      let label = r.name as string;
      let mime: "image/png" | "image/jpeg";
      let data: Buffer;
      if (isPdf) {
        if (a.page === undefined || a.page === null) return readFile.run({ id: r.id }, ctx);
        const out = await app.uploads.pages.page(r, a.page, a.dpi);
        if ("error" in out) return `${out.error.startsWith(r.name) ? "" : `${r.name}: `}${out.error}.`;
        label = `${r.name}, page ${out.page}${out.pages ? ` of ${out.pages}` : ""}`;
        mime = "image/png";
        data = out.png;
      } else if (isPictureName(r.name)) {
        try {
          data = readFileSync(join(filesDir(app.cfg.dataDir), r.id));
        } catch {
          return `${r.name} is missing from the server.`;
        }
        const t = pictureType(data);
        if (!t) return `${r.name} isn't a PNG or a JPEG by its bytes, so it can't be looked at.`;
        mime = t;
      } else return `${r.name} isn't a picture or a PDF: read its text with read_file.`;
      const asked = question || (isPdf ? `This is ${label}. ${DEFAULT_QUESTION}` : DEFAULT_QUESTION);
      const seen = await askVision(app, ctx.agent, mime, data, asked);
      if ("refusal" in seen) return `${label}: ${seen.refusal}`;
      return `${label}, as the vision model sees it:\n\n${seen.answer}`;
    },
  };
}
