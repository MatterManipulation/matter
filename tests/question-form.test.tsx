// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { QuestionField } from "../src/sdk/agent-questions.ts";
import type { AnswerBox, AnswerSlot } from "../src/ui/conversation/answer-box.ts";
import {
  PRESS_BEAT_MS,
  QuestionForm,
  type QuestionReply,
} from "../src/ui/conversation/QuestionForm.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  container = document.createElement("div");
  container.className = "conversation";
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const quark: QuestionField = {
  key: "q0",
  title: "Quark",
  description: "Which quark? Three built around a week of writing code.",
  required: true,
  kind: "choice",
  options: [
    { value: "shipped", title: "Shipped This Week", description: "Your commits as a changelog." },
    { value: "queue", title: "Review Queue", description: "The diffs waiting on you." },
    { value: "flaky", title: "Flaky Tests" },
  ],
  own: true,
};
const platforms: QuestionField = {
  key: "q1",
  title: "Which platforms?",
  required: true,
  kind: "choices",
  options: [
    { value: "mac", title: "macOS" },
    { value: "linux", title: "Linux" },
  ],
  own: true,
};
const { own: _own, ...closed } = quark;
const quarkClosed = closed as QuestionField;

/** A message box as a conversation lends it: what the card offers it, and
 * where the keys went. */
function lentBox(answers = true) {
  const box = {
    slot: undefined as AnswerSlot | undefined,
    focused: 0,
    port: {} as AnswerBox,
  };
  box.port = {
    answers,
    offer: (slot) => {
      box.slot = slot;
    },
    focus: () => {
      box.focused += 1;
    },
  };
  return box;
}

/** Each card drawn is a new one. */
let drawn = 0;

/** Draws the card and keeps each reply it sends; `reaches` false is a reply
 * that didn't reach the agent, and "never" one still on its way. */
async function draw(
  fields: QuestionField[],
  {
    armed = true,
    reaches = true as boolean | "never",
    message = undefined as string | undefined,
    box = undefined as AnswerBox | undefined,
    settled = false,
    takesFocus = false,
    whose = undefined as string | undefined,
    count = 1,
  } = {},
) {
  const sent: QuestionReply[] = [];
  drawn += 1;
  await act(async () =>
    root.render(
      <QuestionForm
        key={drawn}
        question={{ id: "q", askedAt: 1, fields, ...(message ? { message } : {}) }}
        armed={armed}
        box={box}
        settled={settled}
        takesFocus={takesFocus}
        whose={whose}
        count={count}
        reply={(reply) => {
          sent.push(reply);
          return reaches === "never" ? new Promise<boolean>(() => {}) : Promise.resolve(reaches);
        }}
      />,
    ),
  );
  return sent;
}
const buttons = () => [...container.querySelectorAll("button")];
const named = (element: Element) => element.getAttribute("aria-label") ?? element.textContent ?? "";
const button = (name: string) => {
  const found = buttons().find((each) => named(each) === name);
  if (!found) throw new Error(`No button ${name}`);
  return found;
};
const has = (name: string) => buttons().some((each) => named(each) === name);
/** An option's row, by the name it starts with. */
const option = (title: string) => {
  const found = buttons().find((each) => each.textContent?.startsWith(title));
  if (!found) throw new Error(`No option ${title}`);
  return found;
};
const rows = () => [...container.querySelectorAll<HTMLButtonElement>("[aria-pressed]")];
const pressed = () =>
  rows()
    .filter((each) => each.getAttribute("aria-pressed") === "true")
    .map((each) => each.querySelector(".question-row-name")?.textContent);
const click = (element: HTMLElement) => act(async () => element.click());
const beat = () => act(async () => vi.advanceTimersByTime(PRESS_BEAT_MS));
/** A key pressed where the focus is, as a keyboard sends it. */
const key = (name: string, at: Element | null = document.activeElement) =>
  act(async () => {
    at?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });
