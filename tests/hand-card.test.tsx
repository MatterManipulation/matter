// @vitest-environment jsdom
// The phone's card for what waits (`HandWaiting`): who asks and two circles at
// its foot, the exact thing over them.
import { act } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { ApprovalView, QuestionView } from "../src/agent/view.ts";
import { besideField } from "../src/renderer/hand-card/use-hand-layer.ts";
import { InstallCard, type UnwatchedInstalls } from "../src/renderer/InstallCard.tsx";
import { NotificationCard } from "../src/renderer/NotificationCard.tsx";
import { WaitingDialog } from "../src/renderer/WaitingDialog.tsx";
import type { AgentItem, WaitingItem } from "../src/renderer/waiting.ts";
import { type ConfirmationRequest, MATTER_REQUESTER } from "../src/sdk/confirmations.ts";
import type { QuarkInstallFailure } from "../src/sdk/desktop.ts";
import { ApprovalPending } from "../src/ui/conversation/ApprovalCard.tsx";
import { ComputerAwayContext } from "../src/ui/conversation/away.ts";
import { forgetQuestionDrafts } from "../src/ui/conversation/question-drafts.ts";
import { dismissTop } from "../src/ui/escape-core.ts";
import { ConfirmModal } from "../src/ui/index.tsx";
import { SECOND_TAP_MS } from "../src/ui/sheet-motion.ts";
import { buttonIn, press, pressKey, typeInto } from "./page-controls.ts";
import { root, rootPerTest } from "./page-root.ts";

/** Past the moment a card that just came takes no press (`useArmed`). */
const SETTLED_MS = 700;

/** How tall the page is that a card's layer fills, which jsdom lays out as nothing. */
let tall = 800;
const heard = new Set<() => void>();
/** The page is `px` tall from now on, as the card's layer hears it. */
const pageOf = (px: number) => {
  tall = px;
  for (const resized of heard) resized();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  document.documentElement.setAttribute("data-hand", "");
  tall = 800;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly resized: () => void) {}
      observe() {
        heard.add(this.resized);
      }
      disconnect() {
        heard.delete(this.resized);
      }
    },
  );
  // Its card ends at the page's foot, or as far over it as it is lifted.
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    const lift = this.parentElement?.style.getPropertyValue("--card-lift");
    return this.matches(".hand-card") ? tall - (Number.parseFloat(lift ?? "") || 0) : 0;
  });
  const box = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.matches(".hand-card-layer") ? new DOMRect(0, 0, 360, tall) : box.call(this);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("data-hand");
  forgetQuestionDrafts();
});
rootPerTest();

const approval = (more: Partial<ApprovalView> = {}): ApprovalView =>
  ({
    id: "a1",
    askedAt: 1,
    title: "pnpm test date",
    toolKind: "execute",
    input: "pnpm test date",
    options: [
      { id: "always", name: "Always allow pnpm test", kind: "allow_always" },
      { id: "yes", name: "Allow once", kind: "allow_once" },
      { id: "no", name: "Decline", kind: "reject_once" },
    ],
    ...more,
  }) as ApprovalView;
const inThread = (id: string, name: string, more: Partial<ApprovalView> = {}): WaitingItem => ({
  computer: "here",
  id,
  askedAt: 1,
  kind: "approval",
  approval: approval({ id, ...more }),
  owner: {
    kind: "quark",
    owner: { kind: "quark", installation: "code", key: id, record: "r" },
    quark: { id: "code", title: "Code" },
    name,
  } as Extract<AgentItem["owner"], { kind: "quark" }>,
});

/** What the person's presses did, in order. */
let did: unknown[] = [];
beforeEach(() => {
  did = [];
});
const draw = (items: readonly WaitingItem[], approves = true, away = false, placed = true) =>
  act(async () =>
    root.render(
      <WaitingDialog
        items={items}
        answer={async (_item, resolution) => ({ ok: did.push(resolution) > 0 })}
        approve={async (item, option) => {
          did.push([item.approval.id, option]);
          return approves;
        }}
        reply={async (_item, reply) => did.push(reply) > 0}
        onLater={() => did.push("put away")}
        go={(conversation) => did.push(["open", conversation])}
        shows={() => false}
        placed={() => placed}
        onMore={() => {}}
        scope={(_computer, part) => <ComputerAwayContext value={away}>{part}</ComputerAwayContext>}
      />,
    ),
  );
