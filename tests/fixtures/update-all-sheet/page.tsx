import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { PressFor, UpdateOutcome } from "../../../src/contract/computers.ts";
import { UpdateAllSheet } from "../../../src/renderer/UpdateAllSheet.tsx";
import { IPC_FAILURE } from "../../../src/sdk/ipc-failure.ts";
import "../../../src/renderer/index.css";

/** A frame drawn, with what the promises before it settled. */
const frame = () => new Promise((done) => requestAnimationFrame(done));

const HERE = "2026.11.21.09";
const NEWER = "2026.11.22.10";
const computer = (n: number, name: string) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  name,
  origin: `https://${name}.example.ts.net:4000`,
});
const COMPUTERS = [
  computer(1, "studio"),
  computer(2, "tower in the back room"),
  computer(3, "mini"),
  computer(4, "laptop"),
  computer(5, "old desk"),
  computer(6, "attic"),
];
const ready = (working: number): PressFor => ({
  kind: "press",
  from: HERE,
  press: { kind: "ready", working },
});
const away = (code: string) => Promise.reject({ [IPC_FAILURE]: true, code, message: "Not now" });

/** What each computer reads: three ticked (one with agents), one up to
 * date, one with its disk too full, one not connected. */
const READS: Record<string, () => Promise<PressFor>> = {
  [COMPUTERS[0]?.id ?? ""]: async () => ready(0),
  [COMPUTERS[1]?.id ?? ""]: async () => ready(3),
  [COMPUTERS[2]?.id ?? ""]: async () => ready(0),
  [COMPUTERS[3]?.id ?? ""]: async () => ({ kind: "current" }),
  [COMPUTERS[4]?.id ?? ""]: async () => ({
    kind: "press",
    from: HERE,
    press: { kind: "noSpace" },
  }),
  [COMPUTERS[5]?.id ?? ""]: () => away("COMPUTER_UNREACHABLE"),
};

let root: Root | undefined;
/** The sheet in `state`: every line read; after Update, one updating, one
 * refused, one with no answer; or this computer's restart refused. */
async function draw(state: "read" | "after" | "refused", theme: string) {
  document.body.setAttribute("style", theme);
  root?.unmount();
  root = createRoot(document.getElementById("root") as HTMLElement);
  const answers: Record<string, () => Promise<UpdateOutcome>> =
    state === "refused"
      ? {}
      : {
          [COMPUTERS[0]?.id ?? ""]: () => new Promise(() => {}),
          [COMPUTERS[1]?.id ?? ""]: async () => ({
            kind: "refused",
            version: HERE,
            why: "notReady",
          }),
        };
  const computers = state === "refused" ? COMPUTERS.slice(0, 1) : COMPUTERS;
  flushSync(() =>
    root?.render(
      <UpdateAllSheet
        release={NEWER}
        computers={computers}
        roster={{
          working: async () => 2,
          pressFor: (id) => READS[id]?.() ?? away("COMPUTER_UNREACHABLE"),
          update: (id) =>
            answers[id]?.() ??
            (state === "refused"
              ? Promise.resolve({ kind: "restarting" })
              : Promise.resolve({ kind: "unanswered" })),
        }}
        onRestart={() =>
          Promise.reject({
            [IPC_FAILURE]: true,
            code: "UPDATE_CHANGED",
            message: `Matter 2026.11.23.01 is what's ready now, not ${NEWER}`,
          })
        }
        onClose={() => {}}
      />,
    ),
  );
  await frame();
  await frame();
  if (state === "read") return;
  [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")]
    .find((each) => each.textContent === "Update")
    ?.click();
  await frame();
  await frame();
  await frame();
}

/** Whether the sheet fits the window, nothing cut or scrolled sideways. */
function read() {
  const sheet = document.querySelector<HTMLElement>("[role=dialog]");
  if (!sheet) throw new Error("No sheet drawn");
  const box = sheet.getBoundingClientRect();
  return {
    inside: box.left >= 0 && box.right <= innerWidth,
    sideways: document.documentElement.scrollWidth > innerWidth,
    lines: [...sheet.querySelectorAll(".update-all-computer")].map((each) => each.textContent),
    buttons: [...sheet.querySelectorAll("button")].map((each) => each.textContent),
  };
}

Object.assign(window, { draw, read });
