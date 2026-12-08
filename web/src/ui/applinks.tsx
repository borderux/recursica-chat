// SPDX-License-Identifier: AGPL-3.0-only
// Internal apps in the sidebar (server/src/apptickets.ts): one link per app for a person who holds a
// work role, from GET /api/state's appLinks. Each opens the app in a new tab through
// /api/apps/<name>/open, which signs the person in to the app with a short-lived ticket.
import { Icon } from "./ui.tsx";
import "../applinks.css";

export interface AppLink {
  name: string;
  label: string;
}

let links: AppLink[] = [];
/** Set at boot, from GET /api/state's appLinks (absent: none). */
export const setAppLinks = (given: unknown) => {
  links = Array.isArray(given) ? given.filter((a): a is AppLink => !!a && /^[a-z0-9-]{1,32}$/.test(a.name) && typeof a.label === "string") : [];
};
export const appLinks = () => links;
export const appHref = (name: string) => `/api/apps/${encodeURIComponent(name)}/open`;

export function AppLinks() {
  if (!links.length) return null;
  return (
    <div className="app-links">
      {links.map((a) => (
        <a key={a.name} href={appHref(a.name)} target="_blank" rel="noopener" aria-label={`${a.label} (opens in a new tab)`} title={a.label} data-app={a.name}>
          <Icon n="box" size="lg" />
        </a>
      ))}
    </div>
  );
}
