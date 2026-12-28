// @vitest-environment jsdom

import { act } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  ATTACHMENT_MAX_BYTES,
  type Attachment,
  type AttachSource,
} from "../src/sdk/attachments.ts";
import { waitingBack } from "../src/ui/conversation/outbox.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import {
  memoryStagedStore,
  STAGED_MESSAGE_MAX_BYTES,
  type StagedAttachmentStore,
  setStagedAttachmentStore,
} from "../src/ui/conversation/staged-attachments.ts";
import {
  backAgain,
  drawStudio,
  goneAway,
  STUDIO,
  type Studio,
  settle,
  theStudio,
  withConversation,
} from "./away-studio.tsx";
import { messageBox, press, writeIn } from "./message-box-fixture.ts";
import { container, newRoot, root, rootPerTest } from "./page-root.ts";

/** Each conversation's waiting messages, as this device keeps them. */
const OUTBOX = "matter:ui:outbox:v1:";

function makeFile(name: string, bytes: Uint8Array, type = "application/octet-stream"): File {
  const copy = new Uint8Array(bytes);
  const file = new File([copy], name, { type });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => copy.buffer,
  });
  return file;
}

function makeSizedFile(name: string, size: number, allocate = false): File {
  const bytes = allocate ? new Uint8Array(size) : new Uint8Array(1);
  const file = new File([bytes], name);
  if (!allocate) Object.defineProperty(file, "size", { value: size });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  });
  return file;
}

/** The Studio, and what was attached there. */
function attachingStudio() {
  const attached: AttachSource[] = [];
  const studio = theStudio([], async (source) => {
    attached.push({ name: source.name, bytes: new Uint8Array(source.bytes) });
    return {
      ok: true,
      attachment: {
        id: `server-att-${attached.length}`,
        name: source.name,
        kind: "file",
        type: "application/octet-stream",
        size: source.bytes.byteLength,
      },
    };
  });
  return { ...studio, attached };
}

let stagedStore: ReturnType<typeof memoryStagedStore>;

const conversationWindow = () =>
  [...container.querySelectorAll<HTMLElement>('[role="dialog"]')].find((el) =>
    el.getAttribute("aria-label")?.includes("Matter"),
  );

const sends = (studio: Studio) =>
  studio.conversation.asked.filter((each) => each.op === "send") as {
    op: "send";
    id: string;
    text: string;
    attachments?: Attachment[];
  }[];

const draw = (studio: Studio) => drawStudio(studio, withConversation());

async function attachInComposer(file: File) {
  const input = conversationWindow()?.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).not.toBeNull();
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input?.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  localStorage.clear();
  stagedStore = memoryStagedStore();
  setStagedAttachmentStore(stagedStore);
  forgetConversations();
});

afterEach(() => {
  forgetConversations();
  setStagedAttachmentStore(undefined);
  localStorage.clear();
});
rootPerTest();

test("add file while away -> send -> come back: file uploads via attach route, message goes once, kept bytes deleted", async () => {
  const studio = attachingStudio();
  await draw(studio);
  await goneAway(studio);

  const bytes = new TextEncoder().encode("quarterly report contents");
  const file = makeFile("report.pdf", bytes, "application/pdf");
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Please review this");
  await attachInComposer(file);

  // Chip says Waiting in the composer; nothing tried to reach studio.
  const chip = conversationWindow()?.querySelector<HTMLElement>(
    '.conversation-attachment[data-state="staged"]',
  );
  expect(chip?.textContent).toContain("report.pdf");
  expect(chip?.textContent).toContain("Waiting");
  expect(studio.attached).toEqual([]);
  expect(stagedStore.records.size).toBe(1);

  // Send while away: message waits with its staged file chip.
  await press(box, "Enter");
  await settle();
  expect(box.value).toBe("");
  expect(sends(studio)).toEqual([]);
  const waitingRow = conversationWindow()?.querySelector<HTMLElement>(".conversation-waiting");
  const waitingBubble = waitingRow?.querySelector<HTMLElement>(".conversation-waiting-bubble");
  expect(waitingBubble?.textContent).toContain("report.pdf");
  expect(waitingBubble?.textContent).toContain("Please review this");
  // No redundant "Waiting" label on the file chip inside a waiting bubble: "Waits for studio" is below.
  expect(waitingBubble?.textContent).not.toContain("Waiting");
  expect(waitingRow?.textContent).toContain("Waits for studio");

  // Computer comes back: staged file uploads through existing attach route, then message goes once.
  await backAgain(studio);
  expect(studio.attached).toHaveLength(1);
  expect(studio.attached[0]?.name).toBe("report.pdf");
  expect(Array.from(studio.attached[0]?.bytes ?? [])).toEqual(Array.from(bytes));

  const sent = sends(studio);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.text).toBe("Please review this");
  expect(sent[0]?.attachments).toHaveLength(1);
  expect(sent[0]?.attachments?.[0]?.name).toBe("report.pdf");
  expect(stagedStore.records.size).toBe(0);

  // Once the journal holds the message, it leaves the outbox and never sends again.
  const sentId = sent[0]?.id ?? "";
  await act(async () => {
    studio.conversation.entries([
      {
        kind: "user",
        id: sentId,
        at: Date.now(),
        text: "Please review this",
        delivery: { state: "accepted", turn: "t2" },
      },
    ]);
  });
  await settle();
  expect(conversationWindow()?.querySelector(".conversation-waiting")).toBeNull();
  expect(sends(studio)).toHaveLength(1);
});

