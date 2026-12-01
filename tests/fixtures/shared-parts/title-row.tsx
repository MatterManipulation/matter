// Draw the real mark and cards at the viewport edge, without starting Matter.
import { type CSSProperties, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { commandKey } from "../../../src/renderer/command-key.ts";
import { InstallCard, type UnwatchedInstalls } from "../../../src/renderer/InstallCard.tsx";
import { rowMark } from "../../../src/renderer/mark-place.ts";
import { NotificationCard } from "../../../src/renderer/NotificationCard.tsx";
import { Nucleus } from "../../../src/renderer/Nucleus.tsx";
import {
  fitTitleRow,
  ROW_CHIP_SIGN,
  rowEnds,
  rowMarkLeft,
  type TitleRowRoom,
  titleRowRoom,
} from "../../../src/renderer/title-row.ts";
import { WaitingDialog } from "../../../src/renderer/WaitingDialog.tsx";
import { MARK_SIZE, type ThemePalette } from "../../../src/sdk/appearance.ts";
import { surface } from "./drawn.ts";

const box = (element: Element) => {
  const { left, right, top, bottom } = element.getBoundingClientRect();
  return { left, right, top, bottom };
};

const installs: UnwatchedInstalls = {
  pass: false,
  tools: false,
  waiting: 0,
  failed: [],
  updatable: [],
  building: [
    {
      id: "build",
      quark: "board",
      title: "A long quark name that still fits the manifest title limit",
      kind: "install",
      by: "agent",
      step: "building",
    },
  ],
};
function InstallLine({ place, room }: { place: ReturnType<typeof rowMark>; room: TitleRowRoom }) {
  const fit = fitTitleRow(false, [], rowEnds(room, place.end, innerWidth));
  const [beside, setBeside] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <div
        ref={setBeside}
        className="title-row-beside"
        style={
          {
            left: fit.bare.start,
            top: 30,
            maxWidth: fit.chip.maxWidth,
            "--title-row-chip-min": `${ROW_CHIP_SIGN}px`,
          } as CSSProperties
        }
        data-words={fit.chip.words || undefined}
      />
      <InstallCard
        installs={installs}
        drop={place.drop}
        beside={beside}
        onCancel={() => {}}
        onAskToFix={() => {}}
        onUpdate={() => {}}
        onDismiss={() => {}}
      />
    </>
  );
}

export async function drawTitleRow(palettes: ThemePalette[]) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const results = [];
  for (const palette of palettes)
    for (const room of [
      titleRowRoom(innerWidth, { mac: true, zoom: 1, fullScreen: false }),
      titleRowRoom(innerWidth, { mac: true, zoom: 0.9, fullScreen: false }),
      titleRowRoom(innerWidth, { mac: false, area: { x: 0, width: innerWidth - 114 } }),
      titleRowRoom(innerWidth, { mac: false, area: { x: 138, width: innerWidth - 138 } }),
    ])
      for (const size of [MARK_SIZE.min, MARK_SIZE.max]) {
        const place = rowMark(rowMarkLeft(room, false), size, false);
        const mark = (
          <Nucleus
            fills={false}
            palette={palette}
            label="Matter"
            working={false}
            waiting={false}
            notified={false}
            trouble={undefined}
            place={place}
            empty
            command={commandKey("darwin")}
            dictation={undefined}
            voice={() => 0}
          >
            {() => (
              <button type="button" role="menuitem">
                Open Settings
              </button>
            )}
          </Nucleus>
        );
        flushSync(() => root.render(mark));
        const menu = box(
          await surface(
            () => document.querySelector('[role="menuitem"]')?.closest("fieldset") ?? null,
          ),
        );
        document.documentElement.style.setProperty("--mark-hang-left", `${place.hang}px`);
        flushSync(() =>
          root.render(
            <>
              <NotificationCard
                from="Board"
                title="Finished"
                iconUrl={undefined}
                top={place.drop}
                actions={<button type="button">Open</button>}
              />
              <WaitingDialog
                items={[
                  {
                    computer: "here",
                    kind: "confirmation",
                    id: "ask",
                    askedAt: Date.now(),
                    request: {
                      id: "ask",
                      title: "Continue?",
                      rows: [],
                      confirmLabel: "Continue",
                      requester: { id: "board", installation: "board", title: "Board" },
                      askedAt: Date.now(),
                    },
                  },
                ]}
                iconOf={() => undefined}
                answer={async () => ({ ok: true })}
                approve={async () => true}
                reply={async () => true}
                onLater={() => {}}
                go={() => {}}
                shows={() => true}
                top={place.drop}
              />
            </>,
          ),
        );
        const notification = box(
          await surface(() =>
            document.querySelector('[role="status"][aria-label="Board: Finished"]'),
          ),
        );
        const waiting = box(
          await surface(() =>
            document.querySelector('[role="dialog"][aria-label="Waiting for you"]'),
          ),
        );
        flushSync(() => root.render(<InstallLine place={place} room={room} />));
        const notice = await surface(() =>
          document.querySelector(
            '.title-row-beside > [role="status"][aria-label="Installing quarks"]',
          ),
        );
        const line = await surface(() => notice.querySelector("button"));
        line.focus();
        const install = await surface(() => notice.querySelector("section"));
        results.push({
          theme: palette.mode,
          size,
          nativeStart: room.left,
          width: innerWidth,
          menu,
          notification,
          waiting,
          install: box(install),
          line: box(line),
          beside: box(notice.parentElement ?? notice),
        });
        flushSync(() => root.render(null));
      }
  root.unmount();
  host.remove();
  document.documentElement.style.removeProperty("--mark-hang-left");
  return results;
}

Object.assign(window, { drawTitleRow });