const field = (label: string) => {
  const found = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!found) throw new Error(`No field ${label}`);
  return found;
};
const type = (input: HTMLInputElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("a question reads as its short name over its words, each option a row with its name, what it means and its key, and × declines", async () => {
  const box = lentBox();
  await draw([quark], { box: box.port });
  const text = container.textContent ?? "";
  expect(text.indexOf("Quark")).toBe(0);
  expect(text).toContain(quark.description);
  expect(rows().map((each) => each.textContent)).toEqual([
    "Shipped This WeekYour commits as a changelog.1",
    "Review QueueThe diffs waiting on you.2",
    "Flaky Tests3",
  ]);
  // The person's own words go in the message box under it: none in the card.
  expect(container.querySelectorAll("input")).toHaveLength(0);
  expect(has("Send")).toBe(false);
  expect(has("Decline")).toBe(true);
  // The rows are named by the question they answer.
  const group = container.querySelector("fieldset");
  expect(document.getElementById(group?.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(
    "Quark",
  );
});

test("a question with no short name says its words once, on the head's one row with who asks, how many wait and ×", async () => {
  await draw([{ ...quarkClosed, title: "Which quark?", description: undefined } as QuestionField], {
    whose: "Ask colour",
    count: 2,
  });
  expect(container.textContent?.split("Which quark?")).toHaveLength(2);
  const head = container.querySelector(".question-head");
  expect(head?.textContent).toBe("Which quark?Ask colour1 of 2");
  expect(head?.contains(button("Decline"))).toBe(true);
  // Its rows are still named by it.
  const group = container.querySelector("fieldset");
  expect(document.getElementById(group?.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(
    "Which quark?",
  );
  // Folded, the head still says it, on its one line.
  await click(container.querySelector<HTMLButtonElement>("[aria-expanded]") as HTMLButtonElement);
  expect(head?.textContent).toBe("Which quark?Ask colour1 of 2");
  expect(rows()).toHaveLength(0);
});

test("an MCP form's own words lead its field, which is named by its title", async () => {
  await draw([{ key: "name", title: "Name", required: true, kind: "text" }], {
    message: "What should the quark be called?",
  });
  expect(container.textContent).toContain("What should the quark be called?");
  expect(field("Name")).toBeDefined();
});

test("where a question asks one single choice, a press answers it after a beat, and nothing else answers while it goes", async () => {
  const sent = await draw([quark], { reaches: "never" });
  await click(option("Review Queue"));
  expect(pressed()).toEqual(["Review Queue"]);
  expect(sent).toEqual([]);
  await beat();
  expect(sent).toEqual([{ action: "accept", content: { q0: "queue" } }]);
  expect(option("Review Queue").getAttribute("aria-busy")).toBe("true");
  await click(option("Flaky Tests"));
  await beat();
  await click(button("Decline"));
  expect(sent).toHaveLength(1);
});

test("two presses within the beat send the last one, once", async () => {
  const sent = await draw([quark], { reaches: "never" });
  await click(option("Review Queue"));
  await click(option("Flaky Tests"));
  await beat();
  await beat();
  expect(sent).toEqual([{ action: "accept", content: { q0: "flaky" } }]);
});

test("a number answers while the focus is in the card, never while the person types", async () => {
  const sent = await draw([quark]);
  await act(async () => option("Shipped This Week").focus());
  await key("3");
  await beat();
  expect(sent).toEqual([{ action: "accept", content: { q0: "flaky" } }]);

  const typing = await draw([
    quarkClosed,
    { key: "name", title: "Name", required: true, kind: "text" },
  ]);
  await act(async () => field("Name").focus());
  await key("2");
  await beat();
  expect(typing).toEqual([]);
  expect(pressed()).toEqual([]);
});

test("the arrows move between rows and the focus stays in the card", async () => {
  await draw([quark]);
  await act(async () => option("Shipped This Week").focus());
  await key("ArrowDown");
  expect(document.activeElement).toBe(option("Review Queue"));
  await key("ArrowDown");
  await key("ArrowDown");
  expect(document.activeElement).toBe(option("Flaky Tests"));
  await key("ArrowUp");
  expect(document.activeElement).toBe(option("Review Queue"));
});

/** The pointer moved from one element onto another, as a mouse does. */
const pointTo = (to: Element, from: Element | null = null) =>
  act(async () => {
    to.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, relatedTarget: from }));
    to.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: from }));
  });

