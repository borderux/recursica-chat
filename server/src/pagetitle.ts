// SPDX-License-Identifier: AGPL-3.0-only
// CIRCLECHAT_ENVIRONMENT_LABEL: the browser tab names the server's environment, so two servers can be
// told apart. Unset or empty, the tab reads "Recursica Chat"; set to "staging", it reads
// "Recursica Chat - staging".
//
// The server writes the title into each HTML page it serves (the web app's index.html, and the SPA
// fallback), so the tab is right before any script runs, the sign-in page included. Scripts, styles
// and every other file are served as they are.
//
// The label is trimmed. More than 60 characters, or any control character (a newline included),
// stops the server at start, so a bad value is never shown. The label is HTML-escaped in the page.

const NAME = "Recursica Chat";
const MAX = 60;

/** The label, or null when unset or empty. A bad value throws, naming the setting. */
export function environmentLabel(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.CIRCLECHAT_ENVIRONMENT_LABEL ?? "").trim();
  if (raw === "") return null;
  if (/\p{Cc}/u.test(raw)) throw new Error("CIRCLECHAT_ENVIRONMENT_LABEL: has a control character, such as a newline");
  if ([...raw].length > MAX) throw new Error(`CIRCLECHAT_ENVIRONMENT_LABEL: longer than ${MAX} characters`);
  return raw;
}

/** The browser tab's title. */
export function pageTitle(env: NodeJS.ProcessEnv = process.env): string {
  const label = environmentLabel(env);
  return label === null ? NAME : `${NAME} - ${label}`;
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

type Served = { body: Buffer; type: string } | null;

/**
 * Wraps the static handler (api.ts staticHandler): an HTML page gets the title. Reads the setting
 * once, at start.
 */
export function titledStatic(serve: (path: string) => Served, env: NodeJS.ProcessEnv = process.env): (path: string) => Served {
  const title = pageTitle(env);
  return (path) => {
    const f = serve(path);
    if (!f || !f.type.startsWith("text/html")) return f;
    return { ...f, body: Buffer.from(withTitle(f.body.toString("utf8"), title), "utf8") };
  };
}
