// SPDX-License-Identifier: AGPL-3.0-only
// CIRCLECHAT_ARCHIVE_ONLY=1 (server/src/archiveonly.ts): the routes that delete what people or
// agents wrote or uploaded refuse with 403 and say what to do instead, before the route's own
// checks, and delete-person refuses. Archiving still works, and with the setting off every route
// answers as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, setupOwner, mockAgent } from "./helpers.ts";
import { archiveOnly, archiveOnlyRefusal, deletePersonRefusal } from "../server/src/archiveonly.ts";
import { deletePerson, DeleteRefusal } from "../server/src/deleteperson.ts";

const ON = { CIRCLECHAT_ARCHIVE_ONLY: "1" };

async function withSetting<T>(value: string | undefined, f: () => Promise<T>): Promise<T> {
  const before = process.env.CIRCLECHAT_ARCHIVE_ONLY;
  if (value === undefined) delete process.env.CIRCLECHAT_ARCHIVE_ONLY;
  else process.env.CIRCLECHAT_ARCHIVE_ONLY = value;
  try {
    return await f();
  } finally {
    if (before === undefined) delete process.env.CIRCLECHAT_ARCHIVE_ONLY;
    else process.env.CIRCLECHAT_ARCHIVE_ONLY = before;
  }
}

test("the setting: 1 is on, 0 or unset is off, anything else stops the server", () => {
  assert.equal(archiveOnly({}), false);
  assert.equal(archiveOnly({ CIRCLECHAT_ARCHIVE_ONLY: "" }), false);
  assert.equal(archiveOnly({ CIRCLECHAT_ARCHIVE_ONLY: "0" }), false);
  assert.equal(archiveOnly({ CIRCLECHAT_ARCHIVE_ONLY: " 1 " }), true);
  for (const bad of ["yes", "true", "on", "2"]) assert.throws(() => archiveOnly({ CIRCLECHAT_ARCHIVE_ONLY: bad }), /CIRCLECHAT_ARCHIVE_ONLY: ".*" isn't 1 or 0/);
});

test("which requests are refused, and what each refusal suggests", () => {
  assert.match(archiveOnlyRefusal("DELETE", "/api/files/f_1", ON)!, /^Nothing is deleted on this server \(CIRCLECHAT_ARCHIVE_ONLY\)\. Archive the chat/);
  assert.match(archiveOnlyRefusal("delete", "/api/service/files/f_1/", ON)!, /Archive the task/);
  assert.match(archiveOnlyRefusal("DELETE", "/api/tasks/t_1/comments/k_1", ON)!, /Add a comment that corrects it/);
  assert.match(archiveOnlyRefusal("POST", "/api/workspace/delete", ON)!, /Export the workspace/);
  // reading a file, removing an agent (it archives), and removing a setting go on
  for (const [m, p] of [
    ["GET", "/api/files/f_1"],
    ["DELETE", "/api/agents/a_1"],
    ["DELETE", "/api/connections/x_1"],
    ["DELETE", "/api/mcp/x_1"],
    ["POST", "/api/chats/c_1/archive"],
    ["GET", "/api/workspace/export"],
  ])
    assert.equal(archiveOnlyRefusal(m, p, ON), null, `${m} ${p}`);
  assert.equal(archiveOnlyRefusal("DELETE", "/api/files/f_1", {}), null, "off: nothing refused");
  assert.match(deletePersonRefusal(ON)!, /Deactivate the person instead/);
  assert.equal(deletePersonRefusal({}), null);
});

test("on: each deleting route refuses before its own checks, archiving works, and delete-person refuses", async () => {
  await withSetting("1", async () => {
    const h = await startApp();
    try {
      const owner = await setupOwner(h);
      const designer = await mockAgent(owner, "designer");
      const chat = (await owner.post("/api/chats", { name: "Group", agents: [designer.id] })).json.chat;

      const file = await owner.del("/api/files/f_none");
      assert.equal(file.status, 403, "refused, not 404: the setting answers first");
      assert.match(file.json.error, /Nothing is deleted on this server/);
      assert.equal((await owner.del("/api/tasks/t_none/comments/k_none")).status, 403);
      const ws = await owner.post("/api/workspace/delete", { password: "correct horse battery", confirm: "Lumen" });
      assert.equal(ws.status, 403);
      assert.equal((await owner.get("/api/state")).json.workspace, "Lumen", "the workspace stays");
      // the service route refuses before it asks for a service token
      const svc = await fetch(`${h.url}/api/service/files/f_none`, { method: "DELETE" });
      assert.equal(svc.status, 403);

      assert.equal((await owner.post(`/api/chats/${chat.id}/archive`, {})).status, 200, "archiving still works");
      assert.equal((await owner.del(`/api/agents/${designer.id}`)).status, 200, "removing an agent archives it");

      assert.throws(() => deletePerson(h.app.db, "person-a@example.com"), (e: unknown) => e instanceof DeleteRefusal && /Deactivate the person instead/.test((e as Error).message));
    } finally {
      await h.close();
    }
  });
});

test("off: the routes answer as before", async () => {
  await withSetting(undefined, async () => {
    const h = await startApp();
    try {
      const owner = await setupOwner(h);
      assert.equal((await owner.del("/api/files/f_none")).status, 404, "the route's own answer");
    } finally {
      await h.close();
    }
  });
});
