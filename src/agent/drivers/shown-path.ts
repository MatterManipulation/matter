import { isAbsolute, relative, sep } from "node:path";

/** A path as the person reads it: inside the folder, relative to it. */
export function shownPath(path: string, folder: string): string {
  if (!isAbsolute(path)) return path;
  const inside = relative(folder, path);
  return inside && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)
    ? inside
    : path;
}
