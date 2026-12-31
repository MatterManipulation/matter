// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { InstallCard, type UnwatchedInstalls } from "../src/renderer/InstallCard.tsx";
import { MarkCardHead } from "../src/renderer/MarkCardHead.tsx";
import { markSeat, seatOf } from "../src/renderer/mark-seat.ts";
import { leaveToMark } from "../src/renderer/motion.ts";
import { NotificationCard } from "../src/renderer/NotificationCard.tsx";
import type { QuarkInstallFailure } from "../src/sdk/desktop.ts";
import { ApprovalPending, ApprovalTitle } from "../src/ui/conversation/ApprovalCard.tsx";
import { QuestionForm } from "../src/ui/conversation/QuestionForm.tsx";
import { questionCardTitle } from "../src/ui/conversation/question-card-title.ts";
import type { ConversationApproval, ConversationQuestion } from "../src/ui/conversation/types.ts";
import { buttonIn, press } from "./page-controls.ts";
import { container, root, rootPerTest } from "./page-root.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => vi.useRealTimers());
rootPerTest();

const card = () => document.querySelector<HTMLElement>(".mark-card");
const draw = (node: React.ReactNode) => act(async () => root.render(node));
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

test("news leaves by itself after a few seconds, but not while the pointer or the focus is on it, and × dismisses it", async () => {
  const did: string[] = [];
  await draw(
    <NotificationCard
      label="Notes: Checklist finished"
      title="Checklist finished"
      who="Notes"
      about="Every step is ticked."
      onOpen={() => did.push("open")}
      onDismiss={() => did.push("dismissed")}
      onGone={() => did.push("gone")}
    />,
  );
  expect(card()?.querySelector("h2")?.textContent).toBe("Checklist finished");
  expect(card()?.textContent).toContain("Notes· Every step is ticked.");
  await wait(5_000);
  await act(async () => buttonIn(card(), "Open")?.focus());
  await wait(20_000);
  expect(did).toEqual([]);
  await act(async () => buttonIn(card(), "Open")?.blur());
  await wait(5_900);
  expect(did).toEqual([]);
  await wait(200);
  expect(did).toEqual(["gone"]);
  await press(buttonIn(card(), "Open"));
  await press(buttonIn(card(), "Dismiss"));
  expect(did).toEqual(["gone", "open", "dismissed"]);
});

const failure = (id: string, title: string, more: Partial<QuarkInstallFailure> = {}) =>
  ({
    id,
    quark: id,
    title,
    kind: "install",
    by: "agent",
    source: { kind: "folder", path: `/quarks/${id}` },
    reason: "One of its packages is missing",
    problem: { message: "missing" },
    ...more,
  }) as QuarkInstallFailure;
const NONE: UnwatchedInstalls = {
  pass: false,
  tools: false,
  building: [],
  waiting: 0,
  failed: [],
  updatable: [],
};
const planner: UnwatchedInstalls["building"][number] = {
  id: "b1",
  quark: "planner",
  title: "Garden planner",
  kind: "install",
  by: "agent",
  step: "building",
};
const installs = (value: Partial<UnwatchedInstalls>, did: unknown[]) => (
  <InstallCard
    installs={{ ...NONE, ...value }}
    onCancel={(id) => did.push(["cancel", id])}
    onAskToFix={(failed) => did.push(["fix", failed.id])}
    onUpdate={(ids) => did.push(["update", ids])}
    openOf={(failed) =>
      failed.id === "elsewhere" ? undefined : () => void did.push(["open", failed.id])
    }
    onDismiss={(ids) => did.push(["dismiss", ids])}
    onGone={() => did.push("gone")}
  />
);

test("an install that failed stays, says what it means, and offers Matter's agent; × dismisses it", async () => {
  const did: unknown[] = [];
  await draw(installs({ failed: [failure("recipes", "Recipes")], building: [planner] }, did));
  expect(card()?.querySelector("h2")?.textContent).toBe("Recipes couldn't be set up");
  expect(card()?.textContent).toContain(
    "One of its packages is missing. Garden planner is still installing.",
  );
  await wait(20_000);
  expect(did).toEqual([]);
  await press(buttonIn(card(), "Ask Matter to fix Recipes"));
  await press(buttonIn(card(), "Open"));
  await press(buttonIn(card(), "Dismiss"));
  expect(did).toEqual([
    ["fix", "recipes"],
    ["open", "recipes"],
    ["dismiss", ["recipes"]],
  ]);
});

