import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { beforeEach, expect, test } from "vitest";
import {
  attachmentBlocks,
  MissingAttachment,
  UnreadableAttachment,
} from "../src/agent/attachment-blocks.ts";
import { windowAgentRequestSchema } from "../src/agent/protocol.ts";
import { ATTACHMENT_MAX_BYTES, type Attachment } from "../src/sdk/attachments.ts";
import { attachmentsOn } from "./attachments-on.ts";
import { tempFolder } from "./temp-folder.ts";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PDF = new TextEncoder().encode("%PDF-1.7 a report");

let home: string;
beforeEach(async () => {
  home = await tempFolder("attachments");
});
const kept = (attachment: Attachment) =>
  join(home, "agent", "attachments", attachment.id, attachment.name);

test("an image is one by its bytes, whatever its name; anything else is a file of its name's type", async () => {
  const store = attachmentsOn(home);
  const shot = await store.attach("screen.dat", PNG);
  const report = await store.attach("Q3 report.pdf", PDF);
  expect(shot).toMatchObject({
    ok: true,
    attachment: { name: "screen.dat", kind: "image", type: "image/png", size: PNG.byteLength },
  });
  expect(report).toMatchObject({
    ok: true,
    attachment: { name: "Q3 report.pdf", kind: "file", type: "application/pdf" },
  });
});

test("a name is made one safe file name, keeping its extension", async () => {
  const store = attachmentsOn(home);
  const name = async (raw: string) => {
    const result = await store.attach(raw, PDF);
    return result.ok ? result.attachment.name : result.message;
  };
  expect(await name("../../etc/passwd")).toBe("passwd");
  expect(await name(".env")).toBe("env");
  expect(await name("a\u0000b\nc.txt")).toBe("abc.txt");
  expect(await name(`${"x".repeat(200)}.pdf`)).toBe(`${"x".repeat(116)}.pdf`);
  expect(await name("...")).toBe("attachment");
  // Plain to type: macOS's narrow space before "AM" becomes a space, and
  // invisible characters go.
  expect(await name("Screenshot 2026-10-06 at 11.29.19\u202fAM.png")).toBe(
    "Screenshot 2026-10-06 at 11.29.19 AM.png",
  );
  expect(await name("re\u200bport\u202e.pdf")).toBe("report.pdf");
});

test("a file over 32 MB is refused, named, and nothing is kept", async () => {
  const store = attachmentsOn(home);
  const result = await store.attach("huge.bin", new Uint8Array(ATTACHMENT_MAX_BYTES + 1));
  // It says the limit.
  expect(result).toEqual({
    ok: false,
    name: "huge.bin",
    message: expect.stringContaining("32 MB"),
  });
  expect(existsSync(join(home, "agent", "attachments", "pending"))).toBe(false);
});

test("sending keeps the copies; a record this store didn't make, or one changed, refuses the message before anything moves", async () => {
  const store = attachmentsOn(home);
  const one = await store.attach("one.pdf", PDF);
  const two = await store.attach("two.png", PNG);
  if (!one.ok || !two.ok) throw new Error("not attached");
  // Its one address finds the copy where it is: waiting for its message here.
  expect(await store.copy(two.attachment.id, "two.png")).toBe(
    join(home, "agent", "attachments", "pending", two.attachment.id, "two.png"),
  );
  await expect(store.commit([one.attachment, { ...two.attachment, size: 1 }])).rejects.toThrow();
  await expect(
    store.commit([{ ...one.attachment, id: "7c6b1d1e-0000-4000-8000-000000000000" }]),
  ).rejects.toThrow();
  expect(existsSync(kept(one.attachment))).toBe(false);
  await store.commit([one.attachment, two.attachment]);
  expect(await readFile(kept(two.attachment))).toEqual(Buffer.from(PNG));
  // Sent, it finds the kept copy, as it does after Matter starts again.
  expect(await store.copy(one.attachment.id, "one.pdf")).toBe(kept(one.attachment));
  expect(await attachmentsOn(home).copy(one.attachment.id, "one.pdf")).toBe(kept(one.attachment));
  // Sent again unchanged (a message that didn't go, sent again), it stays kept;
  // changed, it is refused.
  await store.commit([one.attachment]);
  expect(await readFile(kept(one.attachment))).toEqual(Buffer.from(PDF));
  await expect(store.commit([{ ...one.attachment, size: 2 }])).rejects.toThrow();
  // Only a copy's own ID and name find it.
  expect(await store.copy(one.attachment.id, "../one.pdf")).toBeUndefined();
  expect(await store.copy("not-an-id", "one.pdf")).toBeUndefined();
  expect(await store.copy("7c6b1d1e-0000-4000-8000-000000000000", "one.pdf")).toBeUndefined();
});

