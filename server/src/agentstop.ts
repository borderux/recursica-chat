// SPDX-License-Identifier: AGPL-3.0-only
// An agent that has no way to stop its work shows no Stop on it, for a button that does nothing helps nobody.
// The operator says so on the server's command line:
//
//   node server/src/cli.ts agent-stop <agent> --off    its work shows no Stop
//   node server/src/cli.ts agent-stop <agent> --on     it shows Stop again, as every agent's does at first
//   node server/src/cli.ts agent-stop                  the agents without one
//
// Work posted with wholeStop: true (agentvoice.ts) always shows Stop: its agent says that it takes one.
import type { DB } from "./db.ts";
import { agentNamed } from "./agentkeys.ts";

const ready = new WeakSet<object>();
function table(db: DB): void {
  if (ready.has(db)) return;
  db.exec("CREATE TABLE IF NOT EXISTS agent_no_stop (agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE)");
  ready.add(db);
}

/** Whether this agent has no way to stop its work. */
export function noStop(db: DB, agentId: string): boolean {
  table(db);
  return !!db.prepare("SELECT 1 FROM agent_no_stop WHERE agent_id = ?").get(agentId);
}

/** The command line's agent-stop. Returns what to print. Throws with a message. */
export function stopCommand(db: DB, args: string[]): string {
  table(db);
  if (!args.length) {
    const rows = db.prepare("SELECT a.handle FROM agent_no_stop n JOIN agents a ON a.id = n.agent_id ORDER BY a.handle").all() as { handle: string }[];
    return rows.length ? rows.map((r) => `@${r.handle} shows no Stop`).join("\n") : "Every agent's work shows Stop.";
  }
  const [who, on] = args;
  if (args.length !== 2 || !who || (on !== "--off" && on !== "--on")) throw new Error("usage: cli.ts agent-stop [<agent> --off | --on]");
  const a = agentNamed(db, who.replace(/^@/, "")) as { id: string; handle: string } | undefined;
  if (!a) throw new Error(`no agent @${who.replace(/^@/, "")}`);
  db.prepare(on === "--off" ? "INSERT OR IGNORE INTO agent_no_stop(agent_id) VALUES(?)" : "DELETE FROM agent_no_stop WHERE agent_id = ?").run(a.id);
  return on === "--off" ? `@${a.handle} shows no Stop now.` : `@${a.handle} shows Stop.`;
}
