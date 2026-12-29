/** Paths to files an answer names, which open in the person's own app for
 * them, or where the quark drawing the conversation says. */

/** A file an answer names, and the line and column it names in it, if any. */
export interface FilePlace {
  path: string;
  line?: number;
  column?: number;
}

/** A path's shape: a drive maybe, a folder before its name, and a name with an
 * extension that starts with a letter, then a line and column maybe, after
 * colons or as GitHub writes them (`#L42`, `#L42C7`, `#L42-L50`). */
const IN_CODE =
  /^((?:[A-Za-z]:)?[^\s:]*[\\/][^\s:\\/]*\.[A-Za-z][A-Za-z0-9]{0,9})(?::(\d+)(?::(\d+))?|#L(\d+)(?:C(\d+))?(?:-L\d+(?:C\d+)?)?)?$/;
/** The same in a link's address, which names one thing, spaces and all. */
const IN_LINK =
  /^((?:[A-Za-z]:)?[^:]*[\\/][^:\\/]*\.[A-Za-z][A-Za-z0-9]{0,9})(?::(\d+)(?::(\d+))?|#L(\d+)(?:C(\d+))?(?:-L\d+(?:C\d+)?)?)?$/;

function pathIn(text: string, shape: RegExp): FilePlace | undefined {
  const [, path, colonLine, colonColumn, hashLine, hashColumn] = shape.exec(text.trim()) ?? [];
  if (!path || /^[a-z][a-z0-9+.-]*:\/\//i.test(text) || path.startsWith("//")) return undefined;
  const line = colonLine ?? hashLine;
  const column = colonColumn ?? hashColumn;
  return {
    path,
    ...(line ? { line: Number(line) } : {}),
    ...(column ? { column: Number(column) } : {}),
  };
}

/**
 * The file `text` names, when it is a path to one as an answer writes it in
 * code: no spaces, not a web address, with a folder before it
 * (`src/config.ts`, `./notes.md`, `/Users/ada/a.txt`, `C:\work\a.txt`), and
 * ending in a name with an extension that starts with a letter, and the line
 * and column it names after it (`src/config.ts:42`, `:42:7`, `#L42`). A bare name (`config.ts`) reads too often as code (`process.env`) to
 * be taken for a file.
 */
export const filePathOf = (text: string) => pathIn(text, IN_CODE);

/** The file a link's address names: a path of that shape, spaces allowed, or
 * a `file:` address of one (`file:///C:/a.txt` names `C:/a.txt`). A web
 * address names none. */
export function linkedFile(href: string): FilePlace | undefined {
  const local = /^file:\/\//i.test(href)
    ? href.replace(/^file:\/\/(?:localhost)?/i, "").replace(/^\/(?=[A-Za-z]:[\\/])/, "")
    : href;
  try {
    return pathIn(decodeURI(local), IN_LINK);
  } catch {
    // Not an address of anything: its words stand.
    return undefined;
  }
}