const card = () => document.querySelector<HTMLElement>(".hand-card");
const named = (element: Element | null, by: string) =>
  (element?.getAttribute(by) ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ");
const settle = () => act(async () => void vi.advanceTimersByTime(SETTLED_MS));

test("a permission says who asks what, with the exact command over it, and two circles answer it", async () => {
  await draw([inThread("t1", "Fix the date test")]);
  expect(card()?.getAttribute("role")).toBe("dialog");
  expect(named(card(), "aria-labelledby")).toBe("Fix the date test Asks to run a command");
  expect(card()?.querySelector("pre")?.textContent).toBe("pnpm test date");
  // What else there is to answer is in the conversation, one press away.
  expect(
    [...(card()?.querySelectorAll("button") ?? [])].map(
      (each) => each.getAttribute("aria-label") ?? each.textContent,
    ),
  ).toEqual(["Put away", "Open Fix the date test", "Decline", "Allow"]);
  // It came by itself: a press meant for what was there before answers nothing.
  await press(buttonIn(card(), "Allow"));
  await press(buttonIn(card(), "Decline"));
  expect(did).toEqual([]);
  await settle();
  await press(buttonIn(card(), "Allow"));
  expect(did).toEqual([["t1", "yes"]]);
});

test("its name opens the conversation, and Decline declines", async () => {
  await draw([inThread("t1", "Fix the date test")]);
  await settle();
  await press(buttonIn(card(), "Open Fix the date test"));
  await press(buttonIn(card(), "Decline"));
  expect(did).toEqual([
    ["open", { kind: "quark", installation: "code", key: "t1" }],
    ["t1", "no"],
  ]);
});

test("put away by its grip, by Back and by Escape, it answers nothing", async () => {
  await draw([inThread("t1", "Fix the date test")]);
  await settle();
  await press(buttonIn(card(), "Put away"));
  await act(async () => void dismissTop(null));
  await pressKey("Escape");
  expect(did).toEqual(["put away", "put away", "put away"]);
});

test("an answer that didn't reach the agent says so and can be sent again", async () => {
  await draw([inThread("t1", "Fix the date test")], false);
  await settle();
  await press(buttonIn(card(), "Allow"));
  const said = card()?.querySelector('[role="alert"]');
  expect(said?.textContent).toBe("The answer didn't reach the agent.");
  // Over the foot, where no long command scrolls it away.
  expect(said?.closest(".hand-card-thing")).toBeNull();
  await press(buttonIn(card(), "Allow"));
  expect(did).toEqual([
    ["t1", "yes"],
    ["t1", "yes"],
  ]);
});

test("more that wait are edges behind it, counted for who hears them, and the next takes no press at once", async () => {
  const [one, two, three] = ["One", "Two", "Three"].map((name, at) => inThread(`t${at}`, name));
  if (!one || !two || !three) throw new Error("Three items");
  await draw([one, two, three]);
  expect(card()?.dataset.behind).toBe("2");
  expect(named(card(), "aria-describedby")).toBe("2 more waiting");
  await settle();
  await draw([two]);
  expect(card()?.dataset.behind).toBeUndefined();
  expect(named(card(), "aria-labelledby")).toContain("Two");
  await press(buttonIn(card(), "Allow"));
  expect(did).toEqual([]);
  await settle();
  await press(buttonIn(card(), "Allow"));
  expect(did).toEqual([["t1", "yes"]]);
});

test("an edit is its diff with its file whole; what it reaches outside of and how far an allow goes are said", async () => {
  await draw([
    inThread("t1", "Back off on failure", {
      toolKind: "edit",
      title: "Edit",
      input: undefined,
      diffs: [{ path: "/w/skylark/upload.js", before: "send(file)", after: "retry(file)" }],
    } as Partial<ApprovalView>),
  ]);
  expect(named(card(), "aria-labelledby")).toBe("Back off on failure Asks to edit upload.js");
  expect(card()?.textContent).toContain("/w/skylark/upload.js");
  expect([...(card()?.querySelectorAll("[data-sign]") ?? [])].map((e) => e.textContent)).toEqual([
    "-send(file)",
    "+retry(file)",
  ]);
  await draw([
    inThread("t2", "Read the notes", {
      outside: "/home/ada/skylark",
      options: [
        { id: "turn", name: "Allow for this turn", kind: "allow_once" },
        { id: "no", name: "Decline", kind: "reject_once" },
      ],
    } as Partial<ApprovalView>),
  ]);
  expect(named(card(), "aria-labelledby")).toBe(
    "Read the notes Asks to run a command outside skylark",
  );
  expect(card()?.textContent).toContain("/home/ada/skylark");
  expect(card()?.textContent).toContain("Allow for this turn");
  expect(buttonIn(card(), "Allow for this turn")).not.toBeNull();
});

/** A question of a thread's agent, `fields` asked. */
const asks = (name: string, question: Partial<QuestionView>): WaitingItem => {
  const { owner } = inThread("q", name) as Extract<WaitingItem, { kind: "approval" }>;
  return {
    computer: "here",
    id: "q",
    askedAt: 1,
    kind: "question",
    question: { id: "q", askedAt: 1, fields: [], ...question } as QuestionView,
    owner,
  };
};
const NAME = {
  key: "name",
  kind: "choice",
  title: "Name",
  description: "What should it be called?",
  options: [
    { value: "Harbour", title: "Harbour" },
    { value: "Lark", title: "Lark", description: "Short" },
  ],
  own: true,
  required: true,
} as const;
const NOTES = {
  key: "notes",
  kind: "choices",
  title: "Notes",
  description: "What goes into the notes?",
  options: [
    { value: "a", title: "Photos upload by themselves" },
    { value: "b", title: "A new map" },
  ],
  required: true,
} as const;
const LINE = { key: "line", kind: "text", title: "First line" } as const;
const question = (...fields: object[]) => ({ fields }) as unknown as Partial<QuestionView>;
const circles = () =>
  [...(card()?.querySelectorAll(".hand-card-circle") ?? [])].map((each) =>
    [each.getAttribute("aria-label"), each.hasAttribute("data-dim") && "dim"]
      .filter(Boolean)
      .join(" "),
  );
const choice = (name: string) =>
  [...(card()?.querySelectorAll<HTMLElement>(".hand-card-choice") ?? [])].find((each) =>
    each.textContent?.includes(name),
  );
/** Past the beat a pressed choice shows before it goes. */
const beat = () => act(async () => void vi.advanceTimersByTime(250));

test("one choice to make: its question is in the foot, a press on a row sends it, and only ✕ stands there", async () => {
  await draw([asks("Name the release", question(NAME))]);
  expect(named(card(), "aria-labelledby")).toBe("Name the release What should it be called?");
  expect(circles()).toEqual(["Decline"]);
  await press(choice("Lark"));
  await beat();
  expect(did).toEqual([]);
  await settle();
  await press(choice("Lark"));
  expect(choice("Lark")?.getAttribute("aria-pressed")).toBe("true");
  expect(did).toEqual([]);
  await beat();
  expect(did).toEqual([{ action: "accept", content: { name: "Lark" } }]);
});

test("a question in wide letters stands whole over the foot sooner than one in narrow ones", async () => {
  const says = async (description: string) => {
    await draw([asks("Name the release", question({ ...NAME, description }))]);
    return card()?.querySelector(".hand-card-says")?.textContent;
  };
  expect(await says("w".repeat(40))).toBe("w".repeat(40));
  const wide = "次のリリースの名前は何にしますか".repeat(3).slice(0, 40);
  expect(await says(wide)).toBe("Asks a question");
  expect(card()?.querySelector(".hand-card-heading")?.textContent).toBe(wide);
});

test("Something else… opens the field in its row, and ✓ sends the words, dim until there are some", async () => {
  await draw([asks("Name the release", question(NAME))]);
  await settle();
  await press(choice("Something else…"));
  const field = card()?.querySelector("input");
  expect(document.activeElement).toBe(field);
  expect(circles()).toEqual(["Decline", "Send dim"]);
  await typeInto(field, "Lark");
  // Emptied to write it anew, it stays their field.
  await typeInto(field, "");
  expect(card()?.querySelector("input")).toBe(field);
  await typeInto(field, "Skylark");
  expect(circles()).toEqual(["Decline", "Send"]);
  await press(buttonIn(card(), "Send"));
  expect(did).toEqual([{ action: "accept", content: { name: { own: "Skylark" } } }]);
});

test("several questions are asked one at a time; Back goes to the one before with what was chosen, then puts the card away", async () => {
  await draw([asks("Write the notes", question(NAME, NOTES, LINE))]);
  await settle();
  expect(named(card(), "aria-labelledby")).toBe("Write the notes Question 1 of 3");
  expect(card()?.textContent).toContain("What should it be called?");
  await press(choice("Harbour"));
  await beat();
  expect(named(card(), "aria-labelledby")).toContain("Question 2 of 3");
  expect(circles()).toEqual(["Decline", "Next dim"]);
  await press(choice("A new map"));
  // Its answers wait their moment as well: ✓ is where the last one's was.
  expect(choice("A new map")?.getAttribute("aria-pressed")).toBe("false");
  await settle();
  await press(choice("A new map"));
  await press(buttonIn(card(), "Next"));
  expect(card()?.textContent).toContain("You can leave this empty.");
  await act(async () => void dismissTop(null));
  expect(named(card(), "aria-labelledby")).toContain("Question 2 of 3");
  expect(choice("A new map")?.getAttribute("aria-pressed")).toBe("true");
  await act(async () => void dismissTop(null));
  expect(choice("Harbour")?.getAttribute("aria-pressed")).toBe("true");
  expect(did).toEqual([]);
  await act(async () => void dismissTop(null));
  expect(did).toEqual(["put away"]);
  // An answered one goes on by ✓ too.
  for (const name of ["Next", "Next", "Send"]) {
    await settle();
    await press(buttonIn(card(), name));
  }
  expect(did.at(-1)).toEqual({ action: "accept", content: { name: "Harbour", notes: ["b"] } });
});

test("a yes or no alone is sent by its press; words to type by ✓", async () => {
  const sure = { key: "sure", kind: "boolean", title: "Ship it?", required: true };
  await draw([asks("Ship", question(sure))]);
  await settle();
  expect(circles()).toEqual(["Decline"]);
  expect(card()?.querySelector('[aria-pressed="true"]')).toBeNull();
  await press(choice("No"));
  await beat();
  expect(did).toEqual([{ action: "accept", content: { sure: false } }]);
  await draw([{ ...asks("Ship", question({ ...LINE, required: true })), id: "q2" } as WaitingItem]);
  await settle();
  expect(circles()).toEqual(["Decline", "Send dim"]);
  await typeInto(card()?.querySelector("input"), "Hello");
  await press(buttonIn(card(), "Send"));
  expect(did.at(-1)).toEqual({ action: "accept", content: { line: "Hello" } });
});

const request = (more: Partial<ConfirmationRequest>): WaitingItem => {
  const made: ConfirmationRequest = {
    id: "r",
    title: "Add a marketplace?",
    rows: [{ label: "Address", value: "github.com/mira/quarks" }],
    confirmLabel: "Add",
    requester: MATTER_REQUESTER,
    caller: { kind: "outside" },
    askedAt: 1,
    ...more,
  };
  return { computer: "here", id: made.id, askedAt: 1, kind: "confirmation", request: made };
};

test("a request from outside Matter says so, with nothing to open; one in a conversation is under its name", async () => {
  await draw([request({})]);
  expect(named(card(), "aria-labelledby")).toBe("Add a marketplace? An agent outside Matter asks");
  expect(card()?.textContent).toContain("github.com/mira/quarks");
  expect(circles()).toEqual(["Decline", "Add"]);
  expect(card()?.querySelector("[aria-label^=Open]")).toBeNull();
  await settle();
  await press(buttonIn(card(), "Add"));
  expect(did).toEqual([{ id: "r", decision: "confirmed" }]);
  await draw([request({ id: "r2", caller: { kind: "matter-agent" } })]);
  expect(named(card(), "aria-labelledby")).toBe("Matter Add a marketplace?");
  // Whose act it is, where it isn't Matter's own.
  const jira = { id: "jira", installation: "j", title: "Jira" };
  const agents = { caller: { kind: "matter-agent" }, requester: jira } as const;
  await draw([request({ id: "r3", title: "Delete 3 issues?", ...agents })]);
  expect(named(card(), "aria-labelledby")).toBe("Matter Jira: Delete 3 issues?");
  // Too long for the foot, it is whole over it.
  const long = "Move every issue of the spring board to the archive and close its sprint?";
  await draw([request({ id: "r4", title: long, ...agents })]);
  expect(named(card(), "aria-labelledby")).toBe("Matter Asks for permission");
  expect(card()?.querySelector(".hand-card-heading")?.textContent).toBe(`Jira: ${long}`);
  await draw([request({ id: "r2", caller: { kind: "matter-agent" } })]);
  expect(buttonIn(card(), "Open Matter")).not.toBeNull();
});

test("with its computer away the circles are dim, and nothing goes", async () => {
  await draw([inThread("t1", "Fix the date test")], true, true);
  await settle();
  expect(circles()).toEqual(["Decline dim", "Allow dim"]);
  await press(buttonIn(card(), "Allow"));
  expect(did).toEqual([]);
});

const turnOn = (confirmLabel: string) =>
  draw([
    request({
      title: "Turn on “Change your notes” for Notes?",
      rows: [],
      confirmLabel,
      declineLabel: "Keep off",
      deliberate: true,
      requester: { id: "notes", installation: "notes", title: "Notes" },
      permission: {
        quark: "Notes",
        action: "Change your notes",
        asks: false,
        askedBy: "Cursor, outside Matter",
        call: { title: "Add a note", fields: [{ name: "title", value: "Launch" }] },
        covers: [{ title: "Add a note", asks: false }],
      },
    }),
  ]);

test("a card turning an allowed action on says who asks, what stays on and what its yes does", async () => {
  await turnOn("Turn on and do this");
  expect(named(card(), "aria-labelledby")).toBe(
    "Turn on “Change your notes” for Notes? Cursor, outside Matter",
  );
  for (const words of ["Launch", "Until you turn it off", "Keep off is remembered"])
    expect(card()?.textContent).toContain(words);
  expect(card()?.querySelector(".hand-card-note")?.textContent).toBe("✓ Turn on and do this");
  expect(circles()).toEqual(["Keep off", "Turn on and do this"]);
});

test("a yes that only turns it on says nothing its title doesn't", async () => {
  await turnOn("Turn on");
  expect(card()?.querySelector(".hand-card-note")).toBeNull();
  expect(circles()).toEqual(["Keep off", "Turn on"]);
});

test("a secret is typed hidden, and ✓ is dim until there is something", async () => {
  await draw([
    request({
      title: "Set API token",
      rows: [],
      confirmLabel: "Save",
      requester: { id: "jira", installation: "j", title: "Jira" },
      input: { label: "API token", secret: true },
    }),
  ]);
  await settle();
  const field = card()?.querySelector("input");
  expect(field?.type).toBe("password");
  expect(circles()).toEqual(["Decline", "Save dim"]);
  await press(buttonIn(card(), "Save"));
  expect(did).toEqual([]);
  await typeInto(field, "made-up-token");
  await press(buttonIn(card(), "Save"));
  expect(did).toEqual([{ id: "r", decision: "confirmed", inputValue: "made-up-token" }]);
});

const sheet = () => document.querySelector<HTMLElement>(".hand-card-sheet");

test("the person's own is a sheet with the same foot: ✕ cancels, a third answer is a row, a delete is a red bin", async () => {
  const own = request({
    title: "Delete this deck?",
    summary: "Harbour open day, 9 slides",
    rows: [],
    confirmLabel: "Delete",
    danger: true,
    caller: { kind: "person" },
    alternative: { label: "Keep a copy" },
  });
  await draw([own]);
  expect(card()).toBeNull();
  expect(named(sheet(), "aria-labelledby")).toBe("Delete this deck? Harbour open day, 9 slides");
  expect(sheet()?.textContent?.match(/9 slides/g)).toHaveLength(1);
  expect(buttonIn(sheet(), "Delete")?.dataset.tone).toBe("danger");
  expect(document.activeElement).toBe(buttonIn(sheet(), "Cancel"));
  await settle();
  await press(buttonIn(sheet(), "Keep a copy"));
  expect(did).toEqual([{ id: "r", decision: "confirmed", alternative: true }]);
  await press(buttonIn(sheet(), "Cancel"));
  expect(did.at(-1)).toEqual({ id: "r", decision: "cancelled" });
});

test("the kit's confirm has the same foot in the hand, a name to type over it", async () => {
  const confirm = (more: Partial<Parameters<typeof ConfirmModal>[0]>) =>
    act(async () =>
      root.render(
        <ConfirmModal
          title="Delete Harbour?"
          body="9 slides"
          confirmLabel="Delete"
          destructive
          onConfirm={() => did.push("deleted")}
          onCancel={() => did.push("cancelled")}
          {...more}
        />,
      ),
    );
  await confirm({ typeToConfirm: "Harbour" });
  expect(sheet()?.textContent).toContain("9 slides");
  await press(buttonIn(sheet(), "Delete"));
  expect(did).toEqual([]);
  await typeInto(sheet()?.querySelector("input"), "Harbour");
  await settle();
  await press(buttonIn(sheet(), "Delete"));
  await press(buttonIn(sheet(), "Cancel"));
  expect(did).toEqual(["deleted", "cancelled"]);
});

test("the kit's confirm takes no yes for a moment after it comes in the hand: a double tap at Save replaces nothing", async () => {
  await act(async () =>
    root.render(
      <ConfirmModal
        title="Replace notes.md?"
        body="What it holds now is lost."
        confirmLabel="Replace"
        onConfirm={() => did.push("replaced")}
        onCancel={() => did.push("cancelled")}
      />,
    ),
  );
  await press(buttonIn(sheet(), "Replace"));
  expect(did).toEqual([]);
  // Letting go of it needs no moment.
  await press(buttonIn(sheet(), "Cancel"));
  await settle();
  await press(buttonIn(sheet(), "Replace"));
  expect(did).toEqual(["cancelled", "replaced"]);
});

test("what ✓ and ✕ do beyond yes and no is one line over the foot, and plain ones say nothing", async () => {
  const note = () => card()?.querySelector(".hand-card-note")?.textContent;
  const site = (id: string, more: Partial<ConfirmationRequest>) =>
    draw([request({ id, title: "Let Codex work on example.com?", ...more })]);
  await site("s1", { confirmLabel: "Allow for this task", declineLabel: "Not now" });
  expect(note()).toBe("✓ Allow for this task");
  await site("s2", { confirmLabel: "Allow once", declineLabel: "Block" });
  expect(note()).toBe("✕ Block");
  await site("s3", { confirmLabel: "Always allow", declineLabel: "Block" });
  expect(note()).toBe("✓ Always allow · ✕ Block");
  await site("s4", { confirmLabel: "Delete deck", declineLabel: "Cancel" });
  expect(note()).toBeUndefined();
  await draw([
    inThread("t1", "Fetch the page", {
      options: [
        { id: "yes", name: "Allow for this turn", kind: "allow_once" },
        { id: "no", name: "Always block example.com", kind: "reject_always" },
      ],
    }),
  ]);
  expect(note()).toBe("✓ Allow for this turn · ✕ Always block example.com");
  // An engine's own name for its yes is said, whatever it is.
  const options = [{ id: "yes", name: "Allow access to Downloads", kind: "allow_once" }] as const;
  await draw([inThread("t2", "Fetch the page", { options: [...options] })]);
  expect(note()).toBe("✓ Allow access to Downloads");
});

test("its other answers are rows where its name can't open the conversation itself", async () => {
  const rows = () =>
    [...(card()?.querySelectorAll(".hand-card-row") ?? [])].map((each) => each.textContent);
  await draw([inThread("t1", "Fix the date test")]);
  expect(rows()).toEqual([]);
  await draw([inThread("t1", "Fix the date test")], true, false, false);
  expect(rows()).toEqual(["Always allow pnpm test"]);
  // Its name still goes as near as it can.
  expect(buttonIn(card(), "Open Fix the date test")).not.toBeNull();
});

test("a card with no room for two lines of what is asked is tight, by the room it has as it stands, and whole again with more", async () => {
  /** What the card's thing would show of its 200 px, and what is typed in. */
  let shown = 0;
  const sized = (name: "clientHeight" | "scrollHeight", px: () => number) =>
    vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(function (this: HTMLElement) {
      return this.matches(".hand-card-thing") ? px() : 0;
    });
  const spies = [sized("clientHeight", () => shown), sized("scrollHeight", () => 200)];
  const field = document.body.appendChild(document.createElement("textarea"));
  onTestFinished(() => {
    field.remove();
    for (const spy of spies) spy.mockRestore();
  });
  field.focus();
  await draw([inThread("t1", "Fix the date test")]);
  const tight = () => card()?.parentElement?.hasAttribute("data-tight");
  expect(tight()).toBe(true);
  const foot = card()?.querySelector(".hand-card-foot");
  shown = 48;
  await act(async () => pageOf(900));
  expect(tight()).toBe(false);
  expect(card()?.querySelector(".hand-card-foot")).toBe(foot);
  // The next that asks is read anew.
  shown = 20;
  await draw([inThread("t2", "Back off on failure")]);
  expect(tight()).toBe(true);
  // They stop typing: the page has the room.
  await act(async () => field.blur());
  await settle();
  expect(tight()).toBe(false);
});

test("a card keeps over the bar the person types in, under a field further up, and back once they stop", async () => {
  const page = { height: 800, foot: 800, top: 0 };
  expect(besideField({ top: 720, bottom: 800 }, page, true)).toEqual({ lift: 88, most: 704 });
  expect(besideField({ top: 100, bottom: 140 }, page, false)).toEqual({ lift: 0, most: 644 });
  // The keyboard's room is none of the page's: over the bar still, and over a
  // field in the middle, with no room left under it.
  const typing = { height: 800, foot: 500, top: 0 };
  expect(besideField({ top: 376, bottom: 500 }, typing, true)).toEqual({ lift: 432, most: 360 });
  expect(besideField({ top: 300, bottom: 340 }, typing, false)).toEqual({ lift: 508, most: 284 });
  // Lifted, it ends under the system's bar.
  const island = { height: 874, foot: 538, top: 62 };
  expect(besideField({ top: 418, bottom: 538 }, island, true)).toEqual({ lift: 464, most: 340 });
  const dock = document.body.appendChild(document.createElement("div"));
  onTestFinished(() => dock.remove());
  dock.className = "conversation-dock";
  dock.append(document.createElement("textarea"));
  dock.getBoundingClientRect = () => ({ top: 700, bottom: 768 }) as DOMRect;
  const field = dock.querySelector("textarea");
  field?.focus();
  await draw([inThread("t1", "Fix the date test")]);
  // It comes without the focus, over what they type in.
  expect(document.activeElement).toBe(field);
  const lift = () => card()?.parentElement?.style.getPropertyValue("--card-lift");
  expect(lift()).toBe("108px");
  // The page scrolled, its field is elsewhere.
  dock.getBoundingClientRect = () => ({ top: 600, bottom: 668 }) as DOMRect;
  dock.dispatchEvent(new Event("scroll"));
  expect(lift()).toBe("208px");
  await act(async () => field?.blur());
  await settle();
  expect(lift()).toBe("");
});

test("a press on Send ends before the card comes down over it, and what moved takes no press at once", async () => {
  const box = document.body.appendChild(document.createElement("textarea"));
  const send = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => [box, send].forEach((each) => void each.remove()));
  box.getBoundingClientRect = () => new DOMRect(0, 600, 360, 60);
  box.focus();
  await draw([inThread("t1", "Fix the date test")]);
  await settle();
  const layer = card()?.parentElement;
  const lift = () => layer?.style.getPropertyValue("--card-lift");
  expect([lift(), layer?.hasAttribute("data-settling")]).toEqual(["208px", false]);
  // The press takes the focus; its click is still to come.
  await act(async () => send.focus());
  expect(lift()).toBe("208px");
  await act(async () => void vi.advanceTimersByTime(1));
  expect([lift(), layer?.hasAttribute("data-settling")]).toEqual(["", true]);
  await act(async () => void vi.advanceTimersByTime(SECOND_TAP_MS));
  expect(layer?.hasAttribute("data-settling")).toBe(false);
});