test("a failed install with no window of its own here offers no Open", async () => {
  await draw(installs({ failed: [failure("elsewhere", "Recipes · studio")] }, []));
  expect(buttonIn(card(), "Open")).toBeNull();
  expect(buttonIn(card(), "Dismiss")).not.toBeNull();
});

test("several installs that failed are one card with a row each, their updates taken together", async () => {
  const did: unknown[] = [];
  await draw(
    installs(
      {
        failed: [
          failure("recipes", "Recipes", { kind: "rebuild" }),
          failure("notes", "Notes", { kind: "rebuild" }),
        ],
        updatable: ["recipes", "notes"],
      },
      did,
    ),
  );
  expect(card()?.querySelector("h2")?.textContent).toBe(
    "2 quarks couldn't be made ready for this Matter",
  );
  expect(card()?.querySelectorAll("li")).toHaveLength(2);
  expect(buttonIn(card(), "Open")).toBeNull();
  await press(buttonIn(card(), "Update Notes"));
  await press(buttonIn(card(), "Update all"));
  await press(buttonIn(card(), "Dismiss"));
  expect(did).toEqual([
    ["update", ["notes"]],
    ["update", ["recipes", "notes"]],
    ["dismiss", ["recipes", "notes"]],
  ]);
});

test("installs under way are one line of news: a lone one can be cancelled, and it leaves by itself", async () => {
  const did: unknown[] = [];
  await draw(installs({ building: [planner] }, did));
  expect(card()?.textContent).toContain("Garden plannerSetting it up…");
  await press(buttonIn(card(), "Cancel Garden planner"));
  await wait(6_100);
  expect(did).toEqual([["cancel", "b1"], "gone"]);
  await draw(installs({ building: [planner], waiting: 2 }, did));
  expect(card()?.querySelector("h2")?.textContent).toBe("Installing 3 quarks");
  expect(buttonIn(card(), "Cancel Garden planner")).toBeNull();
});

test("the mark goes to the card that keeps a place for it, and home as the last one leaves", async () => {
  const Card = ({ id }: { id: string }) => (
    <section id={id} data-matter-overlay="">
      <MarkCardHead title={id} />
    </section>
  );
  const seatIn = (id: string) => seatOf(document.getElementById(id) as HTMLElement);
  await draw(<Card key="a" id="a" />);
  expect(markSeat.get()).toBe(seatIn("a"));
  // One after the other: the page draws with the mark already in the next one.
  const drawn: (HTMLElement | null)[] = [];
  const stop = markSeat.subscribe(() => queueMicrotask(() => drawn.push(markSeat.get())));
  await draw(<Card key="b" id="b" />);
  expect(drawn).not.toEqual([]);
  expect(new Set(drawn)).toEqual(new Set([seatIn("b")]));
  expect(document.documentElement.style.getPropertyValue("--mark-card-height")).not.toBe("");
  await draw(null);
  expect(markSeat.get()).toBeNull();
  expect(document.documentElement.style.getPropertyValue("--mark-card-height")).toBe("");
  stop();
});

test("a card with nothing to animate goes at once", () => {
  const did: string[] = [];
  leaveToMark(null, () => did.push("gone"));
  expect(did).toEqual(["gone"]);
});

