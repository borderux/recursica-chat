# Configuration

CircleChat is configured with environment variables for the server, and with workspace settings that admins change in the web app. This page lists both, then describes the data folder and the vault key.

## Environment variables

The server reads these in `server/src/index.ts`. The operator commands in `server/src/cli.ts` read `CIRCLECHAT_DATA` and `CIRCLECHAT_MASTER_KEY` too.

| Variable | Default | What it does |
|---|---|---|
| `CIRCLECHAT_DATA` | `data/` in the repo root | The data folder: database, agent homes, vault key. The default is relative to the repo, not to the current directory. |
| `CIRCLECHAT_PORT` | `3100` | Port for the web app, the API, webhooks and the agents' tool endpoint. |
| `CIRCLECHAT_HOST` | `127.0.0.1` | Bind address. Keep the default and put a TLS proxy in front for the internet. |
| `CIRCLECHAT_MASTER_KEY` | read from `<data>/master.key`, created on first run | The vault key: 32 random bytes, base64url. If set, the file is not read or written. |
| `CIRCLECHAT_TRUST_PROXY` | off | Set to `1` behind a TLS reverse proxy. The server then trusts `X-Forwarded-Proto`, `X-Forwarded-Host` and `X-Forwarded-For`, so session cookies get the `Secure` flag and login limits count the real client address. Only safe when the server can be reached through the proxy alone. |
| `CIRCLECHAT_TOOL_DEFAULT` | none | Set to `block` and a connected app's tool with no policy is blocked, whatever its kind; unset, the kind decides (read: Allow, write: Ask, dangerous: Block). MCP tools stay off until reviewed either way. Any other value stops the server at start. See [Integrations](integrations.md#policies-allow-ask-block). |
| `CIRCLECHAT_AGENT_DIRECT_MESSAGES` | `on` | Set to `off` and people talk to an agent in a channel, not a direct message: a chat started with the Chats page's "+" (or from the agent's page), which people and other agents can join later; the agent answers every message from a person there while it is the only agent. The API refuses a new direct message. An existing one stays readable, closed to people's new messages and files, and may be archived; the agent's own posts there are still taken. Any value other than `on` or `off` stops the server at start. |
| `CIRCLECHAT_SLACK` | `on` | Set to `off` and nothing on the server reaches Slack. A new Slack bridge is refused, a saved one never starts and can't be turned on (it can still be deleted), and Settings hides the bridge's page. Slack leaves the apps catalog, a connection to Slack is refused (from the catalog, or as an HTTP API on `slack.com` or a name under it), and a saved one's calls and test are refused. `GET /api/state` says `slack: "off"`. Any value other than `on` or `off` stops the server at start. |
| `CIRCLECHAT_AGENT_VOICE` | `on` | The agents a service drives speak in the chat as themselves. A service posts the agent's own messages and one status line per piece of work, which changes in place, with the agent's helpers listed under it and Stop for people in the chat; the status line takes the place of the plan card it names. A service's note that names an agent shows as that agent. Services also post quiet lines for each other, a note or an agent's hand-off, which the chat hides. Set to `off` and, after a restart, the web app shows service notes, plan cards and the "hasn't picked this one up yet" note as before, and the agent voice routes and quiet lines answer 404 (see [API](api.md#agent-voice)). Any value other than `on` or `off` stops the server at start. |
| `CIRCLECHAT_TRAINING_CHOICE` | `off` | Set to `on` and a service's question may ask whether the person's answer trains the agent: `training: { label }` on the question puts a checkbox with that label under the answer controls, checked by default, and the answer stores `trains`. Off, `training` is ignored and nothing shows. Any other value stops the server at start. See [API](api.md#questions-on-a-task). |
| `CIRCLECHAT_GROUP_VERSIONS` | `off` | Set to `on` and a goal has versions people can save: **Save version** above the chat's message box, and the goal's versions in a task's window. What a version is, and saving one, are the service's. Any other value stops the server at start. See [API](api.md#a-plan-from-a-service). |
| `CIRCLECHAT_RESULT_ADDRESSES` | none | Where the links to what a task made may lead, comma-separated, such as `https://git.example.com/acme/site,https://previews.example.com`: `https` only, with a port where it isn't 443, and with a path only what is under it. Every other address is refused. Unset, or with an entry that can't be read, results take files and pictures but no address, and the log says why. Set it before the first start with this version. |
| `CIRCLECHAT_GOOGLE_CLIENT_ID` | none | Turns on **Sign in with Google** for owners and admins: the OAuth client's id. Google sends people back to `<first address in CIRCLECHAT_PUBLIC_URL>/auth/google/callback`, so `CIRCLECHAT_PUBLIC_URL` must be set, and that address must be the client's authorized redirect URI. Sign-in only finds an existing account by email: an owner or admin, or, with `CIRCLECHAT_GOOGLE_DOMAIN`, anyone whose email is in that domain, whatever their role. It never creates an account. It uses the authorization code flow with PKCE, a state and a nonce, and checks the ID token's issuer, audience, expiry, nonce and verified email. It asks Google for `openid email profile`. At each sign-in, the server keeps a copy of the person's Google photo as their avatar: only from `lh3.googleusercontent.com` (https, no redirects), at most 256 KB within 3 seconds, and only a JPEG, PNG or WebP by its first bytes. Browsers load it from this server, never from Google. A failed fetch never stops a sign-in. Add the `.../auth/userinfo.profile` scope under the client's **Data access**. Each sign-in also records the account's verified Google Workspace domain (the ID token's `hd`), or none for a personal account, never the email address; services that drive agents see it on the person's comments and answers (see [API](api.md#task-comments)). |
| `CIRCLECHAT_GOOGLE_CLIENT_SECRET_FILE` | none | Required with `CIRCLECHAT_GOOGLE_CLIENT_ID`: a file holding the client secret, read at each sign-in. It must be a plain file that others can't read or write. The secret itself never goes in the environment. |
| `CIRCLECHAT_GOOGLE_DOMAIN` | none | Only Google accounts of this Google Workspace domain may sign in (the ID token's `hd`). Everyone whose email is exactly in this domain (not a subdomain) may sign in with Google, whatever their role. |
| `CIRCLECHAT_PASSWORD_SIGNIN` | `all` | `members`: owners and admins must sign in with Google, and members still use passwords. `off`: nobody signs in with a password. Both need `CIRCLECHAT_GOOGLE_CLIENT_ID`, or the server won't start. A refused password sign-in is told only after the password is right, so it reveals nobody's role. To get back in without Google, set it to `all` and restart. |
| `CIRCLECHAT_ARCHIVE_ONLY` | off | Set to `1` and the server deletes nothing that people or agents wrote or uploaded. Deleting a person's upload, an agent's file on a task, a task comment or the whole workspace is refused with 403 and a note on what to do instead, and so is the CLI's `delete-person`: deactivate the person instead. Archiving chats and tasks, removing an agent (which archives it), deactivating a person, the export, and removing a setting such as a connection or an MCP server still work. `0` or unset is off. Any other value stops the server at start. |
| `CIRCLECHAT_ENVIRONMENT_LABEL` | none | A short name for this server, such as `staging`, shown first in the browser tab: `staging - Recursica Chat`. Unset or empty, the tab has the workspace's name from Settings instead, and with neither it reads `Recursica Chat`. The server writes the title into each HTML page it serves, so the tab is right before any script runs, the sign-in page included. The label is trimmed and HTML-escaped. More than 60 characters, or a control character such as a newline, stops the server at start. |
| `CIRCLECHAT_PUBLIC_URL` | none | Each address people open the app at, comma-separated, such as `https://chat.example.com`. Include the desktop app's server address. A browser request that changes something (`/api/*` with POST, PUT, PATCH or DELETE), and the `/ws` event socket, must come from one of these origins, by its `Origin` header (or `Sec-Fetch-Site: same-origin` when there is no `Origin`). A request with neither header is accepted only without a session cookie, such as a script using an API token. Unset, only a loopback page on the server's own host and port may change anything (local development), so behind a proxy every browser change is refused until this is set. Webhooks, the agents' tool endpoint and the model proxy are not checked: they never use the session cookie. A bad address stops the server at start. |
| `CIRCLECHAT_AGENT_LISTEN` | none | Linux: an extra address that serves only the agents' tool endpoint (`/mcp/*`) and `/healthz`. An IPv4 or IPv6 address, or an interface name such as `docker0`. If the interface has no address yet, the server retries every 5 seconds. See [Deployment](deployment.md#agents-on-linux). |
| `CIRCLECHAT_AGENT_EGRESS` | `open` | What agent containers may reach. `open`: Docker's normal network. `none`: only CircleChat itself (its tools and model proxy). `allowlist`: CircleChat plus `CIRCLECHAT_AGENT_EGRESS_ALLOW`. See [Security](security.md#agent-network-limits). |
| `CIRCLECHAT_AGENT_EGRESS_ALLOW` | none | For `allowlist`: comma-separated host names, such as `github.com,*.npmjs.org`. Ports 80 and 443 only. |
| `CIRCLECHAT_SANDBOXES` | `docker,local` | Which sandboxes agents may use. Set to `docker` and the API refuses the `local` sandbox, and the server won't start an agent that would run as a process on the server: one set to `local`, or one whose engine has no Docker image (the test engines). Such an agent runs as the server's user and can read the data folder and the vault key. An unknown name stops the server at start. |
| `CIRCLECHAT_AGENT_PORT` | same as `CIRCLECHAT_PORT` | Port for the `CIRCLECHAT_AGENT_LISTEN` listener, and the port in the default `CIRCLECHAT_AGENT_URL`. |
| `CIRCLECHAT_AGENT_URL` | `http://host.docker.internal:<agent port>` | The base URL agent containers use to reach the tool gateway. Containers start with `--add-host host.docker.internal:host-gateway`. |
| `CIRCLECHAT_PDF_IMAGE` | `circlechat/pdftext:latest` | The image that reads a PDF's text for people's uploads, built from `images/pdftext`. Best set to the image ID recorded when it was built, so the server runs exactly that image. See [People's uploads](agents.md#peoples-uploads). |
| `CIRCLECHAT_VISION_ROUTE` | `vision` | The model name `view_file` asks for when an agent looks at a picture or a PDF's page: the vision route on the model gateway in front of the agents. The request goes to the agent's own model provider, with its key, so the gateway decides which agents may use the route. See [People's uploads](agents.md#peoples-uploads). |
| `CIRCLECHAT_WARM_ON_BOOT` | on | Set to `0` to stop the server from starting the most recently used agents at boot. |
| `CIRCLECHAT_SEED` | none | Path to a seed file applied once on first boot, while there are no users. The file is deleted afterwards. See [Deployment](deployment.md#seed-file). |
| `CIRCLECHAT_HEAD_SCRIPT` | none | Path to a JavaScript file of your own, such as your analytics. The server serves it at `/head.js` and injects `<script src="/head.js"></script>` first inside `<head>` so it runs before the app bundle. CircleChat itself sends no usage data or error reports anywhere. |
| `CIRCLECHAT_MAX_UPLOAD_MB` | `25` | Maximum size in megabytes for a file uploaded to a chat or attached by an agent. |
| `CIRCLECHAT_BROWSER_IDLE_MIN` | `10` | Minutes of inactivity before an agent's browser container stops (can also be set in Settings, Server). |
| `CIRCLECHAT_BROWSER_MAX` | `2` | Maximum number of agent browser containers running at once per workspace (1 to 10; can also be set in Settings, Server). |
| `CIRCLECHAT_LOCAL_MODEL_URL` | none | Registers an OpenAI-compatible provider with the id `local` on first run, while no providers are saved yet. |
| `CIRCLECHAT_LOCAL_MODELS` | none | Comma-separated model names for the `local` provider above. |
| `CIRCLECHAT_TASK_SETTINGS_FILE` | none | A JSON file declaring per-task settings: `{ "settings": [ { "key", "label", "default", "choices": [ { "value", "label" } ] } ], "stall_minutes"? }`. Keys and values are 1 to 40 of `a-z`, `0-9` and `_`, labels at most 80 characters, 2 to 10 choices, and the default is one of them. `stall_minutes` (default 15) is only used in the chat line for a task that moved to a cloud model because it stalled. Each task then shows a choice for each setting, which its creator or an admin may change. Unset or missing, there are no settings. A file that doesn't pass the checks logs one error, and the server runs with no settings. See [API](api.md#task-settings). |
| `CIRCLECHAT_WORK_ROLES_FILE` | none | A JSON file declaring people's work roles, shown as **Roles**: what a person does on the team, separate from their access role. `{ "roles": ["Reviewer", "Approver"], "newPeople"?: ["Reviewer"] }`. `roles` holds 1 to 32 names, each 1 to 40 characters with no spaces at either end, unique ignoring case. `newPeople` lists roles every new account gets when it's created (setup, an admin adding a person, a seed file), each one of `roles`; default none. An admin gives people roles on the People page, and a service can ask a question that only people in some roles may answer. While it's on, a person with no role answers no question. Only signed-in people and services see the list, never the public `/api/state`. Unset or missing, the feature is off and nothing new shows. A file that doesn't pass the checks logs one error, and the feature is off. A role taken out of the file stays recorded for the people who held it but is ignored until it's back, and a question whose roles are all gone takes no answer. See [API](api.md#work-roles). |
| `CIRCLECHAT_GATEWAY_PORT` | none | Turns on a separate listener for a model gateway in front of the agents: it reads tasks' settings and records moves to a cloud model, and serves only `/gateway/*` (see [API](api.md#the-gateway-route)). Unset, there is no listener. The main port never serves `/gateway/*`. A value that isn't a port logs an error, and there is no listener. |
| `CIRCLECHAT_GATEWAY_HOST` | `127.0.0.1` | The address that listener binds to. |
| `CIRCLECHAT_GATEWAY_KEY_FILE` | none | A file holding the key the listener requires as `Authorization: Bearer <key>`, read once at start. No other credential works there, and this key works nowhere else. Without a usable file, the listener refuses every request. |
| `CIRCLECHAT_METRICS_URL` | none | The base URL (http or https) of a model gateway that keeps a record of its model calls and serves summaries at `/metrics/v1/summary`. With a key below, the **Metrics** page shows each model's calls, output speed, time to first token and tokens (see [API](api.md#model-metrics)). Unset, or with no usable key, the page says metrics aren't set up. Read at each request. |
| `CIRCLECHAT_METRICS_KEY_FILE` | none | A file holding the gateway's metrics key, sent as `Authorization: Bearer <key>`. It must be a plain file that others can't read or write. Read at each request, so a new key takes effect without a restart. |
| `CIRCLECHAT_METRICS_KEY` | none | The metrics key itself, used only when `CIRCLECHAT_METRICS_KEY_FILE` is unset. Prefer the file, which keeps the key out of the environment. |
| `CIRCLECHAT_APP_TICKETS` | none | Internal apps that people with a work role open from the sidebar, signed in with a short-lived ticket: a JSON list such as `[{"name":"reports","label":"Reports","url":"https://reports.example.com"}]`. `name` is 1 to 32 of `a-z`, `0-9` and `-`, unique. `label` is 1 to 40 characters. `url` is the app's https origin, with no path or query. 1 to 20 apps. Needs `CIRCLECHAT_APP_TICKET_KEY` too. Read once at start. Any bad entry logs one line saying why, and the feature is off. See [API](api.md#internal-apps). |
| `CIRCLECHAT_APP_TICKET_KEY` | none | The path to the Ed25519 private key (PEM) that signs those tickets, a plain file others can't read or write. Read once at start. The key itself never goes in a setting or a log. A file that isn't an Ed25519 key logs one line, and the feature is off. See [Making an app ticket key](#app-ticket-key). |

Other variables used only by tools and tests:

| Variable | Used by | What it does |
|---|---|---|
| `CIRCLECHAT_URL` | desktop app | The server address to open, instead of the saved one. |
| `CHROME_PATH` | `e2e/ui.e2e.ts`, `tools/screenshots.ts` | Path to Chrome. The default is the macOS install path. |
| `LOCAL_MODEL_URL`, `LOCAL_MODEL`, `SANDBOX` | `test/real/real-engines.ts` | The model server, model name and sandbox (`docker` or `local`) for real engine tests. |

### Making a vault key

To set `CIRCLECHAT_MASTER_KEY` yourself, generate 32 random bytes:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

The server refuses to start if the key does not decode to exactly 32 bytes.

### App ticket key

The key for `CIRCLECHAT_APP_TICKET_KEY`. Make one, and print its public key and `kid` for the apps that check the tickets:

```bash
node tools/app-ticket-key.ts --generate /path/to/app-ticket.pem   # a new Ed25519 key, mode 0600
node tools/app-ticket-key.ts --public /path/to/app-ticket.pem     # the public key (SPKI PEM) and its kid
```

Or with OpenSSL: `openssl genpkey -algorithm ed25519 -out app-ticket.pem && chmod 600 app-ticket.pem`, and `openssl pkey -in app-ticket.pem -pubout` for the public key. Neither command prints the private key. To change keys, give the apps the new public key first, then point the setting at the new key and restart.

## Workspace settings

These are stored in the `settings` table and changed in the web app.

| Setting | Where | Default | What it does |
|---|---|---|---|
| Workspace name | Settings, Server | `My team` | Shown in the app and in each agent's briefing. |
| Monthly limit | Settings, Models and keys | none | A spending cap for the whole workspace, in dollars. When reached, no agent starts a new turn until next month. |
| Per-agent budget | Agent profile, Spending | none | A monthly cap for one agent. |
| Sandbox memory | Settings API (`sandboxMemory`) | `2g` | Memory limit for each agent container, such as `2g` or `512m`. An engine with a higher minimum (OpenClaw needs `4g`) always gets at least that. |
| OAuth providers | Settings, Sign-in and app connections | none | Per-workspace Google and Microsoft OAuth client ID, encrypted client secret, Microsoft tenant (`common` by default), sign-in toggle and optional allowed domains for automatic joining. |
| App catalog | Settings, App catalog | none | Workspace Composio API key (encrypted in the vault), catalog sync controls and daily/monthly Composio tool call counts (and EUR cost in hosted managed mode). |
| Approvals | Settings, Approvals | on (6 always-ask presets) | Workspace switch for **Work on its own** and editable **Always ask** guard-rail list. |
| Outgoing email | Settings, Email | none | Workspace SMTP host, port, TLS setting, sender address and vault-encrypted password for email invites and password resets. |
| Agent browser | Settings, Server | on | Turns per-agent browsers on or off, shows browser image build state with **Build now**, plus idle stop time (`browserIdleMin`, default 10 min) and maximum running browsers (`browserMax`, default 2). |
| Public page links | Settings, Server | on | Allows or disables read-only `/p/<token>` share links for pages across the workspace. |
| Memory paused | Memory | off | While paused, nobody can save new memories. |

Two settings have no screen or API yet. You can set them directly in the database:

| Key | Default | What it does |
|---|---|---|
| `sandbox_cpus` | `2` | CPU limit for each agent container, passed to `docker run --cpus`. |
| `approval_ttl_ms` | `86400000` (24 hours) | How long an approval waits for an answer. No answer means no. |

```bash
sqlite3 data/circlechat.db \
  "INSERT INTO settings(key, value) VALUES('sandbox_cpus', '4')
   ON CONFLICT(key) DO UPDATE SET value = excluded.value"
```

New containers and new approvals pick up the change. Running agents keep their current limits until they restart.

## Fixed limits

These are set in code and are not configurable.

| Limit | Value | Where |
|---|---|---|
| Idle sleep | 15 minutes with nothing to do | `server/src/app.ts` |
| Turn timeout | 20 minutes per turn | `server/src/app.ts` |
| Agents warmed at boot | 4 most recent | `server/src/agents/runtime.ts` |
| Hand-off hops | 5 per goal | `server/src/services.ts` |
| Container processes | 512 (`--pids-limit`) | `server/src/agents/runtime.ts` |
| Session cookie | 30 days | `server/src/api.ts` |
| Wrong passwords | 20 per address and 10 per account in 15 minutes | `server/src/api.ts` |
| Request body for `/mcp/*` and `/hooks/*` | 2 MB | `server/src/server.ts` |

## The data folder

Everything CircleChat stores is in one folder, `CIRCLECHAT_DATA`.

```text
data/
  master.key                    vault key (mode 600), unless CIRCLECHAT_MASTER_KEY is set
  circlechat.db                 SQLite database in WAL mode
  circlechat.db-wal             write-ahead log (part of the database while the server runs)
  circlechat.db-shm
  files/                        uploaded chat files (stored by file id, never original filename)
  avatars/                      custom agent pictures (stored by agent id)
  catalog-logos/                cached app logos proxied from the Composio catalog
  agents/
    <agent id>/
      session.log.jsonl         the agent's activity log, shown in Watch
      home/                     mounted at /home/agent in the container
        work/                   the agent's working folder
        .hermes/ .openclaw/ .config/opencode/ .codex/ ...
                                engine config written by CircleChat at each start
  files/
    <file id>                   a file an agent attached (mode 600), listed in the files table
```

Some engines keep state that needs a real Linux filesystem on a Docker named volume instead, for example `cc-<agent id>-hermes` for Hermes. Those volumes are not in the data folder.

Engine config files in an agent's home hold a stand-in token for CircleChat's model proxy, not the provider's key (Gemini CLI is the exception). Treat the data folder as secret anyway: it holds the database and the vault key. See [Security](security.md#model-keys).

## The vault key

Keys for model providers, connected apps, MCP servers, the Slack bridge and hosting are stored in the `secrets` table, encrypted with AES-256-GCM. The key is `CIRCLECHAT_MASTER_KEY`, or `master.key` in the data folder.

- **Back it up separately.** `cli.ts backup` and the workspace export do not include it, by design.
- **Without it the vault can't be read.** A restored database with the wrong key starts, but every stored key fails to decrypt, so agents and connections stop working until you enter the keys again.
- **There is no key rotation command.** Changing the key makes the existing secrets unreadable.

On first run the server prints:

```text
Created a new vault key at /path/to/data/master.key. Back it up: without it, stored keys can't be read.
```