test("while the keys are in the card, the option under the pointer is the one they are on: never two marked", async () => {
  await draw([quark]);
  await act(async () => option("Shipped This Week").focus());
  await pointTo(option("Review Queue"), document.body);
  expect(document.activeElement).toBe(option("Review Queue"));
  await key("ArrowDown");
  expect(document.activeElement).toBe(option("Flaky Tests"));

  // With the keys elsewhere (the message box), pointing takes nothing from it.
  const box = document.createElement("textarea");
  document.body.append(box);
  box.focus();
  await pointTo(option("Shipped This Week"), document.body);
  expect(document.activeElement).toBe(box);
  box.remove();
});

test("Escape declines where the card has the focus, and not from a field being typed in", async () => {
  const sent = await draw([quark, { key: "name", title: "Name", required: true, kind: "text" }]);
  await act(async () => option("Flaky Tests").focus());
  await key("Escape");
  expect(sent).toEqual([{ action: "decline" }]);

  const typing = await draw([{ key: "name", title: "Name", required: true, kind: "text" }]);
  await act(async () => field("Name").focus());
  await key("Escape");
  expect(typing).toEqual([]);
});

test("a card that just appeared holds its rows, its keys, × and Enter, so a press meant for what was there answers nothing", async () => {
  const sent = await draw([quark], { armed: false });
  await click(option("Review Queue"));
  await act(async () => option("Shipped This Week").focus());
  await key("1");
  await key("Escape");
  await beat();
  await click(button("Decline"));
  expect(sent).toEqual([]);
  expect(pressed()).toEqual([]);
});

test("with the message box lent, the person's own words are typed there: they answer the question in place of a pick, and Enter there sends them", async () => {
  const box = lentBox();
  const sent = await draw([quark], { box: box.port });
  expect(box.slot?.words).toBe("");
  await act(async () => box.slot?.write("A reading list"));
  expect(box.slot?.words).toBe("A reading list");
  await act(async () => box.slot?.send());
  expect(sent).toEqual([{ action: "accept", content: { q0: { own: "A reading list" } } }]);
});

test("a letter typed while the card has the focus starts the person's own words in the box", async () => {
  const box = lentBox();
  await draw([quark], { box: box.port });
  await act(async () => option("Review Queue").focus());
  await key("a");
  expect(box.focused).toBe(1);
  // A question that takes no words of the person's own offers the box none.
  const closedBox = lentBox();
  await draw([quarkClosed], { box: closedBox.port });
  await act(async () => option("Review Queue").focus());
  await key("a");
  expect(closedBox.focused).toBe(0);
  expect(closedBox.slot).toBeUndefined();
});

test("arriving with the message box empty, the focus goes to the first option; with words in it, it stays there", async () => {
  await draw([quark], { box: lentBox().port, takesFocus: true });
  expect(document.activeElement).toBe(option("Shipped This Week"));
  await act(async () => root.render(null));

  const message = document.createElement("textarea");
  container.before(message);
  message.focus();
  await draw([quark], { box: lentBox(false).port, takesFocus: true });
  expect(document.activeElement).toBe(message);
  message.remove();
});

test("where no message box is lent, the card takes the person's own words itself, with Send once there are words to send", async () => {
  const sent = await draw([quark]);
  expect(has("Send")).toBe(false);
  await type(field("Your own answer: Quark"), " A reading list ");
  await click(button("Send"));
  expect(sent).toEqual([{ action: "accept", content: { q0: { own: "A reading list" } } }]);
});

