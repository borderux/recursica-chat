// SPDX-License-Identifier: AGPL-3.0-only
// The addresses a task's results may lead to (taskresults.ts), and the "Open" of a finished step (agentvoice.ts).
//
//   CIRCLECHAT_RESULT_ADDRESSES=https://git.example.com/acme,https://previews.example.com
//
// Comma-separated: https, a host, and a port where it isn't 443. With a path, only what is under it. Every other
// address is refused, by name. Without the setting no result takes an address: files and pictures work as ever, the
// answer says what is missing, and GET /api/service/features says resultLinks: false. A setting that can't be read is
// the same, and the log says why. An address stored before is left out as long as the list doesn't allow it.

const NAME = "CIRCLECHAT_RESULT_ADDRESSES";

interface Allowed {
  origin: string;
  /** "/" or a path that ends in "/". */
  under: string;
}

function parse(raw: string): Allowed[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      let u: URL;
      try {
        u = new URL(s);
      } catch {
        throw new Error(`"${s}" isn't an address`);
      }
      if (u.protocol !== "https:") throw new Error(`"${s}" must start with https://`);
      if (u.username || u.password || u.search || u.hash || u.hostname.includes("*")) throw new Error("an entry is an address with a host and at most a port and a path");
      return { origin: u.origin, under: u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/` };
    });
}

// read once for each value: the log says once what's wrong
let last: { raw: string; list: Allowed[] | null } | undefined;

/** The list, or null without one that can be used. */
export function resultAddresses(env: NodeJS.ProcessEnv = process.env, log: (line: string) => void = console.error): Allowed[] | null {
  const raw = (env[NAME] ?? "").trim();
  if (last?.raw === raw) return last.list;
  let list: Allowed[] | null = null;
  try {
    list = parse(raw);
    if (!list.length) list = null;
  } catch (e) {
    log(`Results: ${NAME} can't be used, so results take no address: ${(e as Error).message}`);
  }
  last = { raw, list };
  return list;
}

/** Why this address can't be opened from a result, or "" when it can. */
export function addressRefusal(url: string, env: NodeJS.ProcessEnv = process.env): string {
  const list = resultAddresses(env);
  if (!list) return `this server has no list of addresses for results yet, so a result takes a file or a picture only (${NAME})`;
  const u = new URL(url);
  // a hidden slash could lead out of the path that is allowed
  const hidden = /%(2f|5c)/i.test(u.pathname);
  const path = u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`;
  return list.some((a) => a.origin === u.origin && path.startsWith(a.under) && !(hidden && a.under !== "/")) ? "" : `results on this server may not lead to ${u.origin}${list.some((a) => a.origin === u.origin) ? u.pathname : ""} (${NAME})`;
}
