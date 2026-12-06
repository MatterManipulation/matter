// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { MATTER_TOOL_TITLES, MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { askedAtOf } from "../src/ui/conversation/requests.ts";
import {
  type ConversationActivity,
  ConversationTranscript,
} from "../src/ui/conversation/Transcript.tsx";
import { AskedNow } from "../src/ui/conversation/transcript-context.tsx";
import type { ConversationRequest } from "../src/ui/conversation/types.ts";
import { conversationHost } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete (window as { matchMedia?: unknown }).matchMedia;
  vi.useRealTimers();
});

const ignore = () => {};
const claude = { id: "claude", name: "Claude" };
const working: ConversationActivity = { agent: claude, turn: "t", waiting: false };
/** Matter's page, which knows the Tasks quark's tool by the name Matter serves it under. */
const host: ConversationHost = conversationHost({
  quarks: {
    icon: () => undefined,
    senderIcon: () => undefined,
    tool: (name) =>
      name === "matter_tasks_add"
        ? { title: "Add a task", quark: "Tasks", icon: undefined }
        : undefined,
  },
});

const asked: AgentEntry = {
  kind: "message",
  id: "m",
  at: 1,
  from: { kind: "person" },
  text: "Tidy my notes",
  delivery: { state: "accepted", turn: "t" },
};
const call = (
  id: string,
  title: string,
  status: Extract<AgentEntry, { kind: "tool" }>["status"],
  more: Partial<Extract<AgentEntry, { kind: "tool" }>> = {},
): AgentEntry => ({ kind: "tool", id, at: 2, turn: "t", title, status, agent: claude, ...more });
const thought = (id: string): AgentEntry => ({
  kind: "thought",
  id,
  at: 2,
  turn: "t",
  text: "Next, the notes",
  agent: claude,
});

async function show(
  entries: AgentEntry[],
  active?: ConversationActivity,
  page: ConversationHost = host,
  requests: ConversationRequest[] = [],
) {
  // The panel over the box, as it shows them with nothing picked: the oldest in front.
  const inFront = requests.toSorted((a, b) => askedAtOf(a) - askedAtOf(b))[0];
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={page}>
        <AskedNow.Provider value={inFront}>
          <ConversationTranscript
            entries={entries}
            {...(active ? { active } : {})}
            requests={requests}
            name="Claude"
            owner={{ kind: "matter" }}
            onOpenLink={ignore}
            onOpenAttachment={ignore}
          />
        </AskedNow.Provider>
      </ConversationHostContext.Provider>,
    ),
  );
}
const answer = () => {
  const found = container.querySelector<HTMLElement>('section[aria-label="Claude"]');
  if (!found) throw new Error("No answer");
  return found;
};
function button(text: string) {
  const found = [...answer().querySelectorAll("button")].find((each) =>
    each.textContent?.includes(text),
  );
  if (!found) throw new Error(`No button with ${text}`);
  return found;
}

test("while a turn works, its counted line names the running step and opens to each step's own words", async () => {
  await show(
    [
      asked,
      call("c1", "Count lines in notes.txt", "completed", {
        toolKind: "execute",
        input: "wc -l notes.txt",
      }),
      thought("th1"),
      call("c2", MATTER_TOOLS.htmlPreview, "in_progress", {
        toolKind: "other",
        mcp: { server: "matter", tool: MATTER_TOOLS.htmlPreview },
      }),
      call("c3", "mcp__matter__matter_tasks_add", "completed", {
        toolKind: "other",
        mcp: { server: "matter", tool: "matter_tasks_add" },
      }),
      thought("th2"),
      // A command whose own words look like one of Matter's tools is still a command.
      call("c4", `mcp__matter__${MATTER_TOOLS.windows}`, "completed", { toolKind: "execute" }),
    ],
    working,
  );
  const line = `Ran 2 commands, thought 2 times and took 1 other step · ${MATTER_TOOL_TITLES[MATTER_TOOLS.htmlPreview]}`;
  const rows = () => [...answer().querySelectorAll("button")].map((each) => each.textContent);
  expect(rows()).toEqual([line]);
  await act(async () => button(line).click());
  // Opened, the journal order keeps the engine's words, Matter's tool title and the quark's title.
  expect(rows().slice(1)).toEqual([
    "Count lines in notes.txt",
    "Thinking",
    MATTER_TOOL_TITLES[MATTER_TOOLS.htmlPreview],
    "Add a task",
    "Thinking",
    `mcp__matter__${MATTER_TOOLS.windows}`,
  ]);
  expect(answer().querySelectorAll('[role="status"][aria-label="Running"]')).toHaveLength(1);
  const shown = answer().textContent ?? "";
  // Claude's words for the command, and a command's own words even where they look like Matter's tool.
  expect(shown).toContain("Count lines in notes.txt");
  expect(shown).not.toContain("wc -l");
  expect(shown).not.toContain(MATTER_TOOL_TITLES[MATTER_TOOLS.windows]);
  // The command itself shows once its step opens.
  await act(async () => button("Count lines in notes.txt").click());
  expect(answer().textContent).toContain("wc -l notes.txt");
});

