import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { PreparedFolder } from "../../../src/installer/folders.ts";
import { WaitingDialog } from "../../../src/renderer/WaitingDialog.tsx";
import { MATTER_REQUESTER } from "../../../src/sdk/confirmations.ts";
import { installQuestion } from "../../../src/server/install-questions.ts";
import { atRest } from "../at-rest.ts";
import "../../../src/renderer/index.css";

// The card Matter's agent's replace puts to the person, as main writes it:
// the person's own version of Notes over the one from the marketplace,
// keeping one allowed action on, or many with long titles.
const root = createRoot(document.getElementById("root") as HTMLElement);

const KEEPS = {
  one: [{ id: "change", title: "Change your notes" }],
  many: [
    { id: "change", title: "Change your notes and the notebooks they are filed in" },
    { id: "publish", title: "Publish a note to the web for anyone with its link" },
    { id: "share", title: "Share a notebook with someone by their e-mail" },
    { id: "delete", title: "Delete notes and empty the notebook's bin" },
    { id: "export", title: "Export every notebook to a folder you choose" },
    { id: "remind", title: "Set and change a note's reminders" },
  ],
};

/** The card's words as main writes them, for `scene`: `one` or `many`. */
function question(scene: keyof typeof KEEPS) {
  const keeps = KEEPS[scene];
  const prepared = {
    folder: "/Users/someone/.matter/workshop/notes",
    quark: {
      id: "notes",
      title: "Notes",
      version: "1.4.0",
      kit: "2026.12.05.17",
      description: "Notes in notebooks, with reminders, sharing and a page on the web for each.",
      permissions: [...keeps, { id: "archive", title: "Archive a notebook" }],
    },
    replaces: {
      title: "Notes",
      source: {
        kind: "git",
        url: "https://github.com/MatterManipulation/quark-notes",
        list: { url: "https://github.com/MatterManipulation/quarks" },
        commit: "a".repeat(40),
        tree: "b".repeat(40),
      },
      keeps,
    },
  } as unknown as PreparedFolder;
  const asked = installQuestion(prepared);
  if (!asked) throw new Error("A replace always asks");
  return asked.input;
}

function draw(scene: keyof typeof KEEPS) {
  flushSync(() => root.render(null));
  flushSync(() =>
    root.render(
      <WaitingDialog
        items={[
          {
            computer: "this",
            kind: "confirmation",
            id: "replace",
            askedAt: Date.now(),
            request: {
              ...question(scene),
              id: "replace",
              requester: MATTER_REQUESTER,
              caller: { kind: "matter-agent" },
              askedAt: Date.now(),
            },
          },
        ]}
        pick={{ id: "replace" }}
        iconOf={() => undefined}
        answer={async () => ({ ok: true })}
        approve={async () => true}
        reply={async () => true}
        onLater={() => {}}
        go={() => {}}
        shows={() => true}
        computerOf={() => undefined}
        top={54}
      />,
    ),
  );
}

/** Whether `box` is wholly in the window and inside every ancestor of
 * `element` that clips what overflows it. */
function shownWhole(element: Element, box: DOMRect) {
  if (box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth)
    return false;
  for (let up = element.parentElement; up; up = up.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(up);
    if (overflowX === "visible" && overflowY === "visible") continue;
    const clip = up.getBoundingClientRect();
    if (
      box.top < clip.top - 0.5 ||
      box.bottom > clip.bottom + 0.5 ||
      box.left < clip.left - 0.5 ||
      box.right > clip.right + 0.5
    )
      return false;
  }
  return true;
}

/** Whether `button`, scrolled into view as the person scrolls to it, is
 * wholly shown and takes a press where it is drawn. */
function pressable(button: HTMLButtonElement) {
  button.scrollIntoView({ block: "nearest" });
  const box = button.getBoundingClientRect();
  const at = document.elementFromPoint(box.left + 4, box.top + 4);
  return shownWhole(button, box) && (at === button || button.contains(at));
}

/** The "Stays on" row's words as drawn, and where they sit against Replace. */
function read() {
  const row = [...document.querySelectorAll(".confirm-row")].find(
    (each) => each.querySelector(".confirm-row-label")?.textContent === "Stays on",
  );
  const value = row?.querySelector<HTMLElement>(".confirm-row-value");
  const replace = [...document.querySelectorAll<HTMLButtonElement>(".confirm-answers button")].find(
    (button) => button.textContent === "Replace",
  );
  if (!value || !replace) return { found: false };
  const words = value.getBoundingClientRect();
  const button = replace.getBoundingClientRect();
  const hit = (element: Element, x: number, y: number) => {
    const at = document.elementFromPoint(x, y);
    return at === element || element.contains(at);
  };
  return {
    found: true,
    text: value.textContent,
    // Clamped, its box would hold less than its words.
    clamped: value.scrollHeight > value.clientHeight + 1,
    whole: shownWhole(value, words),
    // Its first and last lines are drawn, nothing over them.
    uncovered:
      hit(value, words.left + 2, words.top + 2) && hit(value, words.left + 2, words.bottom - 2),
    above: words.bottom <= button.top,
    sideways: document.documentElement.scrollWidth > innerWidth,
    // Replace is pressable where it is drawn, once the card is scrolled to it
    // past the words, where it is taller than the window.
    replace: pressable(replace),
  };
}

Object.assign(window, { atRest, draw, read, KEEPS });
