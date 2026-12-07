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