const approval = (
  id: string,
  title: string,
  call?: string,
  askedAt = Date.now(),
): ConversationRequest => ({
  owner: { kind: "matter" },
  kind: "approval",
  approval: {
    id,
    askedAt,
    ...(call ? { call } : {}),
    title,
    options: [
      { id: "yes", name: "Yes", kind: "allow_once" },
      { id: "no", name: "No", kind: "reject_once" },
    ],
  },
});

test("a step an approval waits on says so on its own row, with no buttons in the chat, and the answer says it waits once", async () => {
  await show(
    [
      asked,
      call("c1", "Clear the build", "pending", { toolKind: "execute" }),
      call("c2", "Count lines in notes.txt", "pending", { toolKind: "execute" }),
    ],
    { agent: claude, turn: "t", waiting: true },
    host,
    [approval("a1", "rm -rf build", "c1"), approval("a2", "Use the network")],
  );
  // The panel over the box answers them; the chat has nothing to press.
  expect([...answer().querySelectorAll("button")].map((each) => each.textContent)).not.toContain(
    "Yes",
  );
  // The card over the box is the ask: its step and the answer's line don't say it again.
  expect(button("Clear the build").textContent).toBe("Clear the build");
  expect(button("Count lines in notes.txt").textContent).toBe("Count lines in notes.txt");
  expect(answer().textContent).not.toContain("Pending approval");
});

const NOW = 1_000_000;
const start = (at: number): AgentEntry => ({ kind: "start", id: "s", at, turn: "t" });
/** The person's answer to an approval card shown at `askedAt`, given at `at`. */
const answered = (id: string, at: number, askedAt?: number): AgentEntry => ({
  kind: "answer",
  id,
  at,
  turn: "t",
  decision: "allow_once",
  agent: claude,
  ...(askedAt === undefined ? {} : { askedAt }),
});
const said = (id: string, at: number): AgentEntry => ({
  kind: "reply",
  id,
  at,
  turn: "t",
  text: "Done",
  agent: claude,
});
const ended = (at: number): AgentEntry => ({ kind: "turn", id: "t", at, outcome: "completed" });

test("a turn's fold leaves out the time the person spent on its cards", async () => {
  await show([
    asked,
    start(0),
    call("c1", "Clear the build", "completed", { toolKind: "execute" }),
    // Two cards: 20 s and then 10 s with the person.
    answered("a1", 30_000, 10_000),
    { ...call("c2", "Count lines", "completed", { toolKind: "execute" }), at: 40_000 },
    answered("a2", 60_000, 50_000),
    said("r1", 65_000),
    ended(70_000),
  ]);
  expect(answer().querySelector(".conversation-turn-head")?.textContent).toMatch(/^Worked for 40s/);
});

test("an answer kept before Matter wrote when its card was shown counts as before", async () => {
  await show([
    asked,
    start(0),
    call("c1", "Clear the build", "completed", { toolKind: "execute" }),
    answered("a1", 30_000),
    answered("a2", 60_000, 50_000),
    said("r1", 65_000),
    ended(70_000),
  ]);
  expect(answer().querySelector(".conversation-turn-head")?.textContent).toMatch(/^Worked for 1m$/);
});

