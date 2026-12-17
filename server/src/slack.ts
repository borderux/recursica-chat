// SPDX-License-Identifier: AGPL-3.0-only
// Slack, on or off for the whole server: CIRCLECHAT_SLACK.
//
// - Unset or "on": as before.
// - "off": nothing on this server reaches Slack, for a server whose chats must stay on it.
//     - The Slack bridge: a new one is refused, an existing one is never started and can't be turned
//       on, and Settings hides the bridge's page. One already saved can still be listed and deleted.
//     - Apps: Slack leaves the catalog, and a connection to Slack is refused, whether made from the
//       catalog or as a plain HTTP API whose address is on slack.com. A connection saved before the
//       switch stays listed, and every call it makes to Slack is refused, its test too.
//     - GET /api/state says slack "off", so a check from outside can tell, and the web app hides Slack.
// Any other value stops the server at start, so a typo fails closed rather than leaving Slack on.

export type SlackSetting = "on" | "off";

/** CIRCLECHAT_SLACK: on or off. Throws on a value it doesn't know. */
export function slackSetting(env: NodeJS.ProcessEnv = process.env): SlackSetting {
  const raw = (env.CIRCLECHAT_SLACK ?? "").trim().toLowerCase();
  if (!raw || raw === "on") return "on";
  if (raw === "off") return "off";
  throw new Error(`CIRCLECHAT_SLACK: "${raw}" isn't supported (use on or off, or leave it unset)`);
}

export const slackOff = (env: NodeJS.ProcessEnv = process.env) => slackSetting(env) === "off";

/** Whether an address is Slack's: slack.com or any name under it (api., hooks., wss-…). */
export function isSlackUrl(url: string | URL): boolean {
  let host: string;
  try {
    host = (typeof url === "string" ? new URL(url) : url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  return host === "slack.com" || host.endsWith(".slack.com");
}

/** The refusal of anything that would turn Slack on or reach it while it is off. */
export const SLACK_OFF = "Slack is off on this server, so nothing here can reach it.";