test("one attachment named twice refuses the message, and two sends at once keep it once", async () => {
  const store = attachmentsOn(home);
  const one = await store.attach("one.pdf", PDF);
  if (!one.ok) throw new Error("not attached");
  await expect(store.commit([one.attachment, one.attachment])).rejects.toThrow();
  expect(existsSync(kept(one.attachment))).toBe(false);
  await Promise.all([store.commit([one.attachment]), store.commit([one.attachment])]);
  expect(await readFile(kept(one.attachment))).toEqual(Buffer.from(PDF));
});

test("what was attached and never sent goes when Matter starts; what was sent stays", async () => {
  const store = attachmentsOn(home);
  const sent = await store.attach("sent.pdf", PDF);
  const unsent = await store.attach("unsent.pdf", PDF);
  if (!sent.ok || !unsent.ok) throw new Error("not attached");
  await store.commit([sent.attachment]);
  await attachmentsOn(home).started();
  expect(existsSync(join(home, "agent", "attachments", "pending"))).toBe(false);
  expect(existsSync(kept(sent.attachment))).toBe(true);
});

test("a copy kept before Matter started again still goes with a message, exactly as made; one not kept, or changed, doesn't", async () => {
  const before = attachmentsOn(home);
  const image = await before.attach("sketch.png", PNG);
  const unsent = await before.attach("draft.pdf", PDF);
  if (!image.ok || !unsent.ok) throw new Error("not attached");
  await before.commit([image.attachment]);
  // Matter starts again: this run made none of them.
  const after = attachmentsOn(home);
  await after.commit([image.attachment]);
  expect(await readFile(kept(image.attachment))).toEqual(Buffer.from(PNG));
  // A record whose copy is gone is no copy at all.
  await rm(kept(image.attachment));
  await expect(attachmentsOn(home).commit([image.attachment])).rejects.toMatchObject({
    code: "ATTACHMENT_NOT_FOUND",
  });
  for (const record of [
    unsent.attachment,
    { ...image.attachment, size: image.attachment.size + 1 },
    { ...image.attachment, kind: "file" as const, type: "application/pdf" },
    {
      ...image.attachment,
      window: { id: "quark:board", title: "Not it", quark: "board", view: "main" },
    },
  ])
    await expect(attachmentsOn(home).commit([record])).rejects.toMatchObject({
      code: "ATTACHMENT_NOT_FOUND",
    });
});

test("the engine gets each copy as a link, an image also inline when it takes images, a window also named", async () => {
  const folder = join(home, "agent", "attachments");
  const image: Attachment = {
    id: "7c6b1d1e-0000-4000-8000-000000000001",
    name: "shot.png",
    kind: "image",
    type: "image/png",
    size: PNG.byteLength,
  };
  const window: Attachment = {
    ...image,
    id: "7c6b1d1e-0000-4000-8000-000000000002",
    name: "Board.png",
    window: {
      id: "quark:board",
      title: "Board",
      quark: "board",
      view: "reports",
      params: { app: "a1" },
    },
  };
  const file: Attachment = {
    id: "7c6b1d1e-0000-4000-8000-000000000003",
    name: "Q3 report.pdf",
    kind: "file",
    type: "application/pdf",
    size: 9,
  };
  for (const each of [image, window, file]) {
    await mkdir(join(folder, each.id), { recursive: true });
    await writeFile(join(folder, each.id, each.name), each.kind === "image" ? PNG : PDF);
  }
  const engine = (images: boolean, files = false) => ({
    images,
    files,
    folder,
    read: (path: string) =>
      Effect.tryPromise({
        try: () => readFile(path),
        catch: (error) => new UnreadableAttachment({ report: String(error) }),
      }),
    present: (path: string) => Effect.sync(() => existsSync(path)),
  });
  const kinds = (parts: { kind: string }[]) => parts.map((part) => part.kind);
  const taking = await Effect.runPromise(attachmentBlocks([image, window, file], engine(true)));
  expect(kinds(taking)).toEqual(["image", "text", "text", "image", "text", "text"]);
  expect(taking[0]).toEqual({
    kind: "image",
    mimeType: "image/png",
    data: Buffer.from(PNG).toString("base64"),
  });
  // Each copy as its path, exactly as the agent's tools take it: no URL encoding.
  const path = (attachment: Attachment) => join(folder, attachment.id, attachment.name);
  expect(taking[1]).toEqual({ kind: "text", text: expect.stringContaining(path(image)) });
  expect(taking[5]).toEqual({ kind: "text", text: expect.stringContaining(path(file)) });
  // The window by its title, its quark, its view and its params.
  const named = taking[2]?.kind === "text" ? taking[2].text : "";
  for (const fact of ["Board", "board", "reports", '{"app":"a1"}']) expect(named).toContain(fact);
  // An engine that takes no images, or an image too large, gets the path alone.
  expect(kinds(await Effect.runPromise(attachmentBlocks([image], engine(false))))).toEqual([
    "text",
  ]);
  expect(
    kinds(
      await Effect.runPromise(
        attachmentBlocks([{ ...image, size: 6 * 1024 * 1024 }], engine(true)),
      ),
    ),
  ).toEqual(["text"]);
  // A copy gone missing fails, naming it.
  await rm(join(folder, file.id), { recursive: true });
  await expect(Effect.runPromise(attachmentBlocks([file], engine(true)))).rejects.toBeInstanceOf(
    MissingAttachment,
  );
});

