// SPDX-License-Identifier: AGPL-3.0-only
// The bar at the bottom of a phone (phone.css): "More" with the screens that have no icon of their own
// there, and the back bar over a picked item. Upstream's layout, with this app's screens.
import { useEffect, useState } from "react";
import { useStore } from "../store.tsx";
import { appHref, appLinks } from "./applinks.tsx";
import { Icon } from "./ui.tsx";

const MORE = [
  ["memory", "memory", "Memory", "/memory"],
  ["metrics", "signal", "Metrics", "/metrics"],
  ["settings", "gear", "Settings", "/settings/server"],
] as const;

export function PhoneMore({ rail }: { rail: string }) {
  const { go, path } = useStore();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  const here = MORE.some(([k]) => k === rail);
  return (
    <>
      <button type="button" className={"rail-more" + (here || open ? " on" : "")} aria-label="More" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon n="more" size="lg" />
      </button>
      {open && (
        <div className="phone-more-backdrop" onClick={() => setOpen(false)}>
          <div className="phone-more-sheet" role="menu" aria-label="More" onClick={(e) => e.stopPropagation()}>
            {MORE.map(([k, icon, label, to]) => (
              <button key={k} type="button" role="menuitem" className={"phone-more-item" + (rail === k ? " on" : "")} onClick={() => (setOpen(false), go(to))}>
                <span className="phone-more-ic">
                  <Icon n={icon} />
                </span>
                {label}
              </button>
            ))}
            {appLinks().map((a) => (
              <a key={a.name} role="menuitem" className="phone-more-item" href={appHref(a.name)} target="_blank" rel="noopener" onClick={() => setOpen(false)}>
                <span className="phone-more-ic">
                  <Icon n="box" />
                </span>
                {a.label}
              </a>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

export function PhoneBack({ to }: { to: string }) {
  const { go } = useStore();
  return (
    <div className="phone-bar">
      <button type="button" className="btn ghost sm" onClick={() => go(to)}>
        <Icon n="left" />
        Back
      </button>
    </div>
  );
}
