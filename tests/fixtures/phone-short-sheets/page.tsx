// Matter's page on a phone's side with each sheet that fills it open in turn:
// the folder chooser saving a file, the agent's picker, and a form whose
// fields scroll by themselves on a taller page, as a quark's own does.
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Button, ModalBackdrop, ModalPanel, TextField } from "@matter/ui";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Device } from "../../../src/renderer/bridges.ts";
import type { Connection } from "../../../src/renderer/connections.ts";
import { FolderChooserSheet } from "../../../src/renderer/FolderChooser.tsx";
import { choosingAtom } from "../../../src/renderer/shell/chooser.ts";
import { deviceAtom } from "../../../src/renderer/shell/registry.tsx";
import type { ConfirmationRequest } from "../../../src/sdk/confirmations.ts";
import { AgentPicker } from "../../../src/ui/conversation/AgentPicker.tsx";
import { ConfirmationForm } from "../../../src/ui/conversation/ConfirmationForm.tsx";
import { all, drawBoard, find, frame } from "../phone-page/drawn.tsx";
import "../../../src/renderer/index.css";

const noop = () => {};
const names = (what: string) => Array.from({ length: 12 }, (_, at) => `${what} ${at}`);

/** An agent's request with more facts than a phone's side shows. */
const request = {
  id: "send",
  title: "Send the notes?",
  rows: names("Fact").map((label) => ({ label, value: "Words" })),
  confirmLabel: "Send",
  requester: { id: "notes", title: "Notes", installation: "notes" },
  caller: { kind: "matter-agent" },
  askedAt: 0,
} as ConfirmationRequest;