test("while a card waits, the turn's line says it works with no time held still, and counts on from where it was once answered", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  // Started a minute ago; an earlier card took 10 s; this one has waited 20 s.
  const before = [
    asked,
    start(NOW - 60_000),
    call("c1", "Clear the build", "completed", { toolKind: "execute" }),
    answered("a1", NOW - 40_000, NOW - 50_000),
  ];
  await show(
    [...before, call("c2", "Remove the cache", "pending", { toolKind: "execute" })],
    { agent: claude, turn: "t", waiting: true },
    host,
    [approval("a2", "rm -rf cache", "c2", NOW - 20_000)],
  );
  const line = () => answer().querySelector(".conversation-turn-head")?.textContent;
  expect(line()).toBe("Working");
  vi.setSystemTime(NOW + 20_000);
  expect(line()).toBe("Working");
  vi.setSystemTime(NOW);
  // The card beside it is the ask: the turn says nothing of it.
  expect(answer().textContent).not.toContain("Pending approval");
  // Answered now: 60 s less the two waits, with no jump.
  await show(
    [
      ...before,
      answered("a2", NOW, NOW - 20_000),
      call("c2", "Remove the cache", "in_progress", { toolKind: "execute" }),
    ],
    { agent: claude, turn: "t", waiting: false },
  );
  expect(line()).toBe("Working for 30s");
});

test("a card shown before the running turn began, a helper's over the tree's box, holds nothing of its line", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await show([asked, start(NOW - 14_000)], { agent: claude, turn: "t", waiting: false }, host, [
    {
      ...approval("a1", "Write note", undefined, NOW - 30_000),
      owner: { kind: "helper", parent: { kind: "matter" }, helper: "d".repeat(32) },
      helper: { call: "d", name: "Delegate" },
    },
  ]);
  const line = () => answer().querySelector(".conversation-turn-head")?.textContent;
  expect(line()).toBe("Working for 14s");
});