test("a keyboard that takes the page's height leaves the card over the field, whatever the window says of its own", async () => {
  const field = document.body.appendChild(document.createElement("textarea"));
  onTestFinished(() => field.remove());
  // An iPhone's window is as tall as before for a moment more.
  vi.stubGlobal("innerHeight", 874);
  tall = 874;
  field.getBoundingClientRect = () => new DOMRect(0, 660, 402, 50);
  field.focus();
  await draw([inThread("t1", "Fix the date test")]);
  const lift = () => card()?.parentElement?.style.getPropertyValue("--card-lift");
  expect(lift()).toBe("222px");
  field.getBoundingClientRect = () => new DOMRect(0, 430, 402, 50);
  await act(async () => pageOf(538));
  expect(lift()).toBe("116px");
});

test("over a message box that is no bar's the card keeps off the whole box, not its words alone", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  onTestFinished(() => box.remove());
  box.className = "conversation-composer";
  box.getBoundingClientRect = () => new DOMRect(0, 640, 360, 110);
  const words = box.appendChild(document.createElement("textarea"));
  words.getBoundingClientRect = () => new DOMRect(0, 651, 360, 50);
  words.focus();
  await draw([inThread("t1", "Fix the date test")]);
  expect(card()?.parentElement?.style.getPropertyValue("--card-lift")).toBe("168px");
});