test("remove staged chip before sending deletes kept bytes and uploads nothing when back", async () => {
  const studio = attachingStudio();
  await draw(studio);
  await goneAway(studio);

  await attachInComposer(makeFile("draft.png", new Uint8Array([1, 2, 3, 4])));
  expect(stagedStore.records.size).toBe(1);

  const removeBtn = conversationWindow()?.querySelector<HTMLButtonElement>(
    'button[aria-label="Remove draft.png"]',
  );
  expect(removeBtn).not.toBeNull();
  await act(async () => removeBtn?.click());
  await settle();

  expect(stagedStore.records.size).toBe(0);
  expect(
    conversationWindow()?.querySelector('.conversation-attachment[data-state="staged"]'),
  ).toBeNull();

  await backAgain(studio);
  expect(studio.attached).toEqual([]);
  expect(sends(studio)).toEqual([]);
});

test("remove waiting message before computer is back deletes kept bytes and sends nothing", async () => {
  const studio = attachingStudio();
  await draw(studio);
  await goneAway(studio);

  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Cancel this");
  await attachInComposer(makeFile("notes.txt", new Uint8Array([9, 8, 7])));
  await press(box, "Enter");
  await settle();
  expect(stagedStore.records.size).toBe(1);

  const removeBtn = [
    ...(conversationWindow()?.querySelectorAll<HTMLButtonElement>(
      ".conversation-waiting-message button",
    ) ?? []),
  ].find((btn) => btn.textContent === "Remove");
  expect(removeBtn).toBeDefined();
  await act(async () => removeBtn?.click());
  await settle();

  expect(stagedStore.records.size).toBe(0);
  expect(conversationWindow()?.querySelector(".conversation-waiting")).toBeNull();
  expect(Object.keys(localStorage).filter((key) => key.startsWith(OUTBOX))).toEqual([]);

  await backAgain(studio);
  expect(studio.attached).toEqual([]);
  expect(sends(studio)).toEqual([]);
});

test("file over per-file limit or per-waiting-message limit is refused on chip while keeping draft words", async () => {
  const studio = attachingStudio();
  await draw(studio);
  await goneAway(studio);

  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Keep these words");

  // Single file over ATTACHMENT_MAX_BYTES (32 MB).
  await attachInComposer(makeSizedFile("huge.mov", ATTACHMENT_MAX_BYTES + 1));
  const problems = () =>
    [
      ...(conversationWindow()?.querySelectorAll<HTMLElement>(".conversation-attachment-problem") ??
        []),
    ].map((el) => el.textContent);
  expect(problems()).toEqual(["huge.mov is larger than 32 MB"]);
  expect(box.value).toBe("Keep these words");
  expect(stagedStore.records.size).toBe(0);

  // Two files that fit (32 MB - 1 KB each <= 64 MB), third (10 MB -> > 64 MB) refused.
  const partSize = Math.floor(STAGED_MESSAGE_MAX_BYTES / 2) - 1024;
  await attachInComposer(makeSizedFile("part1.bin", partSize, true));
  await attachInComposer(makeSizedFile("part2.bin", partSize, true));
  await attachInComposer(makeSizedFile("part3.bin", 10 * 1024 * 1024));
  expect(stagedStore.records.size).toBe(2);
  expect(problems()).toContain("Waiting files are limited to 64 MB per message");
  expect(box.value).toBe("Keep these words");
});

test("edit a waiting message brings its staged file back into the composer", async () => {
  const studio = attachingStudio();
  await draw(studio);
  await goneAway(studio);

  const bytes = new TextEncoder().encode("edit roundtrip");
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "First draft");
  await attachInComposer(makeFile("plan.txt", bytes, "text/plain"));
  await press(box, "Enter");
  await settle();
  expect(stagedStore.records.size).toBe(1);

  const editBtn = [
    ...(conversationWindow()?.querySelectorAll<HTMLButtonElement>(
      ".conversation-waiting-message button",
    ) ?? []),
  ].find((btn) => btn.textContent === "Edit");
  expect(editBtn).toBeDefined();
  await act(async () => editBtn?.click());
  await settle();

  expect(box.value).toBe("First draft");
  expect(
    conversationWindow()?.querySelector('.conversation-attachment[data-state="staged"]')
      ?.textContent,
  ).toContain("plan.txt");
  expect(stagedStore.records.size).toBe(1);

  // Send again and reconnect: uploads once and cleans kept bytes.
  await press(box, "Enter");
  await settle();
  await backAgain(studio);
  expect(studio.attached).toHaveLength(1);
  expect(Array.from(studio.attached[0]?.bytes ?? [])).toEqual(Array.from(bytes));
  expect(sends(studio)).toHaveLength(1);
  expect(stagedStore.records.size).toBe(0);
});