type Place = "picker" | "form" | "request";
let place: (at: Place) => void = noop;
function Home() {
  const [at, setAt] = useState<Place>("picker");
  place = setAt;
  if (at === "request")
    return (
      <ModalBackdrop onClose={noop}>
        <ModalPanel
          width="medium"
          aria-label="Send the notes?"
          className="matter-confirm-modal matter-conversation"
        >
          <ConfirmationForm
            request={request}
            answer={async () => ({ ok: true })}
            armed
            carded
            openLink={noop}
          />
        </ModalPanel>
      </ModalBackdrop>
    );
  return at === "picker" ? (
    <div className="matter-conversation conversation-composer">
      <AgentPicker
        engine={{ value: "claude" }}
        options={[
          {
            id: "model",
            name: "Model",
            value: "Model 1",
            values: names("Model").map((name) => ({ value: name, name })),
          },
          {
            id: "effort",
            name: "Effort",
            value: "Low",
            values: ["Low", "High"].map((name) => ({ value: name, name })),
          },
        ]}
        onRestart={noop}
        onOption={async () => {}}
        onEngine={async () => {}}
      />
    </div>
  ) : (
    <ModalBackdrop onClose={noop}>
      <ModalPanel width="medium" aria-label="New board" className="board">
        <h2>New board</h2>
        <div className="board-fields">
          {names("Field").map((name) => (
            <TextField key={name} aria-label={name} />
          ))}
        </div>
        <div>
          <Button>Cancel</Button>
          <Button variant="primary">Create</Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
drawBoard(Home);
document.head.appendChild(document.createElement("style")).textContent =
  ".board { overflow: hidden } .board-fields { flex: 1 1 auto; min-height: 0; overflow-y: auto }";

/** A phone: it is at no computer, and reaches one. */
const device = {
  computers: {
    snapshot: async () => ({ ok: true, computers: [{ id: "studio" }] }),
    onChange: () => noop,
  },
} as unknown as Device;
const registry = AtomRegistry.make({ initialValues: [[deviceAtom, device]] });
const HOME = "/home/person";
/** The computer went away: it answers nothing more. */
let away = false;
const list = async ({ path = HOME }) => {
  if (away) throw new Error("studio is away.");
  return {
    path,
    parent: "/home",
    home: HOME,
    separator: "/",
    entries: names("folder").map((name) => ({ name, path: `${path}/${name}`, kind: "folder" })),
  };
};
createRoot(document.body.appendChild(document.createElement("div"))).render(
  <RegistryContext.Provider value={registry}>
    <FolderChooserSheet />
  </RegistryContext.Provider>,
);
const choose = () =>
  registry.set(choosingAtom, {
    id: 1,
    connection: {
      computer: { id: "studio", name: "studio" },
      matter: { folders: { list }, machine: "linux" },
    } as unknown as Connection,
    ask: { kind: "save", suggestedName: "deck.pptx" },
    answer: () => registry.set(choosingAtom, null),
  });

const settle = async () => {
  for (let at = 0; at < 30; at++) await frame();
};
const sheet = () => all(".matter-sheet, .matter-modal-content").at(-1) as HTMLElement;
const inSheet = (selector: string) => sheet().querySelector<HTMLElement>(selector);
/** Whether a finger at its middle finds it. */
const seen = (part: Element | null | undefined) => {
  if (!part) return false;
  const { left, top, width, height } = part.getBoundingClientRect();
  const hit = document.elementFromPoint(left + width / 2, top + height / 2);
  return hit !== null && part.contains(hit);
};
/** What a finger scrolls up and down in the sheet, the sheet itself (or its
 * body, under its name) as "sheet". */
const scrolling = () =>
  [sheet(), ...sheet().querySelectorAll("*")]
    .filter((each) => /auto|scroll/.test(getComputedStyle(each).overflowY))
    .filter((each) => each.scrollHeight > each.clientHeight + 1)
    .map((each) =>
      each.matches(".matter-modal-content, .matter-sheet-body") ? "sheet" : each.className,
    );
/** Whether a finger's scroll on `part` reaches the sheet: no box on the way that
 * could scroll contains it, as one does with nothing to scroll too. */
const reaches = (part: Element | null | undefined): boolean => {
  if (!part || part === sheet() || part.matches(".matter-sheet-body")) return part !== null;
  const { overflowY, overscrollBehaviorY } = getComputedStyle(part);
  if (overflowY !== "visible" && overscrollBehaviorY !== "auto") return false;
  return reaches(part.parentElement);
};
/** The sheet with `field` typed in, then scrolled until its last row shows. */
const read = async (field: string, parts: Record<string, string>, rows: string) => {
  const look = () =>
    Object.fromEntries(
      Object.entries(parts).map(([name, selector]) => [name, seen(inSheet(selector))]),
    );
  inSheet(field)?.focus();
  // As the keyboard's room leaves the page.
  window.dispatchEvent(new Event("resize"));
  await settle();
  const typing = look();
  const last = () => [...sheet().querySelectorAll(rows)].at(-1);
  last()?.scrollIntoView({ block: "nearest" });
  await settle();
  return {
    typing,
    scrolled: look(),
    last: seen(last()),
    scrolling: scrolling(),
    reaches: reaches(last()),
  };
};
const CHOOSER = {
  folder: ".matter-sheet-name",
  up: '[aria-label="Up a folder"]',
  name: '[aria-label="Name"]',
  save: 'button[type="submit"]',
};

Object.assign(window, {
  scenes: async () => {
    while (!find(".conversation-picker-toggle")) await frame();
    for (const [side, px] of Object.entries({ top: 24, right: 48 }))
      document.documentElement.style.setProperty(`--matter-inset-${side}`, `${px}px`);
    return {};
  },
  // On its side, then with its keyboard up.
  wants: [
    [800, 360],
    [800, 188],
  ],
  sized: async (width: number, height: number) => {
    while (innerWidth !== width || innerHeight !== height) await frame();
    choose();
    await settle();
    const saving = await read('[aria-label="Name"]', CHOOSER, ".hand-chooser-row");
    away = true;
    inSheet('button[type="submit"]')?.click();
    await settle();
    const refused = seen(inSheet(".matter-problem"));
    away = false;
    // The next folder starts at its first row, wherever this one was scrolled to.
    [...sheet().querySelectorAll<HTMLElement>(".hand-chooser-row")].at(-1)?.click();
    await settle();
    const entered = sheet().scrollTop;
    const searching = await read(
      'input[type="search"]',
      { search: 'input[type="search"]', row: ".hand-chooser-row" },
      ".hand-chooser-row",
    );
    registry.get(choosingAtom)?.answer(null);
    await settle();
    place("picker");
    await settle();
    find(".conversation-picker-toggle")?.click();
    await settle();
    const picking = await read(
      ".conversation-picker-search",
      { search: ".conversation-picker-search", row: '[aria-label="Model"] [role="radio"]' },
      '[aria-label="Model"] [role="radio"]',
    );
    find(".conversation-picker-toggle")?.click();
    await settle();
    place("form");
    await settle();
    const filling = await read(
      '[aria-label="Field 0"]',
      { field: '[aria-label="Field 0"]', create: '[data-variant="primary"]' },
      ".board-fields input",
    );
    place("request");
    await settle();
    const answering = await read(
      ".confirm-answers button",
      {
        send: '.confirm-answers [data-variant="primary"]',
        cancel: '.confirm-answers :not([data-variant="primary"])',
      },
      ".confirm-row",
    );
    place("picker");
    await settle();
    return { height, saving, refused, answering, entered, searching, picking, filling };
  },
});