test("a card that the keyboard's going takes along takes no press at once, as far over its field as before", async () => {
  const field = document.body.appendChild(document.createElement("textarea"));
  onTestFinished(() => field.remove());
  // On its side, under a keyboard that takes the page's height.
  tall = 200;
  field.getBoundingClientRect = () => new DOMRect(0, 108, 800, 92);
  field.focus();
  await draw([inThread("t1", "Fix the date test")]);
  await settle();
  const layer = card()?.parentElement;
  const now = () => [
    layer?.style.getPropertyValue("--card-lift"),
    layer?.hasAttribute("data-settling"),
  ];
  expect(now()).toEqual(["100px", false]);
  // The keyboard goes, and the field keeps the focus.
  field.getBoundingClientRect = () => new DOMRect(0, 298, 800, 92);
  await act(async () => pageOf(390));
  expect(now()).toEqual(["100px", true]);
  await act(async () => void vi.advanceTimersByTime(SECOND_TAP_MS));
  expect(now()).toEqual(["100px", false]);
});

test("why the person declines and a note stay typed over a form drawn again in the hand", async () => {
  const conversation = { kind: "matter" } as const;
  const panel = (key: string) => (
    <div key={key}>
      <ApprovalPending
        approval={approval()}
        step={undefined}
        whose={undefined}
        count={1}
        armed
        answer={async () => true}
        folder={undefined}
        conversation={conversation}
      />
    </div>
  );
  await act(async () => root.render(panel("one")));
  await press(buttonIn(document.body, "More choices"));
  await press(
    [...document.querySelectorAll('.matter-sheets [role="menuitem"]')].find(
      (each) => each.textContent === "Decline and say why…",
    ),
  );
  const reason = () => document.querySelector<HTMLInputElement>(".conversation-decline-field");
  await typeInto(reason(), "Open a pull request instead");
  await act(async () => root.render(panel("two")));
  expect(reason()?.value).toBe("Open a pull request instead");
  // It raises no keyboard the person didn't ask for.
  expect(document.activeElement).not.toBe(reason());
});