test("a turn stopped at a Write's approval, with nothing else done, folds nothing: its row stays, and Stopped is said once", async () => {
  await show([
    asked,
    call("w1", "Write a.txt", "cancelled", { toolKind: "edit" }),
    { kind: "turn", id: "t", at: 3, outcome: "cancelled" },
  ]);
  expect(answer().querySelector(".conversation-turn-fold")).toBeNull();
  // The call as it is drawn when stopped: its own title, marked Cancelled.
  const row = answer().querySelector(".conversation-tool");
  expect(row?.textContent).toBe("Write a.txt");
  expect(row?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Cancelled");
  expect(container.textContent?.split("Stopped").length).toBe(2);
});

test("a turn whose only step the person declined says so, with nothing claimed done", async () => {
  await show([
    asked,
    call("c1", "Write a.txt", "declined", { toolKind: "edit" }),
    { kind: "turn", id: "t", at: 3, outcome: "cancelled" },
  ]);
  expect(answer().querySelector(".conversation-turn-head")?.textContent).toBe("1 declined");
});

test("an answered approval says how at the end of the step it gated, the reason under it, and one that named no step where it was answered; allowed once, nothing", async () => {
  const answered = (
    id: string,
    decision: "allow_once" | "allow_always" | "reject_once",
    gated?: string,
    app?: true,
  ) =>
    ({
      kind: "answer",
      id,
      at: 2,
      turn: "t",
      decision,
      agent: claude,
      ...(gated ? { call: gated } : {}),
      ...(app ? { app } : {}),
    }) as const;
  await show(
    [
      asked,
      // Answered before its step's record came, it still draws under that step.
      answered("a1", "allow_once", "c1"),
      call("c1", "Clear the build", "completed", { toolKind: "execute" }),
      { kind: "reply", id: "r", at: 2, turn: "t", text: "Cleared.", agent: claude },
      call("c2", "Push to main", "declined", { toolKind: "execute" }),
      // The person's reason for declining stays under it, in their words.
      { ...answered("a2", "reject_once", "c2"), note: "open a pull request instead" },
      { kind: "reply", id: "r2", at: 2, turn: "t", text: "Then the tags.", agent: claude },
      answered("a3", "allow_once"),
      // Kept for an app only when the app asked about a call of its own.
      call("c3", "Refresh the forecast", "completed", { toolKind: "fetch" }),
      answered("a4", "allow_always", "c3", true),
      { kind: "reply", id: "r3", at: 2, turn: "t", text: "Refreshed.", agent: claude },
      call("c4", "Open the forecast", "completed", { toolKind: "fetch" }),
      answered("a5", "allow_always", "c4"),
    ],
    working,
  );
  const shown = answer().textContent ?? "";
  const at = (text: string, from = 0) => shown.indexOf(text, from);
  // Allowed once, under its step or apart from one, nothing is said.
  expect(shown).toContain("Clear the buildCleared.");
  expect(shown).toContain("Then the tags.Refresh the forecast");
  expect(at("Push to main")).toBeLessThan(at("Declined"));
  expect(at("Declined")).toBeLessThan(at("open a pull request instead"));
  expect(at("open a pull request instead")).toBeLessThan(at("Then the tags."));
  expect(at("Refresh the forecast")).toBeLessThan(at("Allowed for this app"));
  expect(at("Allowed for this app")).toBeLessThan(at("Open the forecast"));
  expect(at("Open the forecast")).toBeLessThan(at("Allowed from now on"));
  // The word is the step's own row, not a line apart under it.
  const row = (title: string) =>
    [...answer().querySelectorAll("button")].find((each) => each.textContent?.includes(title));
  expect(row("Push to main")?.textContent).toContain("Declined");
  expect(row("Clear the build")?.textContent).not.toContain("Allowed");
  expect(row("Push to main")?.textContent).not.toContain("open a pull request instead");
});

test("Matter's report of a task that ended reads as whose tool ran and how it ended, with no IDs", async () => {
  const report = (
    id: string,
    task: Extract<AgentEntry, { kind: "message" }>["task"],
  ): AgentEntry => ({
    kind: "message",
    id,
    at: 3,
    from: { kind: "matter" },
    text: `Matter: task ${task?.id} (Tasks: matter_tasks_add) ended; its result follows.`,
    delivery: { state: "accepted", turn: "t2" },
    ...(task ? { task } : {}),
  });
  const ran = {
    id: "t-7874fc17",
    owner: { id: "tasks", title: "Tasks" },
    tool: "matter_tasks_add",
  };
  await show([
    asked,
    report("m1", { ...ran, status: "done" }),
    report("m2", { ...ran, id: "t-2", status: "failed", reason: "The list is full." }),
  ]);
  const shown = container.textContent ?? "";
  // The quark and its tool by their titles, as Matter's page knows them.
  expect(shown).toContain("Tasks");
  expect(shown).toContain("Add a task");
  expect(shown).toContain("The list is full.");
  for (const id of ["t-7874fc17", "t-2", "matter_tasks_add"]) expect(shown).not.toContain(id);
});

test("a failed step its turn got past folds with the rest: the line counts the attempt, and it opens there", async () => {
  await show([
    asked,
    call("c1", "Count lines in notes.txt", "failed", { toolKind: "execute" }),
    { kind: "reply", id: "r", at: 3, turn: "t", text: "Tidied anyway.", agent: claude },
    { kind: "turn", id: "t", at: 4, outcome: "completed" },
  ]);
  const line = button("1 failed attempt");
  expect(line.textContent).not.toContain("Count lines in notes.txt failed");
  expect(answer().querySelector('[role="img"][aria-label="Failed"]')).toBeNull();
  await act(async () => line?.click());
  expect(answer().querySelector('[role="img"][aria-label="Failed"]')).not.toBeNull();
});

test("a picture a call made draws under its step out of the fold, from the copy its conversation keeps, and opens large", async () => {
  URL.createObjectURL = vi.fn(() => "blob:app://matter/lighthouse");
  URL.revokeObjectURL = () => {};
  const drawn = { id: "a".repeat(64), type: "image/png" as const, made: true as const };
  const gone = { id: "b".repeat(64), type: "image/png" as const, made: true as const };
  const read: string[] = [];
  const page = conversationHost({
    ...host,
    toolImage: async (image, owner) => {
      read.push(`${owner.kind} ${image.id}`);
      return image.id === drawn.id ? new Blob(["png"], { type: "image/png" }) : undefined;
    },
  });
  await show(
    [
      asked,
      call("c1", "Count lines in notes.txt", "completed", { toolKind: "execute" }),
      call("c2", "Generate an image", "completed", { images: [drawn] }),
      call("c3", "Generate a second image", "completed", { images: [gone] }),
      { kind: "reply", id: "r", at: 3, turn: "t", text: "Here it is.", agent: claude },
      { kind: "turn", id: "t", at: 4, outcome: "completed" },
    ],
    undefined,
    page,
  );
  // The command folds; the steps with pictures they made stay in view, each with its own.
  expect(button("1 command").getAttribute("aria-expanded")).toBe("false");
  expect(read).toEqual([`matter ${drawn.id}`, `matter ${gone.id}`]);
  const pictures = [...answer().querySelectorAll("img")];
  expect(pictures.map((picture) => [picture.alt, picture.getAttribute("src")])).toEqual([
    ["Generate an image", "blob:app://matter/lighthouse"],
  ]);
  expect(answer().textContent).toContain("The picture can't be shown");
  await act(async () => pictures[0]?.click());
  expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
    "Generate an image",
  );
});

