import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { loadSession, saveSession, validateSession } from "../src/home/agent-sessions.ts";
import { entrySchema } from "../src/home/transcript-schema.ts";
import { agentSnapshotSchema } from "../src/sdk/agent-entries.ts";
import { atHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const path = `/${"😀".repeat(32_766)}`;
const app = (session: string) => ({
  server: "charts",
  digest: "a".repeat(64),
  resource: "ui://charts/view",
  session,
});

test.each(["resume", "fork"] as const)(
  "the %s ledger keeps a whole session path through 32767 code points",
  (kind) => {
    const origin =
      kind === "resume" ? { kind, session: path } : { kind, session: path, at: "point" };
    const value = { origin, choices: {}, seen: null };
    expect(validateSession(value).origin).toEqual(origin);
    expect(() =>
      validateSession({
        ...value,
        origin: { ...origin, session: `${path}x` },
      }),
    ).toThrow();
  },
);

test.each([
  {
    name: "turn checkpoint",
    make: (session: string) => ({
      kind: "turn",
      id: "turn",
      at: 1,
      engine: "pi",
      outcome: "completed",
      checkpoint: { engine: "pi", session, at: "point" },
    }),
    read: Schema.decodeUnknownSync(entrySchema),
  },
  {
    name: "transcript MCP App",
    make: (session: string) => ({
      kind: "tool",
      id: "tool",
      at: 1,
      turn: "turn",
      title: "Chart",
      status: "completed",
      engine: "pi",
      app: app(session),
    }),
    read: Schema.decodeUnknownSync(entrySchema),
  },
  {
    name: "public journal MCP App",
    make: (session: string) => [
      {
        kind: "tool",
        id: "tool",
        at: 1,
        turn: "turn",
        title: "Chart",
        status: "completed",
        app: app(session),
      },
    ],
    read: Schema.decodeUnknownSync(agentSnapshotSchema.fields.entries),
  },
])("the $name keeps a whole session path through 32767 code points", ({ make, read }) => {
  const value = make(path);
  expect(read(value)).toEqual(value);
  expect(() => read(make(`${path}x`))).toThrow();
});

test("session files persist a tagged origin and refuse the legacy flat shape", async () => {
  const home = await tempFolder("session-origin");
  const resumePath = join(home, "session.claude.json");
  const forkPath = join(home, "session.codex.json");
  await Effect.runPromise(
    atHome(
      home,
      Effect.gen(function* () {
        yield* saveSession(resumePath, {
          origin: { kind: "resume", session: "s-1" },
          choices: { model: "standard" },
          seen: "entry-1",
        });
        yield* saveSession(forkPath, {
          origin: {
            kind: "fork",
            session: "s-2",
            at: "turn-2",
            ephemeral: true,
            compactFirst: true,
          },
          choices: {},
          seen: null,
        });
      }),
    ),
  );
  const rawResume = JSON.parse(await readFile(resumePath, "utf8"));
  expect(rawResume).toEqual({
    origin: { kind: "resume", session: "s-1" },
    choices: { model: "standard" },
    seen: "entry-1",
  });
  const rawFork = JSON.parse(await readFile(forkPath, "utf8"));
  expect(rawFork).toEqual({
    origin: { kind: "fork", session: "s-2", at: "turn-2", ephemeral: true, compactFirst: true },
    choices: {},
    seen: null,
  });

  // Legacy flat shapes are strictly refused.
  for (const legacy of [
    { sessionId: "s-1", choices: {}, seen: null },
    { choices: {}, fork: { session: "s-2", at: "turn-2" }, compactFirst: true },
    { choices: {} },
  ]) {
    const file = join(home, "legacy.json");
    await writeFile(file, JSON.stringify(legacy));
    const failure = await Effect.runPromise(atHome(home, Effect.flip(loadSession(file))));
    expect(failure.code).toBe("HOME_FILE_UNREADABLE");
  }
});
