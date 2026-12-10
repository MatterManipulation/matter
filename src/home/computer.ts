import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { promisify } from "node:util";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { Computer } from "../contract/computers.ts";
import { type Listeners, listeners } from "../listeners.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { type ComputerIcon, ComputerIconSchema, detectedIcon } from "../sdk/computer-icons.ts";
import { NAME_MAX } from "../sdk/naming.ts";
import { isOneLineName } from "../sdk/one-line-rule.ts";
import { text, type Unsaved } from "./file.ts";
import { HomeFiles } from "./home-files.ts";

const FILE = "computer.json";

/** The most a computer's name holds: as much as any name a person gives. */
export const COMPUTER_NAME_MAX = NAME_MAX;

/** This computer, as `computer.json` keeps it: a random ID, made once, which
 * every other computer knows it by, its name, and the icon the person picked
 * for it: none while it has the one its system gives it (`detectedIcon`). */
const computerSchema = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  name: text(COMPUTER_NAME_MAX),
  icon: Schema.optionalKey(ComputerIconSchema),
});

/** Strips control characters, trims, and caps at `COMPUTER_NAME_MAX` code
 * points without leaving trailing whitespace that pairing or schema refuses. */
const cleanName = (raw: string | undefined): string => {
  const oneLine = raw?.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim();
  if (!oneLine) return "";
  return [...oneLine].slice(0, COMPUTER_NAME_MAX).join("").trimEnd();
};

/** A host name's first label, or "Computer" for a host name with none:
 * the name of a computer whose system names it nothing else for people. */
export const startingName = (host: string): string => cleanName(host.split(".")[0]) || "Computer";

/** The pretty host name `/etc/machine-info` sets (`PRETTY_HOSTNAME=`, as
 * `hostnamectl --pretty` reads it), unquoted; none when it sets none. */