test("a picture a call returned or read folds with its step, and shows under it once the turn's fold opens", async () => {
  URL.createObjectURL = vi.fn(() => "blob:app://matter/page");
  URL.revokeObjectURL = () => {};
  const shot = { id: "c".repeat(64), type: "image/png" as const };
  const page = conversationHost({
    ...host,
    toolImage: async () => new Blob(["png"], { type: "image/png" }),
  });
  await show(
    [
      asked,
      { kind: "thought", id: "th1", at: 2, turn: "t", text: "Checking the page", agent: claude },
      call("c1", "Count lines in notes.txt", "completed", { toolKind: "execute" }),
      call("c2", "Check the page", "completed", { images: [shot] }),
      { kind: "reply", id: "r", at: 3, turn: "t", text: "The page looks right.", agent: claude },
      { kind: "turn", id: "t", at: 4, outcome: "completed" },
    ],
    undefined,
    page,
  );
  const pictures = () =>
    [...answer().querySelectorAll("img")].map((picture) => [
      picture.alt,
      picture.getAttribute("src"),
    ]);
  expect(pictures()).toEqual([]);
  expect(answer().textContent).not.toContain("Check the page");
  // One click: the turn's fold opens, its step with the picture under it.
  await act(async () => button("1 command").click());
  expect(pictures()).toEqual([["Check the page", "blob:app://matter/page"]]);
  // Its step still hides it when asked.
  await act(async () => button("Check the page").click());
  expect(button("Check the page").getAttribute("aria-expanded")).toBe("false");
});

test("a quark tool whose pictures are for the agent draws none of them, called by name or through Matter's quark call; another tool's draw", async () => {
  URL.createObjectURL = vi.fn(() => "blob:app://matter/page");
  URL.revokeObjectURL = () => {};
  const look = { id: "d".repeat(64), type: "image/png" as const };
  const shot = { id: "e".repeat(64), type: "image/png" as const };
  const read: string[] = [];
  const page = conversationHost({
    ...host,
    quarks: {
      icon: () => undefined,
      senderIcon: () => undefined,
      tool: (name) =>
        name === "matter_pages_look"
          ? { title: "Look at the page", quark: "Pages", icon: undefined, picturesFor: "agent" }
          : name === "matter_pages_shoot"
            ? { title: "Shoot the page", quark: "Pages", icon: undefined }
            : undefined,
    },
    toolImage: async (image) => {
      read.push(image.id);
      return new Blob(["png"], { type: "image/png" });
    },
  });
  // Made pictures stay in view out of the fold, so each call's are drawn or not alone.
  const pictured = (id: string, tool: string, image: typeof look, input?: string) =>
    call(id, tool, "completed", {
      mcp: { server: "matter", tool },
      images: [{ ...image, made: true as const }],
      ...(input ? { input } : {}),
    });
  await show(
    [
      asked,
      pictured("c1", "matter_pages_look", look),
      pictured(
        "c2",
        MATTER_TOOLS.quarkCall,
        look,
        JSON.stringify({ quark: "pages", operation: "look", input: {} }),
      ),
      pictured("c3", "matter_pages_shoot", shot),
      { kind: "reply", id: "r", at: 3, turn: "t", text: "The page looks right.", agent: claude },
      { kind: "turn", id: "t", at: 4, outcome: "completed" },
    ],
    undefined,
    page,
  );
  // The model had all three; the person's transcript draws the other tool's alone.
  expect(read).toEqual([shot.id]);
  expect([...answer().querySelectorAll("img")].map((picture) => picture.alt)).toEqual([
    "Shoot the page",
  ]);
});

