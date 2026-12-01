import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { ENGINES } from "../src/agent/engines.ts";
import { forkPrefix, lastCheckpoint, makeFork } from "../src/agent/forks.ts";
import { loadSession, saveSession } from "../src/home/agent-sessions.ts";
import { conversationFiles, loadEngine, openJournal } from "../src/home/conversation-files.ts";
import { toolImagePath } from "../src/home/tool-images.ts";
import type { Entry } from "../src/home/transcript.ts";
import { runtime } from "./engine-runtime.ts";
import { atHome, inHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const checkpoint = {
  engine: "codex" as const,
  session: "thread-1",
  at: "codex-turn-1",
  context: 12_000,
};
const image = { id: "a".repeat(64), type: "image/png" as const };
const entries: Entry[] = [
  {
    kind: "user",
    id: "m1",
    at: 1,
    text: "Draw the plan",
    delivery: { state: "accepted", turn: "t1" },
  },
  { kind: "start", id: "s1", at: 2, turn: "t1", engine: "claude" },
  {
    kind: "tool",
    id: "c1",
    at: 3,
    turn: "t1",
    title: "Render",
    status: "completed",
    engine: "codex",
    images: [image],
  },
  // Waiting for a turn of its own, given back, refused: none reached a turn.
  {
    kind: "user",
    id: "m-waiting",
    at: 4,
    text: "And then?",
    delivery: { state: "queued", position: [9] },
  },
  { kind: "user", id: "m-back", at: 4, text: "Never mind", delivery: { state: "returning" } },
  { kind: "agent", id: "a1", at: 5, turn: "t1", text: "Here it is.", engine: "codex" },
  { kind: "turn", id: "t1", at: 6, engine: "codex", outcome: "completed", checkpoint },
  {
    kind: "user",
    id: "m2",
    at: 7,
    text: "Now ship it",
    delivery: { state: "accepted", turn: "t2" },
  },
  { kind: "start", id: "s2", at: 8, turn: "t2", engine: "codex" },
  { kind: "turn", id: "t2", at: 9, engine: "codex", outcome: "cancelled" },
];

test("a fork takes the journal up to its turn's end, nothing that never reached a turn, and only where the engine can cut", () => {
  const { prefix, checkpoint: at } = forkPrefix(entries, "t1");
  expect(prefix.map(({ id }) => id)).toEqual(["m1", "s1", "c1", "a1", "t1"]);
  expect(at).toEqual(checkpoint);
  // A turn that didn't finish, or names no checkpoint, is no place to cut.
  expect(() => forkPrefix(entries, "t2")).toThrow(
    expect.objectContaining({ code: "FORK_UNAVAILABLE" }),
  );
  expect(() =>
    forkPrefix([{ kind: "turn", id: "t9", at: 1, engine: "codex", outcome: "completed" }], "t9"),
  ).toThrow(expect.objectContaining({ code: "FORK_UNAVAILABLE" }));
  expect(lastCheckpoint(entries)).toBe("t1");
  expect(lastCheckpoint(entries.slice(0, 3))).toBeUndefined();
});

test("a fork keeps where a wait took a subagent's end, as the row it reads as, and no other carried message", () => {
  const helperRow: Entry = {
    kind: "tool",
    id: "c-sub",
    at: 3,
    turn: "t1",
    title: "Survey",
    status: "completed",
    engine: "codex",
    subagent: {
      description: "Survey",
      state: "done",
      helper: "h".repeat(32),
      call: "c-sub",
    },
  } as Entry;
  const waited: Entry = {
    kind: "matter",
    id: `helper:${"h".repeat(32)}:x1`,
    at: 4,
    text: 'Codex subagent "Survey" answered',
    data: "It ran in mode default:\n\nAll green.",
    report: "c-sub",
    ended: { state: "done", line: "All green." },
    delivery: { state: "carried" },
  };
  const carriedOther: Entry = {
    kind: "matter",
    id: "carried-plain",
    at: 4,
    text: "A message a wait answered",
    delivery: { state: "carried" },
  };
  const { prefix } = forkPrefix(
    [
      ...entries.slice(0, 3),
      helperRow,
      waited,
      carriedOther,
      ...entries.filter((entry) => entry.id === "a1" || entry.id === "t1"),
    ],
    "t1",
  );
  expect(prefix.map(({ id }) => id)).toEqual(["m1", "s1", "c1", "c-sub", waited.id, "a1", "t1"]);
  expect(prefix.find((entry) => entry.id === waited.id)).toEqual(waited);
  // Its subagent's row keeps no way to the parent's helper.
  const row = prefix.find((entry) => entry.id === "c-sub");
  expect(row?.kind === "tool" && row.subagent?.helper).toBeUndefined();
});

test("a fork's files: where it came from at its top, the parent's records and pictures, and a session that forks the engine's at the checkpoint as it opens", async () => {
  const home = await tempFolder("fork");
  const parent = conversationFiles(join(home, "parent"));
  await mkdir(join(parent.folder, "images"), { recursive: true });
  await writeFile(toolImagePath(parent.folder, image), "png");
  await inHome(
    home,
    saveSession(parent.session("codex"), {
      origin: { kind: "resume", session: "thread-1" },
      seen: "t2",
      choices: { model: "gpt-6.1-sol" },
      mode: "agent-full-access",
      told: "b".repeat(64),
    }),
  );
  const parentJournal = await Effect.runPromise(openJournal(parent));
  for (const entry of entries) await Effect.runPromise(parentJournal.put(entry));

  const read = {
    conversation: { kind: "matter" as const },
    title: "Matter",
    files: parent,
    entries,
  };
  const branch = conversationFiles(join(home, "branch"));
  await runtime.runPromise(
    atHome(home, makeFork({ parent: read, turn: "t1", child: branch, summary: true })),
  );
  const forked = (await Effect.runPromise(openJournal(branch))).list();
  expect(forked[0]).toMatchObject({
    kind: "fork",
    from: { conversation: { kind: "matter" }, turn: "t1", title: "Matter" },
    summary: true,
  });
  expect(forked.slice(1).map(({ id }) => id)).toEqual(["m1", "s1", "c1", "a1", "t1"]);
  expect(await readFile(toolImagePath(branch.folder, image), "utf8")).toBe("png");
  expect(await inHome(home, loadEngine(branch))).toBe("codex");
  expect(await inHome(home, loadSession(branch.session("codex")))).toEqual({
    choices: { model: "gpt-6.1-sol" },
    mode: "agent-full-access",
    seen: "t1",
    told: "b".repeat(64),
    // A summary first: it compacts before it takes any message.
    origin: { kind: "fork", session: "thread-1", at: "codex-turn-1", compactFirst: true },
  });
  // The parent is only read.
  expect(await inHome(home, loadSession(parent.session("codex")))).toMatchObject({
    origin: { kind: "resume", session: "thread-1" },
  });

  // A side question's is in its engine's read-only mode, kept by its session alone.
  const side = conversationFiles(join(home, "side"));
  await runtime.runPromise(
    atHome(home, makeFork({ parent: read, turn: "t1", child: side, readOnly: true })),
  );
  expect(await inHome(home, loadSession(side.session("codex")))).toMatchObject({
    mode: ENGINES.codex.readOnlyMode,
    origin: { kind: "fork", session: "thread-1", at: "codex-turn-1", ephemeral: true },
  });
});

test("a fork goes without a picture its parent lost, and fails, coded, when one that is there can't be copied", async () => {
  const home = await tempFolder("fork-pictures");
  const parent = conversationFiles(join(home, "parent"));
  await mkdir(parent.folder, { recursive: true });
  await inHome(
    home,
    saveSession(parent.session("codex"), {
      origin: { kind: "resume", session: "thread-1" },
      seen: "t2",
      choices: {},
    }),
  );
  const read = {
    conversation: { kind: "matter" as const },
    title: "Matter",
    files: parent,
    entries,
  };

  // No picture in the parent's folder: the fork's record names one it doesn't have either.
  const lost = conversationFiles(join(home, "lost"));
  await runtime.runPromise(atHome(home, makeFork({ parent: read, turn: "t1", child: lost })));
  expect((await Effect.runPromise(openJournal(lost))).list().map(({ id }) => id)).toContain("c1");
  await expect(readFile(toolImagePath(lost.folder, image))).rejects.toMatchObject({
    code: "ENOENT",
  });

  // Something where the picture should be that doesn't read as a file.
  await mkdir(toolImagePath(parent.folder, image), { recursive: true });
  const unread = conversationFiles(join(home, "unread"));
  await expect(
    runtime.runPromise(atHome(home, makeFork({ parent: read, turn: "t1", child: unread }))),
  ).rejects.toMatchObject({ code: "HOME_FILE_UNREADABLE" });
});