const news = () => document.querySelector<HTMLElement>(".hand-card[data-line]");

test("news is one line: a press opens it, Dismiss puts it away, and it leaves by itself", async () => {
  await act(async () =>
    root.render(
      <NotificationCard
        label="Notes: Checklist finished"
        title="Checklist finished"
        who="Notes"
        about="Every step is ticked."
        onOpen={() => did.push("open")}
        onDismiss={() => did.push("dismissed")}
        onGone={() => did.push("gone")}
      />,
    ),
  );
  expect(news()?.getAttribute("role")).toBe("status");
  expect(news()?.textContent).toContain("Checklist finishedNotes · Every step is ticked.");
  // As it comes, a second tap meant for what stood there is none of its own.
  expect(news()?.hasAttribute("data-settling")).toBe(true);
  await act(async () => void vi.advanceTimersByTime(800));
  expect(news()?.hasAttribute("data-settling")).toBe(false);
  await press(buttonIn(news(), "Open Checklist finished"));
  await press(buttonIn(news(), "Dismiss"));
  // Its six seconds are from when it came.
  await act(async () => void vi.advanceTimersByTime(5_100));
  expect(did).toEqual(["open", "dismissed"]);
  await act(async () => void vi.advanceTimersByTime(200));
  expect(did).toEqual(["open", "dismissed", "gone"]);
});

