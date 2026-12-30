// SPDX-License-Identifier: AGPL-3.0-only
// CircleChat server entry point.
//   CIRCLECHAT_DATA       data folder (default ./data)
//   CIRCLECHAT_PORT       port (default 3100)
//   CIRCLECHAT_HOST       bind address (default 127.0.0.1)
//   CIRCLECHAT_MASTER_KEY 32-byte base64url key for the vault (created on first run if missing)
//   CIRCLECHAT_AGENT_URL  how agents in containers reach this server (default http://host.docker.internal:<port>)
//   CIRCLECHAT_AGENT_EGRESS  open (default) | none | allowlist: what agent containers may reach (see agents/egress.ts)
//   CIRCLECHAT_AGENT_EGRESS_ALLOW  hosts agents may reach in allowlist mode, e.g. github.com,*.npmjs.org
//   CIRCLECHAT_AGENT_LISTEN  extra address (IP or interface) that serves only /mcp/* for agent containers. On Linux
//                         it is docker0 by itself, because host.docker.internal is the bridge IP there; "off" = none
//   CIRCLECHAT_TRUST_PROXY 1 = behind a TLS reverse proxy: honour X-Forwarded-Proto/Host (Secure cookies)
//   CIRCLECHAT_SEED       path to a seed file applied once on first boot, then deleted (see hosting.ts)
//   CIRCLECHAT_TASK_SETTINGS_FILE  JSON file declaring per-task settings (see tasksettings.ts)
//   CIRCLECHAT_WORK_ROLES_FILE  JSON file declaring people's work roles; unset, none (see workroles.ts)
//   CIRCLECHAT_AGENT_DIRECT_MESSAGES  on (default) | off: off, people talk to an agent in a channel, not a
//                         direct message (see agentdms.ts)
//   CIRCLECHAT_AGENT_VOICE  on (default) | off: off, a service's agents show as gray notes and plan cards again,
//                         and the agent voice routes answer 404 (see agentvoice.ts)
//   CIRCLECHAT_TRAINING_CHOICE  off (default) | on: on, a question may ask whether its answer trains the agent
//                         (see trainingchoice.ts)
//   CIRCLECHAT_GROUP_VERSIONS  "on": a goal has versions people can save (default: off; see groupversions.ts)
//   CIRCLECHAT_GATEWAY_PORT  port of a separate listener for the model gateway's routes; unset, none (see gatewayroute.ts)
//   CIRCLECHAT_GATEWAY_HOST  its bind address (default 127.0.0.1)
//   CIRCLECHAT_GATEWAY_KEY_FILE  file holding the key that listener requires
//   CIRCLECHAT_APP_TICKETS  JSON list of internal apps people open with a signed ticket; unset, none (see apptickets.ts)
//   CIRCLECHAT_APP_TICKET_KEY  path to the Ed25519 private key (PEM) that signs those tickets
//   CIRCLECHAT_HEAD_SCRIPT  optional path to an operator script served at /head.js and loaded by every page
//   CIRCLECHAT_MAX_UPLOAD_MB max chat file upload size in MB (default 25)
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { join, resolve } from "node:path";
import { App, newMasterKey } from "./app.ts";
import { AGENT_PORT_BY_ITSELF } from "./off.ts";
import { createHttpServer, createAgentServer, listenAgentServer } from "./server.ts";
import { agentListenSpec, applySeedFile, resolveListenAddress } from "./hosting.ts";
import { REPO_ROOT } from "./agents/engines.ts";
import { getSetting } from "./db.ts";
import { egressConfigFromEnv, ensureEgress } from "./agents/egress.ts";
import { allowedSandboxes } from "./agents/sandboxes.ts";
import { allowedOrigins } from "./origin.ts";
import { toolDefault } from "./toolpolicy.ts";
import { googleConfig, passwordSignIn, readClientSecret } from "./google.ts";
import { slackOff } from "./slack.ts";
import { taskSettingsOf } from "./tasksettings.ts";
import { workRolesOf } from "./workroles.ts";
import { startGatewayRoute } from "./gatewayroute.ts";
import { agentDirectMessages } from "./agentdms.ts";
import { agentVoice } from "./agentvoice.ts";
import { trainingChoice } from "./trainingchoice.ts";
import { groupVersions } from "./groupversions.ts";
import { appTicketsOf } from "./apptickets.ts";
import { holdWaitingTasks } from "./taskwaiting.ts";
import { holdStoppedTasks } from "./taskstopped.ts";