function prettyOf(machineInfo: string | undefined): string | undefined {
  for (const line of machineInfo?.split("\n") ?? []) {
    const value = /^\s*PRETTY_HOSTNAME=(.*)$/.exec(line)?.[1]?.trim();
    if (value === undefined) continue;
    const quoted = /^(["'])(.*)\1$/.exec(value);
    return (quoted ? (quoted[2] ?? "").replace(/\\(.)/g, "$1") : value) || undefined;
  }
  return undefined;
}

/** The name a computer starts with: the one its system shows people (a
 * Mac's Computer Name, Linux's pretty host name), else its host name's
 * first label; at most `COMPUTER_NAME_MAX` characters. */
export function nameFor(said: {
  readonly platform: NodeJS.Platform;
  readonly host: string;
  /** What `scutil --get ComputerName` printed, on a Mac. */
  readonly macName?: string | undefined;
  /** What `/etc/machine-info` holds, on Linux. */
  readonly machineInfo?: string | undefined;
}): string {
  const named =
    said.platform === "darwin"
      ? said.macName
      : said.platform === "linux"
        ? prettyOf(said.machineInfo)
        : undefined;
  return cleanName(named) || startingName(said.host);
}

/** How long reading the system's name may take before the host name is used. */
const NAME_READ_MS = 2_000;

/** This computer's name as its system shows it, read once as `computer.json`
 * is first written; any read that fails falls back to the host name. */
const systemName = Effect.gen(function* () {
  const { platform } = process;
  const macName =
    platform === "darwin"
      ? yield* Effect.tryPromise(() =>
          promisify(execFile)("scutil", ["--get", "ComputerName"], { timeout: NAME_READ_MS }),
        ).pipe(
          Effect.map(({ stdout }) => stdout),
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
  const machineInfo =
    platform === "linux"
      ? yield* Effect.tryPromise(() => readFile("/etc/machine-info", "utf8")).pipe(
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
  return nameFor({ platform, host: hostname(), macName, machineInfo });
});

/**
 * This computer: who it is to every other computer. Read from the home as
 * it opens; a home without one makes one, with a new ID and the name its
 * system shows people (`nameFor`); one that has a name keeps it. One that can't be read is replaced the same way, said in the log:
 * the computers that added this one then refuse it as another, and the
 * person adds it again. Nothing reads who a computer is from its address.
 */
/** A name given that is nothing once trimmed. */
class ComputerNameEmpty extends matterFailure<ComputerNameEmpty>()("COMPUTER_NAME_EMPTY", {
  message: "A computer needs a name.",
}) {}

/** A name given that breaks a line or holds a control character, which the
 * pairing this computer posts its name in refuses (`isName`, `src/door/pair-page.ts`). */
class ComputerNameNotOneLine extends matterFailure<ComputerNameNotOneLine>()(
  "COMPUTER_NAME_NOT_ONE_LINE",
  { message: "A computer's name is one line, with no control characters." },
) {}

/** The system this Matter runs on, as a computer says it. */
export const PLATFORM = `${process.platform}-${process.arch}`;

/** What a person changes of this computer at once: its name, its icon, or both. */
export interface ComputerChange {
  readonly name?: string;
  readonly icon?: ComputerIcon;
}

export class ThisComputer extends Context.Service<
  ThisComputer,
  {
    /** Who this computer is now: what every other computer and device is told. */
    readonly now: Effect.Effect<Computer>;
    /** Gives it the name a person chose, trimmed, and the icon they picked,
     * kept in `computer.json` (the icon its system gives it kept as none);
     * the computers and devices that reach it take them the next time they ask. */
    readonly change: (
      change: ComputerChange,
    ) => Effect.Effect<Computer, ComputerNameEmpty | ComputerNameNotOneLine | Unsaved>;
    /** Hears who it is after each change, once it is kept: every connection
     * is told, as it is told the other reads of its first frame. */
    readonly heard: Listeners<Computer>["heard"];
  }
>()("@matter/ThisComputer") {
  static readonly layer = Layer.effect(
    ThisComputer,
    Effect.gen(function* () {
      const files = yield* HomeFiles;
      const kept = yield* files
        .read(FILE, computerSchema)
        .pipe(
          Effect.catch((unreadable) =>
            Effect.as(
              Effect.logWarning(
                `${FILE} couldn't be read, so this computer takes a new ID and keeps it over it: ${unreadable.report}`,
              ),
              undefined,
            ),
          ),
        );
      const first =
        kept ??
        (yield* Effect.gen(function* () {
          const made: typeof computerSchema.Type = { id: randomUUID(), name: yield* systemName };
          yield* files.write(FILE, computerSchema, made);
          return made;
        }));
      const detected = detectedIcon(PLATFORM);
      const held = yield* Ref.make<Computer>({
        id: first.id,
        name: first.name,
        icon: first.icon ?? detected,
        platform: PLATFORM,
      });
      const changes = yield* Semaphore.make(1);
      const changed = listeners<Computer>();
      return {
        now: Ref.get(held),
        heard: changed.heard,
        change: ({ name, icon }: ComputerChange) =>
          changes.withPermit(
            Effect.gen(function* () {
              const was = yield* Ref.get(held);
              const trimmed =
                name === undefined
                  ? was.name
                  : // Cut at a space, it ends before it: pairing takes none at an end.
                    [...name.trim()].slice(0, COMPUTER_NAME_MAX).join("").trimEnd();
              if (!trimmed) return yield* new ComputerNameEmpty();
              if (name !== undefined && !isOneLineName(trimmed))
                return yield* new ComputerNameNotOneLine();
              const next = { ...was, name: trimmed, icon: icon ?? was.icon };
              yield* files.write(FILE, computerSchema, {
                id: next.id,
                name: next.name,
                // The system's own is kept as none, so a default follows what the system detects.
                ...(next.icon === detected ? {} : { icon: next.icon }),
              });
              yield* Ref.set(held, next);
              yield* changed.tell(next);
              return next;
            }),
          ),
      };
    }),
  );
}
