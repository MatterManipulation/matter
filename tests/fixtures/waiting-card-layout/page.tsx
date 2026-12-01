import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { WaitingDialog } from "../../../src/renderer/WaitingDialog.tsx";
import "../../../src/renderer/index.css";

/** A thread named by its first message, which asks to edit a file on
 * another computer: the card under the mark, its computer named `on`. */
const root = createRoot(document.getElementById("root") as HTMLElement);
/** The card with `asks` of them waiting, the first one shown. */
function draw(on: string, asks = 1) {
  const ask = (id: string) => ({
    computer: "studio",
    kind: "approval" as const,
    id,
    askedAt: Date.now(),
    owner: {
      kind: "quark" as const,
      owner: {
        kind: "quark" as const,
        installation: "code",
        key: "thread",
        record: "r".repeat(32),
      },
      quark: { id: "code", title: "Code" },
      name: "Answer in two words: which computer are you on?",
      place: "Code",
    },
    approval: {
      id,
      askedAt: Date.now(),
      title: "Edit note.txt",
      toolKind: "edit" as const,
      input: JSON.stringify({ path: "note.txt" }),
      options: [{ id: "yes", name: "Allow", kind: "allow_once" as const }],
    },
  });
  flushSync(() =>
    root.render(
      <WaitingDialog
        items={Array.from({ length: asks }, (_, at) => ask(`edit-${at}`))}
        pick={{ id: "edit-0" }}
        iconOf={() => undefined}
        answer={async () => ({ ok: true })}
        approve={async () => true}
        reply={async () => true}
        onLater={() => {}}
        go={() => {}}
        shows={() => true}
        computerOf={() => on}
        top={54}
      />,
    ),
  );
}

/** Who asks, as the card's line shows its parts. */
function read() {
  const line = document.querySelector(".waiting-asker");
  const when = document.querySelector(".waiting-when");
  if (!line || !when) throw new Error("No card drawn");
  const box = line.getBoundingClientRect();
  // Each part as its line boxes: how much of it shows, and whether all of it does.
  const part = (name: string) => {
    const element = line.querySelector(`.waiting-asker-${name}`);
    if (!element) return null;
    const rects = [...element.getClientRects()];
    const inside = (rect: DOMRect) =>
      rect.bottom <= box.bottom + 0.5 && rect.right <= box.right + 0.5;
    return {
      text: element.textContent,
      shown: rects.filter(inside).reduce((sum, rect) => sum + rect.width, 0),
      whole: rects.every(inside) && element.getBoundingClientRect().right <= box.right + 0.5,
    };
  };
  return {
    words: line.textContent,
    title: line.getAttribute("title"),
    who: part("who"),
    on: part("on"),
    about: part("about"),
    // Within the card's line, clear of when it asked.
    inside: box.right <= when.getBoundingClientRect().left,
    // How many lines the asker takes.
    lines: Math.round(
      line.getBoundingClientRect().height / parseFloat(getComputedStyle(line).lineHeight),
    ),
  };
}

Object.assign(window, { draw, read });
