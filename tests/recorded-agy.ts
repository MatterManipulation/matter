import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import { antigravityDriver } from "../src/agent/drivers/antigravity.ts";
import { EngineLauncher, type Launch, type SessionStart } from "../src/agent/drivers/engine.ts";
import { inJson, type Item as ReplayItem, recordingIn, replayed } from "./engine-replay.ts";

type Message = Record<string, unknown>;
/** One line of a recording (`tests/fixtures/antigravity/README.md`). */
export type Item = ReplayItem<Message>;

/** A recording's lines, for a test that changes one. */
export const recording = recordingIn<Message>("antigravity");

/** The recording's lines up to and including the first that `match` finds. */
export const through = (items: readonly Item[], match: (item: Item) => boolean): Item[] => {
  const at = items.findIndex(match);
  if (at < 0) throw new Error("The recording holds no such line");
  return items.slice(0, at + 1);
};
/** Matter's line sending `method`, or `agy`'s answering the request `id`. */
export const sends = (method: string) => (item: Item) => "in" in item && item.in.method === method;
export const answers = (id: number) => (item: Item) =>
  "out" in item && item.out.id === id && !("method" in item.out);

/** The temporary folder a launch was given. */
export const tempOf = (start: Launch): string => start.env.TMPDIR ?? start.env.TMP ?? "";

/** What a recording's placeholders stand for here; `<skills>` is `skills`, or
 * the skills folder in the launch's own temporary folder. */
export interface Places {
  readonly root: string;
  readonly skills?: string;
  readonly endpoint?: string;
  readonly token?: string;
}

/** `agy`, replayed (`replayed`): the driver makes the ID of each request it
 * writes, and its answer to a request of `agy`'s names `agy`'s own, compared
 * with it. */
export const recordedAgy = (names: readonly (string | Item[])[], places: Places) =>
  replayed<Message>(names, {
    name: "agy",
    recording,
    fill: (text, start) =>
      text
        .replaceAll("<root-url>", pathToFileURL(places.root).href)
        .replaceAll("<root>/", inJson(`${places.root}${sep}`))
        .replaceAll("<root>", inJson(places.root))
        .replaceAll("<skills>", inJson(places.skills ?? join(tempOf(start), "skills")))
        .replaceAll("<endpoint>", inJson(places.endpoint ?? "<no endpoint>"))
        .replaceAll("<token>", inJson(places.token ?? "<no token>")),
    ownsId: (line) => "method" in line,
  });

/** The driver over `agy`, with no limits: its launches make their folders in `temps`. */
export const driverOn = (
  agy: EngineLauncher["Service"],
  temps: string,
  brain = join(temps, "brain"),
) =>
  Effect.runSync(
    antigravityDriver({
      binary: "/agy",
      env: { PATH: "/bin", DISPLAY: ":1" },
      temps,
      brain,
      limits: () => Effect.succeed(undefined),
    }).pipe(Effect.provideService(EngineLauncher, agy)),
  );

/** The model every recording chose, Gemini 3.8 Flash, the cheapest then; the
 * cheapest now is Gemini 4 Hydrogen (`tests/fixtures/antigravity/README.md`). */
const CHEAP = { model: "gemini-3.8-flash", thought_level: "low" };
export const startIn = (root: string, more: Partial<SessionStart> = {}): SessionStart => ({
  folder: root,
  mode: "asks",
  choices: CHEAP,
  ...more,
});