test("a click on a step hides its pictures and brings them back, however late they arrived, and Details under them opens what went in and came out", async () => {
  URL.createObjectURL = vi.fn(() => "blob:app://matter/page");
  URL.revokeObjectURL = () => {};
  const shot = { id: "c".repeat(64), type: "image/png" as const };
  let reads = 0;
  const page = conversationHost({
    ...host,
    toolImage: async () => {
      reads += 1;
      return new Blob(["png"], { type: "image/png" });
    },
  });
  const input = "<p>The page's code</p>";
  await show([asked, call("c1", "Check a page", "in_progress", { input })], working, page);
  await show(
    [
      asked,
      call("c1", "Check a page", "completed", { input, output: "Height 640", images: [shot] }),
      { kind: "reply", id: "r", at: 2, turn: "t", text: "And another.", agent: claude },
      call("c2", "Read a picture", "completed", { images: [shot] }),
    ],
    working,
    page,
  );
  const step = button("Check a page");
  // What the person can reach: what's hidden stays drawn, inert, and eases away.
  const reachable = () => {
    const copy = answer().cloneNode(true) as HTMLElement;
    for (const hidden of copy.querySelectorAll("[inert]")) hidden.remove();
    return copy;
  };
  const pictures = () =>
    [...reachable().querySelectorAll("img")].map((picture) => picture.getAttribute("alt"));
  const details = () =>
    [...reachable().querySelectorAll("button")].map((each) => each.textContent?.trim());
  expect(step.getAttribute("aria-expanded")).toBe("true");
  expect(pictures()).toEqual(["Check a page", "Read a picture"]);
  expect(reachable().textContent).not.toContain(input);
  // Only the step with something more to show has the line.
  expect(details().filter((text) => text === "Details")).toHaveLength(1);

  await act(async () => button("Details").click());
  expect(reachable().textContent).toContain(input);
  expect(reachable().textContent).toContain("Height 640");
  expect(pictures()).toEqual(["Check a page", "Read a picture"]);

  await act(async () => step.click());
  expect(step.getAttribute("aria-expanded")).toBe("false");
  expect(pictures()).toEqual(["Read a picture"]);
  expect(reachable().textContent).not.toContain(input);
  expect(details()).not.toContain("Details");

  const read = reads;
  await act(async () => step.click());
  expect(step.getAttribute("aria-expanded")).toBe("true");
  expect(pictures()).toEqual(["Check a page", "Read a picture"]);
  expect(reads).toBe(read);
});

test("a folded turn names a quark's tool once Matter's page knows it, though nothing in the turn changed", async () => {
  const entries = [
    asked,
    call("c1", "matter_tasks_add", "completed", {
      mcp: { server: "matter", tool: "matter_tasks_add" },
    }),
    { kind: "reply", id: "r", at: 3, turn: "t", text: "Added.", agent: claude } as AgentEntry,
    { kind: "turn", id: "t", at: 4, outcome: "completed" } as AgentEntry,
  ];
  const unknown = conversationHost({
    quarks: { icon: () => undefined, senderIcon: () => undefined, tool: () => undefined },
  });
  await show(entries, undefined, unknown);
  expect(answer().textContent).not.toContain("Add a task");
  await show(entries, undefined, host);
  expect(answer().textContent).toContain("Add a task");
});

test("a change to several files keeps the last file's name whole, cutting its row before it", async () => {
  const paths = ["/work/app/src/tides.js", "/work/app/src/moons.js"];
  await show(
    [
      asked,
      call("c1", paths.join(", "), "in_progress", {
        toolKind: "edit",
        locations: paths.map((path) => ({ path })),
      }),
    ],
    working,
  );
  const row = button("tides.js");
  // By the files' names; the whole paths on hover.
  expect(row.textContent).toContain("tides.js, moons.js");
  expect(row.querySelector("[title]")?.getAttribute("title")).toBe(paths.join(", "));
  // The name the row ends with stands apart, where a long row's cut never reaches.
  expect([...row.querySelectorAll("span")].some((span) => span.textContent === "moons.js")).toBe(
    true,
  );
});