test("a question's card taken away as it is answered fades where it was, taking no press; put away, or another in its place, nothing is left to fade", async () => {
  const ended: (() => void)[] = [];
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  Element.prototype.animate = () =>
    ({
      finished: new Promise<void>((done) => ended.push(done)),
      cancel() {},
      finish() {},
    }) as never;
  onTestFinished(() => {
    delete (Element.prototype as { animate?: unknown }).animate;
    vi.unstubAllGlobals();
  });
  const Card = ({ id, asks = true }: { id: string; asks?: boolean }) => (
    <section id={id} className="mark-card" data-matter-overlay="">
      <MarkCardHead title={id} asks={asks} />
    </section>
  );
  const cards = () => [...document.querySelectorAll<HTMLElement>(".mark-card")];
  await draw(<Card id="a" />);
  await draw(null);
  // What is left is a picture of it: no card to a dialog, the mark or a screen reader.
  expect(
    cards().map(({ textContent, inert, ariaHidden }) => [textContent, inert, ariaHidden]),
  ).toEqual([["a", true, "true"]]);
  expect(document.querySelector("[data-matter-overlay], [data-mark-seat], #a")).toBeNull();
  expect(markSeat.get()).toBeNull();
  await act(async () => ended.at(-1)?.());
  expect(cards()).toEqual([]);

  // Another card in its place: that one alone.
  await draw(<Card key="b" id="b" />);
  await draw(<Card key="c" id="c" />);
  expect(cards().map(({ id }) => id)).toEqual(["c"]);
  // Put away, it has faded by itself.
  leaveToMark(cards()[0] ?? null, () => root.render(null));
  await act(async () => ended.at(-1)?.());
  expect(cards()).toEqual([]);
  // News leaves by itself, or for what replaces it.
  await draw(<Card id="d" asks={false} />);
  await draw(null);
  expect(cards()).toEqual([]);
});

test("the picture an answered card leaves keeps nothing that was typed and is no dialog; a card leaving takes no second press", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const ended: (() => void)[] = [];
  Element.prototype.animate = () =>
    ({
      finished: new Promise<void>((done) => ended.push(done)),
      cancel() {},
      finish() {},
    }) as never;
  onTestFinished(() => {
    delete (Element.prototype as { animate?: unknown }).animate;
    vi.unstubAllGlobals();
  });
  await draw(
    <section className="mark-card" role="dialog" aria-modal="true" data-matter-overlay="">
      <MarkCardHead title="Sign in?" asks />
      <input type="password" defaultValue="hunter22" />
      <textarea defaultValue="not this one" />
    </section>,
  );
  await draw(null);
  const picture = card();
  expect(picture?.textContent).toContain("Sign in?");
  expect(picture?.outerHTML).not.toMatch(/hunter22|not this one|aria-modal|role="dialog"/);
  expect(picture?.querySelector("input")?.value).toBe("");
  expect(picture?.querySelector("textarea")?.value).toBe("");
  await act(async () => ended.at(-1)?.());

  const Card = () => (
    <section className="mark-card" data-matter-overlay="">
      <MarkCardHead title="Run this command?" asks />
    </section>
  );
  await draw(<Card />);
  const gone = vi.fn();
  leaveToMark(card(), gone);
  leaveToMark(card(), gone);
  await act(async () => {
    for (const end of ended) end();
  });
  expect(gone).toHaveBeenCalledOnce();
});

const approval = {
  id: "a1",
  title: "Run a command",
  toolKind: "execute",
  input: "one\ntwo\nthree",
  options: [
    { id: "yes", name: "Allow once", kind: "allow_once" },
    { id: "no", name: "Decline", kind: "reject_once" },
  ],
  askedAt: 1,
} as unknown as ConversationApproval;

test("an approval under a card's title doesn't say its title again, and keeps declining with a reason behind …", async () => {
  const answered: unknown[] = [];
  await draw(
    <>
      <h2 id="title">Run this command?</h2>
      <ApprovalPending
        approval={approval}
        step={undefined}
        whose={undefined}
        count={1}
        armed
        answer={async (option, note) => answered.push([option, note]) > 0}
        folder={undefined}
        titledBy="title"
      />
    </>,
  );
  expect(container.querySelector("header")).toBeNull();
  expect(container.querySelector("pre")?.textContent).toBe("one\ntwo\nthree");
  const allow = container.querySelector<HTMLButtonElement>('button[data-variant="primary"]');
  const named = allow?.getAttribute("aria-labelledby")?.split(" ") ?? [];
  expect(named.map((id) => document.getElementById(id)?.textContent).join(" ")).toBe(
    "Allow Run this command?",
  );
  await press(buttonIn(container, "More choices"));
  await press(
    [...container.querySelectorAll('[role="menuitem"]')].find((each) =>
      each.textContent?.includes("say why"),
    ),
  );
  expect(container.querySelector("input")).not.toBeNull();
  expect(answered).toEqual([]);
});