test("an engine that takes files gets a text file's text, while the message has room", async () => {
  const folder = await tempFolder("attached-text");
  const attached = async (name: string, bytes: Uint8Array | string): Promise<Attachment> => {
    const id = randomUUID();
    await mkdir(join(folder, id));
    await writeFile(join(folder, id, name), bytes);
    const size = Buffer.byteLength(bytes);
    return { id, name, kind: "file", type: "application/octet-stream", size };
  };
  const read: string[] = [];
  const held = async (files: boolean, ...attachments: Attachment[]) =>
    (
      await Effect.runPromise(
        attachmentBlocks(attachments, {
          images: true,
          files,
          folder,
          read: (path) =>
            Effect.suspend(() => {
              read.push(path);
              return Effect.promise(() => readFile(path));
            }),
          present: (path) => Effect.sync(() => existsSync(path)),
        }),
      )
    ).map((part) => {
      // Its path goes as words either way.
      expect(part.kind === "text" && part.text).toContain("Attached file: ");
      return part.kind === "text" ? part.holds?.text : undefined;
    });
  const notes = await attached("notes.txt", "The word is snörvelt.\n");
  const pdf = await attached("a.pdf", new Uint8Array([0x25, 0x50, 0xff, 0xfe]));
  const nul = await attached("b.bin", "a\0b");
  const half = await attached("half.log", "x".repeat(40 * 1024));
  const over = await attached("over.log", "x".repeat(65 * 1024));
  // What isn't text, by its bytes and never its name, goes as its path alone.
  expect(await held(true, notes, pdf, nul)).toEqual([
    "The word is snörvelt.\n",
    undefined,
    undefined,
  ]);
  // Past the 64 KB cap goes as its path alone; two 40 KB files exceed it, and a small one after still fits.
  expect(await held(true, over)).toEqual([undefined]);
  expect((await held(true, half, half, notes)).map((text) => text?.length)).toEqual([
    half.size,
    undefined,
    22,
  ]);
  read.length = 0;
  expect(await held(false, notes)).toEqual([undefined]);
  expect(read).toEqual([]);
});

test("a message has words, attachments or both, and at most 50 attachments", () => {
  const one: Attachment = {
    id: "7c6b1d1e-0000-4000-8000-000000000004",
    name: "a.pdf",
    kind: "file",
    type: "application/pdf",
    size: 1,
  };
  const send = (message: object) =>
    Schema.is(windowAgentRequestSchema)({ op: "send", id: "m1", ...message });
  expect(send({ text: "", attachments: [one] })).toBe(true);
  expect(send({ text: "look", attachments: [one] })).toBe(true);
  expect(send({ text: "  " })).toBe(false);
  expect(send({ text: "", attachments: [] })).toBe(false);
  expect(send({ text: "", attachments: Array.from({ length: 50 }, () => one) })).toBe(true);
  expect(send({ text: "", attachments: Array.from({ length: 51 }, () => one) })).toBe(false);
  // A name that leaves its folder isn't a record main could have made.
  expect(send({ text: "", attachments: [{ ...one, name: "../a.pdf" }] })).toBe(false);
});