test("an opened step names a long path by its file and gives the whole path on hover", async () => {
  await show(
    [
      asked,
      call("c1", "Read /home/sam/work/notes/plan.txt", "completed", {
        toolKind: "read",
        locations: [{ path: "/home/sam/work/notes/plan.txt" }],
      }),
      call("c2", "ls /home/sam/work/notes", "completed", { toolKind: "execute" }),
    ],
    working,
  );
  await act(async () => button("Read 1 file and ran 1 command").click());
  const read = button("Read plan.txt");
  expect(read.textContent).toBe("Read plan.txt");
  expect(read.querySelector("[title]")?.getAttribute("title")).toBe(
    "Read /home/sam/work/notes/plan.txt",
  );
  expect(button("ls notes").textContent).toBe("ls notes");
});

test("of two steps that wait, the one whose request the panel shows now says nothing more, its card the ask; the other says it waits", async () => {
  await show(
    [
      asked,
      call("c1", "Clear the build", "pending", { toolKind: "execute" }),
      call("c2", "Push to main", "pending", { toolKind: "execute" }),
    ],
    { agent: claude, turn: "t", waiting: true },
    host,
    [approval("a1", "rm -rf build", "c1", 2), approval("a2", "git push", "c2", 1)],
  );
  expect(button("Push to main").textContent).toBe("Push to main");
  expect(button("Clear the build").textContent).toBe("Clear the buildPending approval");
});

test("a quark's call is named by its own line once known: on the approval that waits, then on its record once it ran; the fold still counts by title", async () => {
  const added = call("c1", "matter_tasks_add", "pending", {
    mcp: { server: "matter", tool: "matter_tasks_add" },
  });
  const waiting: ConversationRequest = {
    owner: { kind: "matter" },
    kind: "approval",
    approval: {
      id: "a1",
      askedAt: Date.now(),
      call: "c1",
      title: "matter_tasks_add",
      mcp: { server: "matter", tool: "matter_tasks_add" },
      options: [{ id: "yes", name: "Yes", kind: "allow_once" }],
    },
  };
  await show([asked, added], { agent: claude, turn: "t", waiting: true }, host, [waiting]);
  expect(button("Add a task").textContent).toBe("Add a task");
  const described = {
    ...waiting,
    approval: { ...waiting.approval, described: "Add “Buy milk” to Groceries" },
  } as ConversationRequest;
  await show([asked, added], { agent: claude, turn: "t", waiting: true }, host, [described]);
  expect(button("Add “Buy milk” to Groceries").textContent).toBe("Add “Buy milk” to Groceries");
  // Once it ran, its own record keeps the line the person read.
  const kept: AgentEntry = {
    kind: "answer",
    id: "y",
    at: 3,
    turn: "t",
    call: "c1",
    decision: "allow_once",
  };
  const done = {
    ...added,
    status: "completed",
    described: "Add “Buy milk” to Groceries",
  } as AgentEntry;
  await show([asked, done, kept, thought("th")], working);
  // The fold's counted sentence keeps the tool's title.
  const line = "Add a task and thought · Thinking";
  expect(button(line).textContent).toBe(line);
  await act(async () => button(line).click());
  expect(button("Add “Buy milk” to Groceries").textContent).toBe("Add “Buy milk” to Groceries");
});

test("a command whose details the person opened keeps its run folded as more commands arrive", async () => {
  const command = (id: string) =>
    call(id, `Count lines in ${id}.txt`, "completed", {
      toolKind: "execute",
      input: `wc -l ${id}.txt`,
      output: "3",
    });
  await show([asked, command("c1")], working);
  await act(async () => button("Count lines in c1.txt").click());
  expect(button("Count lines in c1.txt").getAttribute("aria-expanded")).toBe("true");
  await show([asked, command("c1"), command("c2"), command("c3")], working);
  // The opened one stays itself; the two after it are one counted line, folded.
  expect(button("Count lines in c1.txt").getAttribute("aria-expanded")).toBe("true");
  expect(button("Ran 2 commands").getAttribute("aria-expanded")).toBe("false");
});