/** An approval as its card draws it, away from its conversation. */
const carded = (more: Partial<ConversationApproval>, answered: unknown[] = []) => (
  <>
    <h2 id="title">
      <ApprovalTitle approval={{ ...approval, ...more }} />
    </h2>
    <ApprovalPending
      key={JSON.stringify(more)}
      approval={{ ...approval, ...more }}
      step={undefined}
      whose={undefined}
      count={1}
      armed
      answer={async (option) => answered.push(option) > 0}
      folder={undefined}
      titledBy="title"
    />
  </>
);

test("a card shows what the call takes, not only that it takes something, and how far an allow goes", async () => {
  const input = '{"quark":"board","operation":"remove-list","input":{"id":"7"}}';
  await draw(
    carded({
      title: "Call a quark's operation",
      toolKind: "other",
      mcp: { server: "matter", tool: "matter_quark_call" },
      input,
    }),
  );
  expect(container.querySelector("pre")?.textContent).toBe(input);
  expect(buttonIn(container, "Details")).toBeNull();
  // Codex's own words for why, then each thing it would be let do.
  await draw(
    carded({
      title: "Read the docs",
      toolKind: undefined,
      input: "Network access\nWrite /home/ada",
      options: [
        { id: "turn", name: "Allow for this turn", kind: "allow_once" },
        { id: "deny", name: "Decline", kind: "reject_once" },
      ],
    }),
  );
  expect(container.querySelector("pre")?.textContent).toBe("Network access\nWrite /home/ada");
  expect(buttonIn(container, "Allow")).toBeNull();
  expect(buttonIn(container, "Allow for this turn")).not.toBeNull();
});

test("an approval no single key may allow takes no Enter behind … either", async () => {
  const answered: unknown[] = [];
  await draw(
    carded(
      {
        defaultToNo: true,
        options: [
          { id: "yes", name: "Allow once", kind: "allow_once" },
          { id: "always", name: "Always allow it", kind: "allow_always" },
          { id: "no", name: "Decline", kind: "reject_once" },
        ],
      },
      answered,
    ),
  );
  await press(buttonIn(container, "More choices"));
  const enter = (name: string) => {
    const pressed = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    [...container.querySelectorAll('[role="menuitem"]')]
      .find((each) => each.textContent?.includes(name))
      ?.dispatchEvent(pressed);
    return pressed.defaultPrevented;
  };
  expect(enter("Always allow it")).toBe(true);
  expect(enter("say why")).toBe(false);
  expect(answered).toEqual([]);
});

const question = (more: Partial<ConversationQuestion>) =>
  ({
    id: "q1",
    askedAt: 1,
    fields: [{ key: "name", kind: "text", title: "Name", required: true }],
    ...more,
  }) as unknown as ConversationQuestion;

test("a question's title is its own words where they are one short line, and the form under it says the rest", async () => {
  const short = question({ message: "Name the release" });
  expect(questionCardTitle(short)).toEqual({ title: "Name the release", whole: true });
  expect(questionCardTitle(question({ message: "Two\nlines" }))).toEqual({
    title: "A question",
    whole: false,
  });
  expect(questionCardTitle(question({ message: "x".repeat(200) })).whole).toBe(false);
  expect(questionCardTitle(question({ fields: [...short.fields, ...short.fields] })).title).toBe(
    "2 questions",
  );
  const replies: unknown[] = [];
  const form = (asked: ConversationQuestion) => (
    <>
      <h2 id="title">{questionCardTitle(asked).title}</h2>
      <QuestionForm
        key={asked.message}
        question={asked}
        titledBy="title"
        reply={async (reply) => replies.push(reply) > 0}
      />
    </>
  );
  await draw(form(short));
  expect(container.textContent?.match(/Name the release/g)).toHaveLength(1);
  expect(buttonIn(container, "Send")?.disabled).toBe(true);
  await press(buttonIn(container, "Decline"));
  expect(replies).toEqual([{ action: "decline" }]);
  // What a title can't hold is whole in the form.
  await draw(form(question({ message: "Two\nlines" })));
  expect(container.querySelector(".question-message")?.textContent).toBe("Two\nlines");
});
