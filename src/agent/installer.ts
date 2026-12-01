// An engine's own installer, which Matter runs for a person who hasn't the
// engine: the vendor's script from its fixed address, run unseen by bash, or by
// PowerShell on Windows.
import * as Effect from "effect/Effect";
import { commandToEnd, type EngineCommandLaunch } from "./engine-command.ts";
import { InstallFailed } from "./service-failures.ts";

/** curl's progress bar, as `curl -#` draws it on a pipe (OpenCode's
 * installer downloads with it): its marks, and its percent at the end once
 * it knows one ("############ 17.4%", "#=#=#", "##O=#  #"). */
const CURL_BAR = /^[#=O\-\s]+?(\d{1,3}(?:\.\d)?%)?$/;

/** An installer's line as the person reads it: curl's bar in words
 * ("Downloading 17.4%"), any other line as it printed it. A heuristic over
 * free-form output, kept to the one shape curl draws (`engine-installer.test.ts`). */
export function installerLine(line: string): string {
  const bar = CURL_BAR.exec(line);
  if (!bar || !line.includes("#")) return line;
  return bar[1] ? `Downloading ${bar[1]}` : "Downloading";
}

/** An installer script is a few kilobytes: more isn't one. */
const SCRIPT_BYTES = 1_000_000;

/** The script at `url`, over HTTPS, as its vendor serves it. */
const fetchScript = Effect.fn("Installer.fetch")(function* (
  title: string,
  url: string,
  fetcher: typeof fetch,
) {
  const host = new URL(url).host;
  const unreachable = (error: unknown) =>
    new InstallFailed({
      words: `Couldn't reach ${host}. Check your connection, then Try again.`,
      report: error instanceof Error ? error.message : "no answer",
      cause: error,
    });
  const response = yield* Effect.tryPromise({
    try: (signal) => fetcher(url, { signal }),
    catch: unreachable,
  });
  if (!response.ok)
    return yield* new InstallFailed({
      words: `${host} couldn't send ${title}'s installer (HTTP ${response.status}). Try again.`,
      cause: undefined,
    });
  const text = yield* Effect.tryPromise({ try: () => response.text(), catch: unreachable });
  if (text.length > SCRIPT_BYTES)
    return yield* new InstallFailed({
      words: `${title}'s installer was too large to read.`,
      cause: undefined,
    });
  return text;
});

/** The shell an installer's script runs in, read on its stdin: `bash`, or
 * on Windows `powershell.exe`. */
export interface InstallerShell {
  readonly binary: string;
  readonly args: readonly string[];
}

/** bash reads a script on its stdin as it is. */
export const bashShell = (binary: string): InstallerShell => ({ binary, args: [] });

/** PowerShell reads its stdin as one script block, so a vendor script's
 * `param()` block holds, as it does in `irm … | iex` (read line by line it
 * fails there), in UTF-8 both ways; a failure ends it with code 1 and its
 * message alone as the last line, not PowerShell's report quoting the whole
 * script. An `exit` in the script ends it with that code. */
export const powershellShell = (binary: string): InstallerShell => ({
  binary,
  args: [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    "$utf8 = [Text.UTF8Encoding]::new($false); [Console]::InputEncoding = $utf8; [Console]::OutputEncoding = $utf8; " +
      "try { & ([scriptblock]::Create([Console]::In.ReadToEnd())) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
  ],
});

/** Runs the installer at `url` to its end: fetched over HTTPS and read by
 * `shell` on its stdin, as the vendor's own command (`curl … | bash`,
 * `irm … | iex`) runs it, in a recorded group of its own whose end ends what
 * it started (`commandToEnd`). Each new last line is told; one that fails
 * fails with its last line. */
export const runInstaller = Effect.fn("Installer.run")(function* (options: {
  readonly title: string;
  readonly url: string;
  readonly fetch: typeof fetch;
  readonly shell: InstallerShell;
  readonly launch: Pick<EngineCommandLaunch, "env" | "owned" | "released">;
  readonly line: (text: string) => void;
}) {
  const script = yield* fetchScript(options.title, options.url, options.fetch);
  const { binary, args } = options.shell;
  const { code, last } = yield* Effect.scoped(
    commandToEnd({ ...options.launch, binary, args, input: script }, (line) =>
      Effect.sync(() => options.line(installerLine(line))),
    ),
  );
  if (code === 0) return;
  return yield* new InstallFailed({
    words: last ?? `${options.title}'s installer stopped`,
    report: `it ended with code ${code ?? "none"}`,
    cause: undefined,
  });
});