// fails here, before anything is written, on a sandbox name it doesn't know
const sandboxes = allowedSandboxes();
if (!sandboxes.has("local")) console.log("Sandboxes: docker only. Agents never run as a process on the server.");
// and on a direct-messages setting it doesn't know
if (!agentDirectMessages()) console.log("Direct messages to agents: off. People talk to an agent in a channel (CIRCLECHAT_AGENT_DIRECT_MESSAGES=off).");
// and on an agent voice setting it doesn't know
if (!agentVoice()) console.log("Agent voice: off. A service's agents show as notes and plan cards (CIRCLECHAT_AGENT_VOICE=off).");
// and on a training choice setting it doesn't know
if (trainingChoice()) console.log("Training choice: on. A question may ask whether its answer trains the agent (CIRCLECHAT_TRAINING_CHOICE=on).");
if (groupVersions()) console.log("Goal versions: on. People can save the open version of a goal (CIRCLECHAT_GROUP_VERSIONS=on).");
// and on a tool default it doesn't know
if (toolDefault() === "block") console.log("Tools: a connected app's tool with no rule is blocked (CIRCLECHAT_TOOL_DEFAULT=block).");
// fails here too, on an address it can't read
const origins = allowedOrigins();
// and on sign-in settings that don't fit, or a client secret file it can't use
const google = googleConfig();
if (google) readClientSecret(google.secretFile);
const passwords = passwordSignIn();
// and on a Slack setting it doesn't know
if (slackOff()) console.log("Slack: off. No bridge starts, and no app reaches Slack (CIRCLECHAT_SLACK=off).");
console.log(google ? `Sign-in with Google: on for ${google.domain ? `everyone at ${google.domain}` : "owners and admins"}. Passwords: ${passwords}.` : "Sign-in with Google: off.");
console.log(
  origins
    ? `Pages allowed to change anything: ${origins.join(", ")}`
    : "CIRCLECHAT_PUBLIC_URL isn't set: only a loopback page on this server's own host and port may change anything (local development). Set it to the address people use.",
);
const dataDir = resolve(process.env.CIRCLECHAT_DATA ?? join(REPO_ROOT, "data"));
mkdirSync(dataDir, { recursive: true });
const keyFile = join(dataDir, "master.key");
let masterKey = process.env.CIRCLECHAT_MASTER_KEY ?? "";
if (!masterKey) {
  if (existsSync(keyFile)) masterKey = readFileSync(keyFile, "utf8").trim();
  else {
    masterKey = newMasterKey();
    writeFileSync(keyFile, masterKey + "\n", { mode: 0o600 });
    chmodSync(keyFile, 0o600);
    console.log(`Created a new vault key at ${keyFile}. Back it up: without it, stored keys can't be read.`);
  }
}

const port = Number(process.env.CIRCLECHAT_PORT ?? 3100);
const host = process.env.CIRCLECHAT_HOST ?? "127.0.0.1";
const maxUploadMb = process.env.CIRCLECHAT_MAX_UPLOAD_MB ? Number(process.env.CIRCLECHAT_MAX_UPLOAD_MB) : undefined;
let egressCfg: { mode: "open" | "none" | "allowlist"; allow: string[] } = { mode: "open", allow: [] };
try {
  egressCfg = egressConfigFromEnv();
} catch {}
const app = new App({
  dataDir,
  masterKey,
  trustProxy: process.env.CIRCLECHAT_TRUST_PROXY === "1",
  warmOnBoot: process.env.CIRCLECHAT_WARM_ON_BOOT !== "0",
  maxUploadMb,
  egressMode: egressCfg.mode,
  egressAllow: egressCfg.allow,
});
// work roles (a bad file logs one error, and they're off), read before the seed file so its owner gets newPeople
const workRoles = workRolesOf(app.db);
if (workRoles) console.log(`Work roles: ${workRoles.roles.join(", ")}.${workRoles.newPeople.length ? ` New people get: ${workRoles.newPeople.join(", ")}.` : ""}`);
// internal apps opened with a signed ticket (a bad setting logs one error, and they're off)
const appTickets = appTicketsOf(app.db);
if (appTickets) console.log(`App tickets: ${appTickets.apps.map((a) => `${a.name} (${a.url})`).join(", ")}, key ${appTickets.kid}.`);

