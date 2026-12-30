// SPDX-License-Identifier: AGPL-3.0-only
// Server-side commands for operators and hosting scripts. Writes to stdout.
//   node server/src/cli.ts export   full data export (tar.gz, see hosting.ts)
//   node server/src/cli.ts backup   database snapshot + agent folders (tar.gz), no vault key
//   node server/src/cli.ts state    {"users":n,"agents":n,"workspace":"..."} as JSON
//   node server/src/cli.ts set-password-hash <email>   new scrypt hash on stdin; signs that person out everywhere
//   node server/src/cli.ts session <email> [--minutes N]   root only: a session of at most an hour for a member (clisession.ts)
//   node server/src/cli.ts end-sessions <email>           root only: signs that member out everywhere
//   node server/src/cli.ts password-key <email> [--hours N]   root only: a one-time key that lets that member choose a password (passwordkeys.ts)
//   node server/src/cli.ts delete-person <email>          root only: a deactivated account with no work (deleteperson.ts)
//   node server/src/cli.ts set-provider <id> --base-url <url> --models <a,b>   root only: key on stdin (cliprovider.ts)
//   node server/src/cli.ts provider-key-hash <id>         root only: the SHA-256 of the provider's stored key
//   node server/src/cli.ts manage|unmanage <agent>        root only: an agent whose settings come from a repository (managed.ts)
//   node server/src/cli.ts agent-get <agent>              root only: a managed agent's settings as JSON
//   node server/src/cli.ts agent-set <agent> [--check]    root only: settings as JSON on stdin
//   node server/src/cli.ts agent-key <agent> <key>        root only: an agent's permanent key, set once (agentnames.ts)
//   node server/src/cli.ts agent-models                   root only: each agent's handle and model
//   node server/src/cli.ts agent-brings [<agent> <other> | <agent> --off]   root only: the one agent it may bring into a chat (bringagent.ts)
//   node server/src/cli.ts agent-stop [<agent> --off | --on]   root only: an agent that has no way to stop shows no Stop (agentstop.ts)
//   node server/src/cli.ts service-create|service-token|service-revoke <name>, service-list   root only: a program's service account (serviceaccounts.ts)
//   node server/src/cli.ts post-open-questions          root only: each open agent question the chat lacks, posted once (questionsinchat.ts)
// <agent> is an agent's handle or its permanent key.
// Uses CIRCLECHAT_DATA like the server. Safe to run while the server is up (SQLite WAL).
import { existsSync, readFileSync, mkdtempSync, mkdirSync, rmSync, cpSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { App } from "./app.ts";
import { REPO_ROOT } from "./agents/engines.ts";
import { exportWorkspace } from "./hosting.ts";
import { getSetting } from "./db.ts";
import { asDataOwner, sessionArgs, memberSession, endSessions } from "./clisession.ts";
import { providerArgs, setProvider, providerKeyHash } from "./cliprovider.ts";
import { agentGet, agentModels, agentSet, manage, parseSettings } from "./managed.ts";
import { setAgentKey } from "./agentnames.ts";
import { bringCommand } from "./bringagent.ts";
import { stopCommand } from "./agentstop.ts";
import { SERVICE_COMMANDS, serviceCommand } from "./serviceaccounts.ts";
import { deletePerson } from "./deleteperson.ts";
import { keyArgs, makePasswordKey } from "./passwordkeys.ts";
import { postOpenQuestionsNow } from "./questionsinchat.ts";

const dataDir = resolve(process.env.CIRCLECHAT_DATA ?? join(REPO_ROOT, "data"));
const ROOT_ONLY = new Set(["session", "end-sessions", "password-key", "delete-person", "set-provider", "provider-key-hash", "manage", "unmanage", "agent-get", "agent-set", "agent-models", "agent-key", "agent-stop", "agent-brings", "post-open-questions", ...SERVICE_COMMANDS]);
if (ROOT_ONLY.has(process.argv[2])) {
  const refused = asDataOwner(dataDir);
  if (refused) {
    console.error(refused);
    process.exit(2);
  }
}
const keyFile = join(dataDir, "master.key");
const masterKey = process.env.CIRCLECHAT_MASTER_KEY ?? (existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : "");
if (!masterKey) {
  console.error(`no vault key at ${keyFile}`);
  process.exit(2);
}
const app = new App({ dataDir, masterKey });
const cmd = process.argv[2];

const pipeTo = (stream: NodeJS.ReadableStream) =>
  new Promise<void>((ok, fail) => {
    stream.on("error", fail);
    stream.on("end", ok);
    stream.pipe(process.stdout);
  });

if (cmd === "export") {
  const out = await exportWorkspace(app);
  await pipeTo(Readable.fromWeb(out.stream as any));
} else if (cmd === "backup") {
  const dir = mkdtempSync(join(tmpdir(), "cc-backup-"));
  try {
    const root = join(dir, "backup");
    mkdirSync(root);
    app.db.exec(`VACUUM INTO '${join(root, "circlechat.db").replace(/'/g, "''")}'`);
    const agents = join(dataDir, "agents");
    if (existsSync(agents)) cpSync(agents, join(root, "agents"), { recursive: true });
    const files = join(dataDir, "files");
    if (existsSync(files)) cpSync(files, join(root, "files"), { recursive: true });
    const avatars = join(dataDir, "avatars");
    if (existsSync(avatars)) cpSync(avatars, join(root, "avatars"), { recursive: true });
    const tar = spawn("tar", ["-czf", "-", "-C", root, "."], { stdio: ["ignore", "pipe", "inherit"] });
    await pipeTo(tar.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else if (cmd === "state") {
  const n = (t: string) => (app.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n;
  process.stdout.write(JSON.stringify({ users: n("users WHERE left_at IS NULL"), agents: n("agents"), workspace: getSetting(app.db, "workspace_name") ?? "" }) + "\n");
} else if (cmd === "set-password-hash") {
  const email = String(process.argv[3] ?? "").toLowerCase();
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const hash = Buffer.concat(chunks).toString("utf8").trim();
  if (!/^scrypt\$[A-Za-z0-9_-]{16,}\$[A-Za-z0-9_-]{32,}$/.test(hash)) {
    console.error("stdin must be an scrypt hash");
    process.exit(2);
  }
  const u = app.db.prepare("SELECT id FROM users WHERE email = ? AND left_at IS NULL").get(email) as any;
  if (!u) {
    console.error(`no user ${email}`);
    process.exit(3);
  }
  app.db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").run(hash, u.id);
  app.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(u.id);
  process.stdout.write("ok\n");
} else if (cmd === "session" || cmd === "end-sessions") {
  try {
    if (cmd === "session") {
      const { email, minutes } = sessionArgs(process.argv.slice(3));
      const s = memberSession(app.db, email, minutes);
      console.error(`A session for ${email} until ${new Date(s.expiresAt).toISOString()}.`);
      process.stdout.write(s.token + "\n");
    } else {
      const email = String(process.argv[3] ?? "");
      if (!email || process.argv.length > 4) throw new Error("usage: cli.ts end-sessions <email>");
      console.error(`Ended ${endSessions(app.db, email)} session(s) of ${email.toLowerCase()}.`);
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(3);
  }
} else if (cmd === "password-key") {
  try {
    const { email, hours } = keyArgs(process.argv.slice(3));
    const k = makePasswordKey(app.db, email, hours);
    console.error(`A one-time password key for ${email.toLowerCase()}, until ${new Date(k.expiresAt).toISOString()}.`);
    process.stdout.write(k.key + "\n");
  } catch (e) {
    console.error((e as Error).message);
    process.exit(3);
  }
} else if (cmd === "delete-person") {
  try {
    if (process.argv.length !== 4) throw new Error("usage: cli.ts delete-person <email>");
    for (const line of deletePerson(app.db, process.argv[3])) process.stdout.write(line + "\n");
  } catch (e) {
    console.error((e as Error).message);
    process.exit(3);
  }
} else if (cmd === "set-provider" || cmd === "provider-key-hash") {
  try {
    if (cmd === "set-provider") {
      const p = providerArgs(process.argv.slice(3));
      const chunks: Buffer[] = [];
      for await (const c of process.stdin) chunks.push(c as Buffer);
      const done = setProvider(app, p, Buffer.concat(chunks).toString("utf8"));
      console.error(`Provider ${p.id} ${done}.`);
    } else {
      const id = String(process.argv[3] ?? "");
      if (!id || process.argv.length > 4) throw new Error("usage: cli.ts provider-key-hash <id>");
      const h = providerKeyHash(app, id);
      if (h) process.stdout.write(h + "\n");
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(3);
  }
} else if (["manage", "unmanage", "agent-get", "agent-set", "agent-models"].includes(cmd)) {
  try {
    const handle = String(process.argv[3] ?? "");
    const extra = process.argv.slice(4);
    if (cmd === "agent-models") {
      const out = agentModels(app.db);
      if (out) process.stdout.write(out + "\n");
    } else if (!handle || (cmd === "agent-set" ? extra.some((x) => x !== "--check") : extra.length)) {
      throw new Error(`usage: cli.ts ${cmd} <agent>${cmd === "agent-set" ? " [--check]" : ""}`);
    } else if (cmd === "manage" || cmd === "unmanage") {
      console.error(`@${handle.replace(/^@/, "")}: ${manage(app.db, handle, cmd === "manage")}.`);
    } else if (cmd === "agent-get") {
      process.stdout.write(JSON.stringify(agentGet(app.db, handle)) + "\n");
    } else {
      const chunks: Buffer[] = [];
      for await (const c of process.stdin) chunks.push(c as Buffer);
      const settings = parseSettings(Buffer.concat(chunks).toString("utf8"), (app.providers(false) as any[]).map((p) => p.id));
      const check = extra.includes("--check");
      const changed = agentSet(app.db, handle, settings, { check, say: console.error });
      process.stdout.write(changed.length ? `${check ? "would set" : "set"} ${changed.join(", ")}\n` : "up to date\n");
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(3);
  }
} else if (cmd === "agent-key") {
  try {
    const [agent, key] = process.argv.slice(3);
    if (!agent || !key || process.argv.length !== 5) throw new Error("usage: cli.ts agent-key <agent> <key>");
    console.error(`@${agent.replace(/^@/, "")}: key ${setAgentKey(app.db, agent, key)}.`);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(3);
  }
} else if (SERVICE_COMMANDS.includes(cmd)) {
  try {
    const r = serviceCommand(app.db, cmd, process.argv.slice(3));
    if (r.stderr) console.error(r.stderr);
    if (r.stdout) process.stdout.write(r.stdout + "\n");
  } catch (e) {
    console.error((e as Error).message);
    process.exit(3);
  }
} else if (cmd === "agent-brings") {
  try {
    console.log(bringCommand(app.db, process.argv.slice(3)));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(3);
  }
} else if (cmd === "agent-stop") {
  try {
    console.log(stopCommand(app.db, process.argv.slice(3)));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(3);
  }
} else if (cmd === "post-open-questions") {
  try {
    if (process.argv.length !== 3) throw new Error("usage: cli.ts post-open-questions");
    process.stdout.write(postOpenQuestionsNow(app) + "\n");
  } catch (e) {
    console.error((e as Error).message);
    process.exit(3);
  }
} else {
  console.error("usage: cli.ts export | backup | state | set-password-hash <email> | session <email> [--minutes N] | end-sessions <email> | password-key <email> [--hours N] | delete-person <email> | set-provider <id> --base-url <url> --models <a,b> | provider-key-hash <id> | manage|unmanage|agent-get <agent> | agent-set <agent> [--check] | agent-models | agent-key <agent> <key> | service-create|service-token|service-revoke <name> | service-list | agent-brings [<agent> <other> | <agent> --off] | agent-stop [<agent> --off | --on] | post-open-questions");
  process.exit(2);
}
app.db.close();