test("a turn that ended is under its conversation's name", async () => {
  await act(async () =>
    root.render(
      <NotificationCard
        kind="finished"
        label="Code: There are 48,213 photos"
        title="Code"
        name="Count the photos"
        about="There are 48,213 photos"
        onDismiss={() => {}}
        onGone={() => {}}
      />,
    ),
  );
  expect(news()?.textContent).toContain("Count the photosThere are 48,213 photos");
});

const failure = (id: string, title: string, more: Partial<QuarkInstallFailure> = {}) =>
  ({
    id,
    quark: id,
    title,
    kind: "install",
    by: "agent",
    source: { kind: "folder", path: `/quarks/${id}` },
    reason: "No connection to GitHub",
    problem: { message: "offline" },
    ...more,
  }) as QuarkInstallFailure;
const installs = (value: Partial<UnwatchedInstalls>) =>
  act(async () =>
    root.render(
      <InstallCard
        installs={{
          pass: false,
          tools: false,
          building: [],
          waiting: 0,
          failed: [],
          updatable: [],
          ...value,
        }}
        onCancel={(id) => did.push(["cancel", id])}
        onAskToFix={(failed) => did.push(["fix", failed.id])}
        onUpdate={(ids) => did.push(["update", ids])}
        openOf={(failed) => () => did.push(["open", failed.id])}
        onDismiss={(ids) => did.push(["dismiss", ids])}
        onGone={() => did.push("gone")}
      />,
    ),
  );

