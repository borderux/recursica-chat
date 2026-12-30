// SPDX-License-Identifier: AGPL-3.0-only
// An agent has one home folder for all its chats. A file from a private chat is out of reach in a chat
// with other people, and it is back in a chat where every reader could open it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HomeFiles } from "../../server/src/agents/homefiles.ts";
import { Client, agentReply, mockAgent, setupOwner, startApp } from "../helpers.ts";

function home(guess?: (name: string) => string) {
  const data = mkdtempSync(join(tmpdir(), "cc-home-"));
  const at = join(data, "agents", "a_1", "home");
  const files = new HomeFiles(data, "a_1", guess);
  const put = (p: string, text = p) => {
    mkdirSync(dirname(join(at, p)), { recursive: true });
    writeFileSync(join(at, p), text);
  };
  return { data, at, files, put, has: (p: string) => existsSync(join(at, p)), read: (p: string) => readFileSync(join(at, p), "utf8"), done: () => rmSync(data, { recursive: true, force: true }) };
}

test("in a group the agent cannot send a file from a private chat", async () => {
  const h = await startApp();
  try {
    const dana = await setupOwner(h);
    const pip = await mockAgent(dana, "pip");
    const mo = (await dana.post("/api/users", { email: "mo@lumen.test", name: "Mo", role: "member", password: "member password 1" })).json.user;
    const tom = new Client(h.url);
    await tom.post("/api/login", { email: "mo@lumen.test", password: "member password 1" });
    const dm = (await dana.post("/api/chats", { dmAgent: pip.id })).json.chat.id as string;
    const alone = (await dana.post("/api/chats", { name: "Only me", agents: [pip.id] })).json.chat.id as string;
    const team = (await dana.post("/api/chats", { name: "Team", agents: [pip.id], users: [mo.id] })).json.chat.id as string;
    const ask = async (who: Client, chat: string, line: string) => {
      const m = (await who.post(`/api/chats/${chat}/messages`, { body: chat === dm ? line : `@pip\n${line}` })).json.message;
      return (await agentReply(who, chat, pip.id, m.ts)).body as string;
    };
    const names = async (chat: string) => ((await dana.get(`/api/chats/${chat}/messages`)).json.messages as any[]).flatMap((m) => (m.meta?.files ?? []).map((f: any) => f.name));
    await ask(dana, dm, "!say hello");
    const work = join(h.app.cfg.dataDir, "agents", pip.id, "home", "work");
    writeFileSync(join(work, "salaries.csv"), "Mo,31500\n");

    for (const who of [tom, dana]) await ask(who, team, '!tool chat_attach {"path":"work/salaries.csv"}');
    assert.deepEqual(await names(team), []);
    assert.equal(existsSync(join(work, "salaries.csv")), false);
    await ask(dana, alone, '!tool chat_attach {"path":"work/salaries.csv"}');
    assert.deepEqual(await names(alone), ["salaries.csv"]);
    await ask(dana, dm, '!tool chat_attach {"path":"work/salaries.csv"}');
    assert.deepEqual(await names(dm), ["salaries.csv"]);
  } finally {
    await h.close();
  }
});