test("several questions stack in one card, each under its name: a number picks in the question holding the focus, and Send sends them all", async () => {
  const box = lentBox();
  const sent = await draw([quark, platforms], { box: box.port });
  // Each question under its own name where it has one; the head carries none.
  expect(
    [...container.querySelectorAll(".question-label")].map((each) => each.textContent),
  ).toEqual(["Quark"]);
  expect(container.querySelector(".question-head")?.textContent).toBe("");
  expect(container.textContent).toContain("Which platforms?");
  // With several, a press picks and Send waits for every required answer.
  await click(option("Review Queue"));
  await beat();
  expect(sent).toEqual([]);
  expect(button("Send").disabled).toBe(true);
  await act(async () => option("macOS").focus());
  await key("2");
  expect(pressed()).toEqual(["Review Queue", "Linux"]);
  // No message box takes the words of one of several: each takes its own here.
  expect(box.slot).toBeUndefined();
  await type(field("Your own answer: Which platforms?"), "BSD");
  await click(button("Send"));
  expect(sent).toEqual([
    { action: "accept", content: { q0: "queue", q1: { picked: ["linux"], own: "BSD" } } },
  ]);
});

// OpenCode marks nothing it asks required (tests/opencode-events.test.ts has its form).
const optional = (field: QuestionField): QuestionField => ({ ...field, required: false });

test("a card whose questions aren't required sends once one is answered", async () => {
  const sent = await draw([optional(platforms), optional(quarkClosed)]);
  expect(button("Send").disabled).toBe(true);
  await click(option("Linux"));
  await click(button("Send"));
  expect(sent).toEqual([{ action: "accept", content: { q1: ["linux"] } }]);
});

test("one question that isn't required has nothing to send until it is answered", async () => {
  const sent = await draw([optional(quarkClosed)]);
  expect(has("Send")).toBe(false);
  await click(option("Flaky Tests"));
  await beat();
  expect(sent).toEqual([{ action: "accept", content: { q0: "flaky" } }]);
});

test("a form that asks for nothing more than a yes sends as it stands", async () => {
  const sent = await draw([], { message: "Proceed with the import?" });
  await click(button("Send"));
  expect(sent).toEqual([{ action: "accept", content: {} }]);
});

test("a single choice that starts with one chosen shows it picked and waits for Send", async () => {
  const sent = await draw([{ ...quark, default: "queue" } as QuestionField]);
  expect(pressed()).toEqual(["Review Queue"]);
  await click(option("Flaky Tests"));
  await beat();
  expect(sent).toEqual([]);
  await click(button("Send"));
  expect(sent).toEqual([{ action: "accept", content: { q0: "flaky" } }]);
});

test("a yes or no is two rows, a key each, starting at no, and waits for Send", async () => {
  const sent = await draw([
    {
      key: "go",
      title: "Import",
      description: "Import the old notes?",
      required: true,
      kind: "boolean",
    },
  ]);
  expect(pressed()).toEqual(["No"]);
  await act(async () => option("No").focus());
  await key("1");
  expect(pressed()).toEqual(["Yes"]);
  await click(button("Send"));
  expect(sent).toEqual([{ action: "accept", content: { go: true } }]);
});

test("a single choice of more options than a card lists is a menu, and waits for Send", async () => {
  const many: QuestionField = {
    key: "zone",
    title: "Time zone",
    required: true,
    kind: "choice",
    options: Array.from({ length: 7 }, (_, index) => ({
      value: `z${index}`,
      title: `Zone ${index}`,
    })),
    own: true,
  };
  const box = lentBox();
  const sent = await draw([many], { box: box.port });
  const menu = container.querySelector<HTMLButtonElement>('button[aria-label="Time zone"]');
  expect(menu?.textContent).toBe("Choose one");
  await click(menu as HTMLButtonElement);
  await click(button("Zone 3"));
  expect(menu?.textContent).toBe("Zone 3");
  expect(sent).toEqual([]);
  // Their own words, in the box, take the menu's pick's place.
  await act(async () => box.slot?.write("Wherever I am"));
  expect(menu?.textContent).toBe("Choose one");
  await click(button("Send"));
  expect(sent).toEqual([{ action: "accept", content: { zone: { own: "Wherever I am" } } }]);
});