test("installing says what it does, with ✕ while it can stop; failed stays, its one act the circle", async () => {
  const building = [
    { id: "b", quark: "s", title: "Screens", kind: "install", by: "agent", step: "building" },
  ] as UnwatchedInstalls["building"];
  await installs({ building });
  expect(news()?.textContent).toContain("Installing ScreensSetting it up…");
  await press(buttonIn(news(), "Cancel Screens"));
  await installs({ failed: [failure("draw", "Draw")] });
  await act(async () => void vi.advanceTimersByTime(20_000));
  expect(news()?.textContent).toContain("Draw didn't installNo connection to GitHub");
  await press(buttonIn(news(), "Ask Matter to fix Draw"));
  await press(buttonIn(news(), "Open Draw didn't install"));
  await installs({
    failed: [failure("draw", "Draw", { kind: "rebuild" })],
    updatable: ["draw"],
  });
  await press(buttonIn(news(), "Update Draw"));
  await installs({ failed: [failure("draw", "Draw"), failure("notes", "Notes")] });
  expect(news()?.textContent).toContain("2 quarks didn't installDraw, Notes");
  // One still under way is said beside them.
  await installs({ building, failed: [failure("draw", "Draw"), failure("notes", "Notes")] });
  expect(news()?.textContent).toContain("Draw, Notes. Screens is still installing.");
  await press(buttonIn(news(), "Open 2 quarks didn't install"));
  const listed = () => document.querySelector(".matter-sheets:not([data-leaving]) .matter-sheet");
  expect(listed()?.textContent).toContain("NotesNo connection to GitHub.");
  // Back and Escape are the sheet's, not the page's under it.
  await act(async () => void expect(dismissTop(null)).toBe("closed"));
  expect(listed()).toBeNull();
  await press(buttonIn(news(), "Open 2 quarks didn't install"));
  // It goes as its act starts: what that opens isn't under it.
  await press(buttonIn(listed(), "Ask Matter to fix Notes"));
  expect(listed()).toBeNull();
  await press(buttonIn(news(), "Dismiss"));
  expect(did).toEqual([
    ["cancel", "b"],
    ["fix", "draw"],
    ["open", "draw"],
    ["update", ["draw"]],
    ["fix", "notes"],
    ["dismiss", ["draw", "notes"]],
  ]);
});