if (process.env.CIRCLECHAT_SEED) {
  try {
    const r = applySeedFile(app, process.env.CIRCLECHAT_SEED);
    if (r !== "missing") console.log(`Seed file ${r}.`);
  } catch (e) {
    // a bad seed must not leave a half-made workspace behind silently
    console.error(`Seed file failed: ${(e as Error).message}`);
    process.exit(1);
  }
}

// first run in dev: a local OpenAI-compatible model server can be registered from env
if (process.env.CIRCLECHAT_LOCAL_MODEL_URL && !getSetting(app.db, "providers")) {
  app.upsertProvider({
    id: "local",
    kind: "openai-compatible",
    baseUrl: process.env.CIRCLECHAT_LOCAL_MODEL_URL,
    apiKey: "",
    models: (process.env.CIRCLECHAT_LOCAL_MODELS ?? "").split(",").filter(Boolean),
    label: "Local models",
  });
}

// tasks that wait on a person's answer but were stored at another open status, such as from a restored save (taskwaiting.ts)
holdStoppedTasks(app); // and the stopped ones kept from when they stood in To do (taskstopped.ts)
const held = holdWaitingTasks(app);
if (held) console.log(`Moved ${held} task${held === 1 ? "" : "s"} waiting on a person's answer to Needs you.`);

const server = createHttpServer(app);
// per-task settings (a bad file logs one error, and tasks have none), and the gateway's own listener
const declared = taskSettingsOf(app.db).settings;
if (declared.length) console.log(`Task settings: ${declared.map((s) => s.label).join(", ")}.`);
const gatewayRoute = startGatewayRoute(app);

// Agent containers on Linux: a narrow /mcp/*-only listener on the docker bridge.
const { spec: agentSpec, auto: agentAuto } = agentListenSpec({ listen: process.env.CIRCLECHAT_AGENT_LISTEN, agentUrl: process.env.CIRCLECHAT_AGENT_URL, host });
const agentListen = agentAuto && !AGENT_PORT_BY_ITSELF ? "" : agentSpec; // off.ts
const agentPort = Number(process.env.CIRCLECHAT_AGENT_PORT ?? port);
const agentServer = agentListen ? createAgentServer(app) : null;
const agentListener = agentServer ? listenAgentServer(agentServer, {
      spec: agentListen,
      port: agentPort,
      resolveAddress: resolveListenAddress,
      // Not asked for: don't hold up the start, and stay quiet when Docker has no bridge here (Docker Desktop, rootless).
      ...(agentAuto ? { maxWaitMs: 1_000, log: (m: string) => void (m.startsWith("Waiting") || console.log(m)), warn: (m: string) => void (m.includes("not listening after") || console.error(m)) } : {}),
    }) : null;
server.listen(port, host, async () => {
  app.gateway.publicUrl = `http://127.0.0.1:${port}`;
  app.gateway.agentReachableUrl = process.env.CIRCLECHAT_AGENT_URL ?? `http://host.docker.internal:${agentPort}`;
  if (agentListener && !agentAuto && !agentServer?.listening) {
    console.log(`Waiting for agent gateway on ${agentListen}:${agentPort} before starting agents...`);
  }
  if (agentListener) await agentListener.ready;
  // network limits for agent containers: set up before any agent starts, and fail closed
  try {
    const eg = egressConfigFromEnv();
    if (eg.mode !== "open") {
      app.runtime.egressPending = true;
      const u = new URL(app.gateway.agentReachableUrl);
      app.runtime.egress = await ensureEgress(eg, dataDir, [`${u.hostname}:${u.port || (u.protocol === "https:" ? 443 : 80)}`]);
      console.log(`Agent network: ${eg.mode}${eg.allow.length ? ` (${eg.allow.join(", ")})` : ""}, through ${app.runtime.egress?.network}`);
    }
  } catch (e) {
    app.runtime.egressError = (e as Error).message;
    console.error(`Agent network limits could not be set up, so agents won't start: ${app.runtime.egressError}`);
  } finally {
    app.runtime.egressPending = false;
  }
  app.start();
  console.log(`CircleChat is running on http://${host === "0.0.0.0" ? "localhost" : host}:${port}`);
});

const shutdown = async () => {
  server.close();
  agentListener?.stop();
  agentServer?.close();
  gatewayRoute?.close();
  await app.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
