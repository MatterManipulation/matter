const onWindows = (path: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
const absolute = (path: string, windows: boolean) =>
  windows ? onWindows(path) : path.startsWith("/");

/** Lexical file identity, with roots retained and no walk above an absolute
 * root. A relative path keeps leading .. until a folder can resolve it. */
function parts(path: string, windows: boolean): string[] {
  const rooted = absolute(path, windows);
  const root = rooted && windows ? (/^[a-z]:/i.test(path) ? 1 : 2) : 0;
  const found: string[] = [];
  for (const part of path.split(windows ? /[\\/]/ : /\//)) {
    if (part === "..") {
      if (found.length > root && found.at(-1) !== "..") found.pop();
      else if (!rooted) found.push(part);
    } else if (part && part !== ".") found.push(part);
  }
  return found;
}

const identity = (path: string) => {
  const windows = onWindows(path);
  const key = `${windows ? "windows" : "posix"}:${absolute(path, windows) ? "/" : ""}${parts(path, windows).join("/")}`;
  return windows ? key.toLowerCase() : key;
};

/** Count and name the same targets: each path resolved against the
 * conversation's folder, then one entry per file. Without a folder a
 * relative spelling is never joined to an absolute one: an approval may
 * name a file twice, never fewer files than it covers. */
export function fileTargets(paths: readonly string[], folder: string | undefined): string[] {
  const found = new Map<string, string>();
  for (const path of paths.map((each) => targetPath(each, folder).full)) {
    const key = identity(path);
    if (!found.has(key)) found.set(key, path);
  }
  return [...found.values()];
}

/** The path remains exact in Details; its short form is relative only when
 * its normalized components put it inside the conversation's folder. */
export function targetPath(
  path: string,
  folder: string | undefined,
): { full: string; short: string } {
  if (!folder) return { full: path, short: path };
  const windows = onWindows(folder);
  const slash = windows && folder.includes("\\") ? "\\" : "/";
  const drive = windows ? /^[a-z]:/i.exec(folder)?.[0] : undefined;
  const rooted = windows && /^[\\/]/.test(path) && !onWindows(path);
  const root = drive ?? `${slash}${slash}${parts(folder, true).slice(0, 2).join(slash)}`;
  const relativeDrive = windows ? /^[a-z]:/i.exec(path)?.[0] : undefined;
  const relative =
    relativeDrive && relativeDrive.toLowerCase() === drive?.toLowerCase() ? path.slice(2) : path;
  const full =
    absolute(path, windows) || (relativeDrive && relative === path)
      ? path
      : rooted
        ? `${root}${slash}${path.replace(/^[\\/]+/, "")}`
        : `${folder.replace(/[\\/]+$/, "")}${slash}${relative}`;
  const base = parts(folder, windows);
  const target = parts(full, windows);
  const equal = (a: string, b: string | undefined) =>
    windows ? a.toLowerCase() === b?.toLowerCase() : a === b;
  const inside = target.length > base.length && base.every((part, at) => equal(part, target[at]));
  return { full, short: inside ? target.slice(base.length).join(slash) : full };
}