test("a reply that didn't reach the agent says so and gives the card back", async () => {
  const sent = await draw([quark], { reaches: false });
  await click(option("Flaky Tests"));
  await beat();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "The answer didn't reach the agent.",
  );
  expect(option("Flaky Tests").getAttribute("aria-busy")).toBeNull();
  await click(button("Decline"));
  expect(sent).toEqual([{ action: "accept", content: { q0: "flaky" } }, { action: "decline" }]);
});

test("a secret is typed unseen, in its own field and where it is the person's own words", async () => {
  await draw([
    { key: "token", title: "Token", required: true, kind: "text", secret: true },
    { ...quark, secret: true },
  ]);
  expect(field("Token").type).toBe("password");
  expect(field("Your own answer: Quark").type).toBe("password");
});

test("a secret question's own words are never lent to the message box: the card types them unseen and sends them", async () => {
  for (const box of [lentBox(), undefined]) {
    const sent = await draw([{ ...quark, secret: true }], { box: box?.port });
    expect(box?.slot).toBeUndefined();
    expect(field("Your own answer: Quark").type).toBe("password");
    await type(field("Your own answer: Quark"), "hunter2");
    await click(button("Send"));
    expect(sent).toEqual([{ action: "accept", content: { q0: { own: "hunter2" } } }]);
  }
});

test("own words typed during a press's beat take its place: the pick isn't sent", async () => {
  const box = lentBox();
  const sent = await draw([quark], { box: box.port });
  await click(option("Review Queue"));
  await act(async () => box.slot?.write("A reading list"));
  await beat();
  expect(sent).toEqual([]);
  await act(async () => box.slot?.send());
  expect(sent).toEqual([{ action: "accept", content: { q0: { own: "A reading list" } } }]);
});

test("a press whose card is settled during its beat sends nothing", async () => {
  const sent = await draw([quark]);
  await click(option("Review Queue"));
  await act(async () =>
    root.render(
      <QuestionForm
        key={drawn}
        question={{ id: "q", askedAt: 1, fields: [quark] }}
        settled
        reply={(reply) => {
          sent.push(reply);
          return Promise.resolve(true);
        }}
      />,
    ),
  );
  await beat();
  expect(sent).toEqual([]);
});

test("Escape declines a folded card too", async () => {
  const sent = await draw([quark]);
  const fold = container.querySelector<HTMLButtonElement>("[aria-expanded]");
  if (!fold) throw new Error("No fold");
  await click(fold);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  await key("Escape", fold);
  expect(sent).toEqual([{ action: "decline" }]);
});

test("a settled card shows what the person had, with nothing to press", async () => {
  await draw([{ ...quark, default: "flaky" } as QuestionField], { settled: true });
  expect(pressed()).toEqual(["Flaky Tests"]);
  expect(rows().every((each) => each.disabled)).toBe(true);
  expect(has("Decline")).toBe(false);
  expect(has("Send")).toBe(false);
});

test("folded, the head shows the question's first line beside its name, and opens again", async () => {
  await draw([quark]);
  await click(button("Quark"));
  expect(rows()).toHaveLength(0);
  expect(container.textContent).toContain(quark.description);
  await click(container.querySelector<HTMLButtonElement>("[aria-expanded]") as HTMLButtonElement);
  expect(rows()).toHaveLength(3);
});

test("under a finger, Return in a typed answer sends nothing and Send does; an input method's Enter is left to it", async () => {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: query === "(pointer: coarse)",
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList,
  );
  try {
    const sent = await draw([{ key: "name", title: "Name", required: true, kind: "text" }]);
    const input = container.querySelector<HTMLInputElement>("input");
    if (!input) throw new Error("No field");
    expect(input.getAttribute("enterkeyhint")).toBe("done");
    await type(input, "Ada");
    /** Whether the page took Return from the browser, which would submit. */
    const taken = async (composing: boolean) => {
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      if (composing) Object.defineProperty(event, "keyCode", { value: 229 });
      await act(async () => void input.dispatchEvent(event));
      return event.defaultPrevented;
    };
    expect(await taken(false)).toBe(true);
    // The Enter that ends a composition is the input method's, under a finger too.
    expect(await taken(true)).toBe(false);
    expect(sent).toEqual([]);
    await click(button("Send"));
    expect(sent).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
