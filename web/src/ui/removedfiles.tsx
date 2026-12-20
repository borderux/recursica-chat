// SPDX-License-Identifier: AGPL-3.0-only
// The files a service removed from a person's message (server/src/serviceremovefile.ts): each shows
// "A file was removed" where it was, never its name (a name can hold a person's name), with the
// service's note, such as "This file was removed after 7 days."
export interface RemovedFileRef {
  id: string;
  note: string;
  at?: number;
}

export function RemovedFiles({ files }: { files?: RemovedFileRef[] }) {
  if (!Array.isArray(files) || !files.length) return null;
  return (
    <div className="file-chips removed-files">
      {files.map((f) => (
        <span key={f.id} className="file-chip-wrap" data-removed-file={f.id}>
          <span className="file-chip removed" title={f.note} style={{ textDecoration: "line-through", opacity: 0.7 }}>
            <span className="file-name">A file was removed</span>
          </span>
          <span className="small muted">{f.note}</span>
        </span>
      ))}
    </div>
  );
}
