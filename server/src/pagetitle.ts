// SPDX-License-Identifier: AGPL-3.0-only
// The browser tab names the server's environment first, so two servers can be told apart: "staging - Recursica Chat".
// With no name, it reads "Recursica Chat". The name is CIRCLECHAT_ENVIRONMENT_LABEL, or else the workspace's name in
// Settings (environmentName).
//
// The server writes the title into each HTML page it serves (the web app's index.html, and the SPA
// fallback), so the tab is right before any script runs, the sign-in page included. The web app's manifest,
// for an installed app, gets the same name. Scripts, styles and every other file are served as they are.
//
// The label is trimmed. More than 60 characters, or any control character (a newline included),
// stops the server at start, so a bad value is never shown. The name is HTML-escaped in the page.

/** The product's name where people read it, and what stands in for a workspace with no name. */
export const PRODUCT = "Recursica Chat";
const MAX = 60;

/** The label, or null when unset or empty. A bad value throws, naming the setting. */
export function environmentLabel(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.CIRCLECHAT_ENVIRONMENT_LABEL ?? "").trim();
  if (raw === "") return null;
  if (/\p{Cc}/u.test(raw)) throw new Error("CIRCLECHAT_ENVIRONMENT_LABEL: has a control character, such as a newline");
  if ([...raw].length > MAX) throw new Error(`CIRCLECHAT_ENVIRONMENT_LABEL: longer than ${MAX} characters`);
  return raw;
}

/** Which name counts: the label if it's set, or else the workspace's name, or else none. Decided here alone. */
export const environmentName = (label: string | null, workspace: string): string => label ?? workspace;

/** The browser tab's title. `workspace`: the workspace's name in Settings, as it is now. */
export function pageTitle(env: NodeJS.ProcessEnv = process.env, workspace = ""): string {
  const name = environmentName(environmentLabel(env), workspace).replace(/\p{Cc}+/gu, " ").trim();
  return name ? `${name} - ${PRODUCT}` : PRODUCT;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

/** The page with its first <title> set to the title. A page with no <title> is left as it is. */
export function withTitle(html: string, title: string): string {
  // a function replacement, so a "$" in the label is taken as it is
  return html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeHtml(title)}</title>`);
}

/** The web app's manifest with the title as the installed app's name. One that isn't JSON is left as it is. */
export function withAppName(manifest: string, title: string): string {
  try {
    return JSON.stringify({ ...JSON.parse(manifest), name: title, short_name: title }, null, 2);
  } catch {
    return manifest;
  }
}

type Served = { body: Buffer; type: string } | null;

/**
 * Wraps the static handler (api.ts staticHandler): an HTML page gets the title, and the manifest the app's name.
 * A bad label stops the server at start; the workspace's name is read each time, so a change in Settings shows at
 * the next loading.
 */
export function titledStatic(serve: (path: string) => Served, env: NodeJS.ProcessEnv = process.env, workspace: () => string = () => ""): (path: string) => Served {
  environmentLabel(env);
  return (path) => {
    const f = serve(path);
    const change = f?.type.startsWith("text/html") ? withTitle : f?.type === "application/manifest+json" ? withAppName : null;
    if (!f || !change) return f;
    return { ...f, body: Buffer.from(change(f.body.toString("utf8"), pageTitle(env, workspace())), "utf8") };
  };
}
