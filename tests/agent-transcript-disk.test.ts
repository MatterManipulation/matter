import { appendFile, cp, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { conversationFiles, openJournal } from "../src/home/conversation-files.ts";
import {
  type Entry,
  readEntries,
  Transcript,
  type TranscriptFile,
  TranscriptFileFailure,
  transcriptFile,
} from "../src/home/transcript.ts";
import { tempFolder } from "./temp-folder.ts";

import { line, memoryFile, WRITE_FAILED } from "./transcript-file.ts";

test.each([12, undefined])(
  "a failed append (%s characters written) is cut back before the next record",
  async (length) => {
    const kept: Entry = { kind: "note", id: "n0", at: 1, text: "café 🌍", tone: "info" };
    // Opening compacts these, so the append's boundary is the rewritten file's.
    const { file, value } = memoryFile(line(kept) + line(kept));
    let cut = true;
    const failing: TranscriptFile = {
      ...value,
      append: Effect.fn(function* (more) {
        if (cut) {
          cut = false;
          yield* value.append(more.slice(0, length));
          return yield* new TranscriptFileFailure({
            cause: new Error("ENOSPC: no space left on device"),
          });
        }
        yield* value.append(more);
      }),
    };
    const transcript = await Effect.runPromise(Transcript.open(failing));
    await expect(
      Effect.runPromise(
        transcript.put({ kind: "note", id: "n1", at: 1, text: "lost", tone: "info" }),
      ),
    ).rejects.toMatchObject(WRITE_FAILED);
    expect(file.text).toBe(line(kept));
    await Effect.runPromise(
      transcript.put({ kind: "note", id: "n2", at: 1, text: "kept", tone: "info" }),
    );
    expect((await Effect.runPromise(Transcript.open(value))).list()).toEqual([
      kept,
      { kind: "note", id: "n2", at: 1, text: "kept", tone: "info" },
    ]);
  },
);

const saved: Entry = { kind: "note", id: "n0", at: 1, text: "café 🌍", tone: "info" };

test("a first append refused before creating the file can be retried", async () => {
  const path = join(await tempFolder("transcript"), "transcript.jsonl");
  const disk = transcriptFile(path);
  let refusing = true;
  const transcript = await Effect.runPromise(
    Transcript.open({
      ...disk,
      append: Effect.fn(function* (text) {
        if (refusing)
          return yield* new TranscriptFileFailure({
            cause: new Error("ENOSPC: no space left on device"),
          });
        yield* disk.append(text);
      }),
    }),
  );
  await expect(Effect.runPromise(transcript.put(saved))).rejects.toMatchObject(WRITE_FAILED);
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(Effect.runPromise(disk.truncate(1))).rejects.toMatchObject({
    cause: { code: "ENOENT" },
  });
  refusing = false;
  await Effect.runPromise(transcript.put(saved));
  expect(await readFile(path, "utf8")).toBe(line(saved));
});

test("the disk adapter cuts at UTF-8 byte boundaries after both a crash and a failed append", async () => {
  const path = join(await tempFolder("transcript"), "transcript.jsonl");
  await writeFile(path, `${line(saved)}{"kind":`);
  const disk = transcriptFile(path);
  const transcript = await Effect.runPromise(
    Transcript.open({
      ...disk,
      append: Effect.fn(function* (text) {
        yield* disk.append(text.slice(0, 12));
        return yield* new TranscriptFileFailure({
          cause: new Error("ENOSPC: no space left on device"),
        });
      }),
    }),
  );
  expect(await readFile(path, "utf8")).toBe(line(saved));
  await expect(Effect.runPromise(transcript.put({ ...saved, id: "next" }))).rejects.toMatchObject(
    WRITE_FAILED,
  );
  expect(await readFile(path, "utf8")).toBe(line(saved));
});

test.each(["", line(saved)])(
  "a crash's incomplete tail is cut off even on a full disk: %j",
  async (whole) => {
    const { file, value } = memoryFile(`${whole}{"kind":`);
    file.refusing = true;
    const transcript = await Effect.runPromise(Transcript.open(value));
    expect(file.text).toBe(whole);
    expect(transcript.list()).toEqual(whole ? [saved] : []);
  },
);

test("a whole last record without a newline is kept and delimited when rewriting is refused", async () => {
  const { file, value } = memoryFile(JSON.stringify(saved));
  file.refusingWhole = true;
  const transcript = await Effect.runPromise(Transcript.open(value));
  const next: Entry = { ...saved, id: "next" };
  await Effect.runPromise(transcript.put(next));
  expect(file.text).toBe(line(saved) + line(next));
  expect((await Effect.runPromise(Transcript.open(value))).list()).toEqual([saved, next]);
});

test("a cut refused at open stops before any rewrite or repairs", async () => {
  const text = `${line({
    kind: "user",
    id: "u1",
    at: 1,
    text: "go",
    delivery: { state: "sending", turn: "t1" },
  })}{"kind":`;
  const { file, value } = memoryFile(text);
  file.refusingCut = true;
  const refused = await Effect.runPromise(Effect.flip(Transcript.open(value)));
  expect(refused).toMatchObject({
    code: "TRANSCRIPT_TRUNCATE_FAILED",
    detail: { report: expect.stringContaining("EACCES") },
  });
  expect(
    `${(refused as Error).message} ${(refused as { guidance?: string }).guidance}`,
  ).not.toMatch(/EACCES|transcript\.jsonl/);
  expect(file.text).toBe(text);
  file.refusingCut = false;
  expect((await Effect.runPromise(Transcript.open(value))).get("u1")).toMatchObject({
    delivery: { state: "unknown" },
  });
});

test("a refused cut keeps later writes out until the file can be cut", async () => {
  const { file, value } = memoryFile(line(saved));
  const failing: TranscriptFile = {
    ...value,
    append: Effect.fn(function* (more) {
      yield* value.append(more.slice(0, 12));
      return yield* new TranscriptFileFailure({
        cause: new Error("ENOSPC: no space left on device"),
      });
    }),
  };
  const transcript = await Effect.runPromise(Transcript.open(failing));
  file.refusingCut = true;
  const next: Entry = { ...saved, id: "next" };
  await expect(Effect.runPromise(transcript.put(next))).rejects.toMatchObject({
    code: "TRANSCRIPT_TRUNCATE_FAILED",
  });
  const torn = file.text;
  await expect(Effect.runPromise(transcript.put({ ...next, id: "later" }))).rejects.toMatchObject({
    code: "TRANSCRIPT_TRUNCATE_FAILED",
  });
  expect(file.text).toBe(torn);
  expect(transcript.list()).toEqual([saved]);
  file.refusingCut = false;
  failing.append = value.append;
  await Effect.runPromise(transcript.put(next));
  expect(file.text).toBe(line(saved) + line(next));
});

test.each([false, true])(
  "a failed repair stops opening; its partial append is cut unless the cut fails (%s)",
  async (refusingCut) => {
    const original =
      line({
        kind: "user",
        id: "u1",
        at: 1,
        text: "go",
        delivery: { state: "sending", turn: "t1" },
      }) + line({ kind: "start", id: "s1", at: 1, turn: "t1", engine: "claude" });
    const { file, value } = memoryFile(`${original}{"kind":`);
    file.refusingWhole = true;
    const failing: TranscriptFile = {
      ...value,
      append: Effect.fn(function* (more) {
        if (JSON.parse(more).kind === "turn") {
          yield* value.append(more.slice(0, 12));
          file.refusingCut = refusingCut;
          return yield* new TranscriptFileFailure({
            cause: new Error("ENOSPC: no space left on device"),
          });
        }
        yield* value.append(more);
      }),
    };
    // What the disk said is for agents; the person reads that the conversation wasn't repaired.
    await expect(Effect.runPromise(Transcript.open(failing))).rejects.toMatchObject({
      code: "TRANSCRIPT_REPAIR_FAILED",
      message: expect.not.stringMatching(/ENOSPC|EACCES/),
      guidance: expect.any(String),
      detail: { report: expect.stringContaining(refusingCut ? "EACCES" : "ENOSPC") },
    });
    expect(file.text).toBe(
      original +
        line({
          kind: "user",
          id: "u1",
          at: 1,
          text: "go",
          delivery: { state: "unknown", turn: "t1" },
        }) +
        (refusingCut ? '{"kind":"tur' : ""),
    );
    file.refusingCut = false;
    const transcript = await Effect.runPromise(Transcript.open(value));
    expect(transcript.list()).toMatchObject([
      { id: "u1", delivery: { state: "unknown" } },
      { id: "s1", kind: "start" },
      { id: "t1", outcome: "interrupted" },
    ]);
  },
);

test("keeps which writer sent a message across reopening the journal", async () => {
  const folder = await tempFolder("agent-journal");
  const path = join(folder, "transcript.jsonl");
  const written = await Effect.runPromise(Transcript.open(transcriptFile(path)));
  await Effect.runPromise(
    written.put({
      kind: "matter",
      id: "m1",
      at: 1,
      text: "Try it",
      writer: { kind: "helper", description: "Reviewer" },
      delivery: { state: "accepted", turn: "t1" },
      engine: "claude",
    }),
  );
  const reopened = await Effect.runPromise(Transcript.open(transcriptFile(path)));
  expect(reopened.get("m1")).toMatchObject({
    kind: "matter",
    writer: { kind: "helper", description: "Reviewer" },
  });
});

test("what a rewrite left when its process died goes as the journal opens; this process's own stays", async () => {
  const folder = await tempFolder("journal-left");
  const path = join(folder, "journal.jsonl");
  await writeFile(path, "");
  const left = join(folder, ".journal.jsonl.99999999.left");
  const own = join(folder, `.journal.jsonl.${process.pid}.writing`);
  const another = join(folder, ".other.jsonl.99999999.left");
  for (const each of [left, own, another]) await writeFile(each, "a whole copy");
  await Effect.runPromise(Transcript.open(transcriptFile(path)));
  expect((await readdir(folder)).sort()).toEqual(
    [`.journal.jsonl.${process.pid}.writing`, ".other.jsonl.99999999.left", "journal.jsonl"].sort(),
  );
});

// Captured with the pre-migration writer: every entry kind and turn outcome,
// including bounded strings filled with characters beyond the BMP.
test("the captured journal reads and rewrites byte for byte", async () => {
  const fixture = resolve("tests/fixtures/agent-journal/transcript.jsonl");
  const path = join(await tempFolder("journal-format"), "transcript.jsonl");
  await cp(fixture, path);
  const original = await readFile(fixture, "utf8");
  const lines = original.trimEnd().split("\n");
  // A duplicate forces compaction; an untouched fixture would never run the writer.
  await appendFile(path, `${lines[0]}\n`);
  expect(await readFile(path, "utf8")).not.toBe(original);
  const journal = await Effect.runPromise(Transcript.open(transcriptFile(path)));
  expect(journal.list()).toHaveLength(lines.length);
  expect(journal.list().some((entry) => entry.id === "damaged-lines")).toBe(false);
  expect(await readFile(path, "utf8")).toBe(original);
});

test("a journal whose folder can't be made fails coded, naming the folder in its report", async () => {
  const home = await tempFolder("journal-folder");
  // A file where the conversation's folder should be.
  await writeFile(join(home, "agent"), "");
  await expect(
    Effect.runPromise(openJournal(conversationFiles(join(home, "agent", "side")))),
  ).rejects.toMatchObject({
    code: "HOME_FILE_WRITE_FAILED",
    detail: { report: expect.stringContaining(join(home, "agent", "side")) },
  });
});

test("read for a key, a journal whose words only quote it is passed over, and one with a record of it is read whole", async () => {
  const path = join(await tempFolder("journal-key"), "transcript.jsonl");
  const said: Entry = {
    kind: "note",
    id: "n1",
    at: 1,
    text: `A helper row is {"subagent":{"helper":"${"a".repeat(32)}"}}`,
    tone: "info",
  };
  const started: Entry = {
    kind: "tool",
    id: "t1",
    at: 2,
    turn: null,
    engine: "codex",
    title: "Tests",
    status: "completed",
    subagent: { helper: "a".repeat(32), description: "Tests", state: "done" },
  };
  await writeFile(path, line(said));
  expect(await Effect.runPromise(readEntries(path))).toEqual([said]);
  expect(await Effect.runPromise(readEntries(path, "helper"))).toEqual([]);
  await appendFile(path, line(started));
  expect(await Effect.runPromise(readEntries(path, "helper"))).toEqual([said, started]);
});