test("device storage refusal says so on chip and keeps the message's words sendable", async () => {
  const studio = attachingStudio();
  const refusingStore: StagedAttachmentStore = {
    put: () =>
      Promise.reject(Object.assign(new Error("Quota exceeded"), { name: "QuotaExceededError" })),
    get: async () => undefined,
    remove: async () => {},
    removeMany: async () => {},
    removeByComputer: async () => {},
    clear: async () => {},
  };
  setStagedAttachmentStore(refusingStore);

  await draw(studio);
  await goneAway(studio);

  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Still send my message");
  await attachInComposer(makeFile("photo.jpg", new Uint8Array([1, 2, 3])));

  const problem = conversationWindow()?.querySelector<HTMLElement>(
    ".conversation-attachment-problem",
  );
  expect(problem?.textContent).toBe("Not enough storage on this device.");
  expect(box.value).toBe("Still send my message");

  // The person can still queue their words without the refused file.
  await press(box, "Enter");
  await settle();
  expect(conversationWindow()?.querySelector(".conversation-waiting")?.textContent).toContain(
    "Still send my message",
  );
});

test("page reloaded while away keeps staged file and waiting message, then uploads and sends once on return", async () => {
  const studio = attachingStudio();
  await draw(studio);
  await goneAway(studio);

  const payload = new TextEncoder().encode("persisted across reload");
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Survives reload");
  await attachInComposer(makeFile("spec.md", payload, "text/markdown"));
  await press(box, "Enter");
  await settle();
  expect(stagedStore.records.size).toBe(1);

  // Snapshot localStorage + staged store (simulating browser persistence across page reload).
  const savedLocal = Array.from({ length: localStorage.length }, (_, i) => {
    const key = localStorage.key(i) ?? "";
    return [key, localStorage.getItem(key) ?? ""] as const;
  });
  const savedBlobs = new Map(stagedStore.records);
  const kept = JSON.parse(savedLocal.find(([key]) => key.startsWith(OUTBOX))?.[1] ?? "null");

  // Unmount and wipe all in-memory conversation state.
  await act(async () => root.unmount());
  forgetConversations();
  for (const [key, value] of savedLocal) localStorage.setItem(key, value);
  for (const [id, record] of savedBlobs) stagedStore.records.set(id, record);

  // Reopen page while studio is STILL live again (computer came back between close and reopen).
  await newRoot();
  await draw(studio);

  expect(studio.attached).toHaveLength(1);
  expect(studio.attached[0]?.name).toBe("spec.md");
  expect(Array.from(studio.attached[0]?.bytes ?? [])).toEqual(Array.from(payload));

  const sent = sends(studio);
  expect(sent).toHaveLength(1);
  // Under the ID it was kept with: the Studio may already hold a message of that ID.
  expect(sent[0]?.id).toBe(kept.outgoing[0].message.id);
  expect(sent[0]?.text).toBe("Survives reload");
  expect(sent[0]?.attachments).toHaveLength(1);
  expect(sent[0]?.attachments?.[0]?.name).toBe("spec.md");
  expect(stagedStore.records.size).toBe(0);
});

test("unsent staged file in draft survives page reload and uploads automatically when computer returns", async () => {
  const studio = attachingStudio();
  await draw(studio);
  await goneAway(studio);

  const payload = new TextEncoder().encode("draft file bytes");
  await attachInComposer(makeFile("diagram.svg", payload, "image/svg+xml"));
  expect(stagedStore.records.size).toBe(1);

  const savedLocal = Array.from({ length: localStorage.length }, (_, i) => {
    const key = localStorage.key(i) ?? "";
    return [key, localStorage.getItem(key) ?? ""] as const;
  });
  const savedBlobs = new Map(stagedStore.records);

  await act(async () => root.unmount());
  forgetConversations();
  for (const [key, value] of savedLocal) localStorage.setItem(key, value);
  for (const [id, record] of savedBlobs) stagedStore.records.set(id, record);

  // Reopen while studio is live: staged draft chip auto-promotes via attach route.
  await newRoot();
  await draw(studio);

  expect(studio.attached).toHaveLength(1);
  expect(studio.attached[0]?.name).toBe("diagram.svg");
  expect(Array.from(studio.attached[0]?.bytes ?? [])).toEqual(Array.from(payload));
  expect(stagedStore.records.size).toBe(0);
  // Not reported as lost after restart.
  expect(conversationWindow()?.textContent).not.toContain(
    "didn't come back after Matter restarted",
  );
  expect(
    conversationWindow()?.querySelector('.conversation-attachment[data-state="ready"]')
      ?.textContent,
  ).toContain("diagram.svg");
});

test("removing or unpairing a computer deletes its kept staged bytes", async () => {
  const studio = attachingStudio();
  await draw(studio);
  await goneAway(studio);

  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "For removed computer");
  await attachInComposer(makeFile("temp.bin", new Uint8Array([5, 6, 7])));
  await press(box, "Enter");
  await settle();
  expect(stagedStore.records.size).toBe(1);

  await act(async () => {
    waitingBack(STUDIO.id);
  });
  await settle();
  expect(stagedStore.records.size).toBe(0);
});
