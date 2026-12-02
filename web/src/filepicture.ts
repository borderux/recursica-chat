// SPDX-License-Identifier: AGPL-3.0-only
// Which files show as a picture (ui/filepicture.tsx), and where the picture comes from. The server's
// image route (server/src/taskimages.ts) checks the bytes, whatever the name says.

/** A name the image route may show: .png or .jpg. Never .svg, .html or another type a browser runs. */
export const isPicture = (name: string): boolean => /\.(png|jpg)$/i.test(name);

/** The image route for a file: inline, a PNG or JPEG only. */
export const pictureSrc = (id: string): string => `/api/files/${encodeURIComponent(id)}/image`;
