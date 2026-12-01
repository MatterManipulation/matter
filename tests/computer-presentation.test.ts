// One presentation of one record: every state of a computer, and what each
// place shows of it. The row shows `line` and `act`; home's line and a window
// that reads everywhere show `words` while `shows`; a window's line and the
// away page show `words`; Try now is offered in all of them alike.
import { expect, test } from "vitest";
import type { Behind, ReachedComputer } from "../src/contract/computers.ts";
import { type Asking, present } from "../src/renderer/computer-presentation.ts";
import type { Connection } from "../src/renderer/connections.ts";
import type { ComputerRecord, Pressed } from "../src/renderer/shell/computers.ts";

/** What the page holds of studio, its connection among it, and whether it is off here. */
type Held = Omit<ComputerRecord, "computer"> & { off?: true };

const STUDIO: ReachedComputer = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  origin: "https://studio.example.ts.net:4000",
};
const OLDER = "2026.11.19.03";
const NEWER = "2026.11.21.01";
const ready: Behind = {
  older: "there",
  here: NEWER,
  there: OLDER,
  press: { kind: "ready", working: 0 },
};
const pressed = (stands: Pressed["stands"]): Pressed => ({
  from: OLDER,
  to: NEWER,
  stands,
  mark: Symbol("studio"),
});
const live = { computer: STUDIO, state: { kind: "live" } } as unknown as Connection;
const MATTER_WINDOW: Asking = { adds: "link", online: true, link: true };
const tryNow = () => {};

/** What every place shows of studio, from what the page holds of it: a try
 * under way taken as said, as its drawing place's `useTrying` says once due. */
const shown = (facts: Held, asking = MATTER_WINDOW) => {
  const { off, ...held } = facts;
  const said = present(
    { ...held, computer: off ? { ...STUDIO, off } : STUDIO },
    asking,
    facts.trying === true ? "itself" : false,
  );
  return {
    standing: said.standing.kind,
    line: said.line,
    shows: said.shows,
    act: said.act,
    tryNow: said.tryNow !== undefined,
  };
};

test("every state of a computer, one row each, and what each place shows of it", () => {
  const rows: [string, Held, ReturnType<typeof shown>][] = [
    [
      "connecting, the first time",
      { trying: true, tryNow },
      { standing: "connecting", line: "Connecting…", shows: true, act: "none", tryNow: false },
    ],
    [
      "connecting, before its reach says anything",
      {},
      { standing: "connecting", line: "Connecting…", shows: false, act: "none", tryNow: false },
    ],
    [
      "connected",
      { reach: { kind: "connected" }, connection: live, tryNow },
      {
        standing: "connected",
        line: "Connected · studio.example.ts.net",
        shows: false,
        act: "none",
        tryNow: false,
      },
    ],
    [
      "not reachable",
      { reach: { kind: "unreachable" }, trying: false, tryNow },
      {
        standing: "unreachable",
        line: "Not reachable. Check Matter on studio and Tailscale on both.",
        shows: true,
        act: "tryNow",
        tryNow: true,
      },
    ],
    [
      "not reachable, a try under way",
      { reach: { kind: "unreachable" }, trying: true, tryNow },
      { standing: "connecting", line: "Connecting…", shows: true, act: "none", tryNow: false },
    ],
    [
      "just lost, tried again by itself",
      { reach: { kind: "reconnecting" }, tryNow },
      { standing: "reconnecting", line: "Reconnecting…", shows: true, act: "none", tryNow: false },
    ],
    [
      "away, before its reach said why",
      { reach: { kind: "connected" }, connection: { ...live, state: { kind: "away" } }, tryNow },
      {
        standing: "reconnecting",
        line: "Reconnecting…",
        shows: true,
        act: "none",
        tryNow: false,
      },
    ],
    [
      "on another release, a press can work there",
      { reach: { kind: "outdated" }, behind: ready, tryNow },
      {
        standing: "outdated",
        line: `Needs an update. It runs ${OLDER}.`,
        shows: true,
        act: "update",
        tryNow: true,
      },
    ],
    [
      "on another release, which side not read",
      { reach: { kind: "outdated" }, tryNow },
      {
        standing: "outdated",
        line: "Needs an update. Update Matter on studio or here, so both run the same version.",
        shows: true,
        act: "tryNow",
        tryNow: true,
      },
    ],
    [
      "no longer lets this computer in",
      { reach: { kind: "unpaired" }, tryNow },
      {
        standing: "unpaired",
        line: "No longer lets this computer in. Pair studio again in Settings → Connections.",
        shows: true,
        act: "pairAgain",
        tryNow: false,
      },
    ],
    [
      "another computer at its address",
      { reach: { kind: "another" }, tryNow },
      {
        standing: "another",
        line: "Another computer answers there. Remove studio or pair studio again in Settings → Connections.",
        shows: true,
        act: "pairAgain",
        tryNow: false,
      },
    ],
    [
      "off here",
      { off: true },
      {
        standing: "off",
        line: "Off here. Matter doesn't connect to it until it is on again.",
        shows: true,
        act: "turnOn",
        tryNow: false,
      },
    ],
    [
      "a press of Update under way, its computer not reachable meanwhile",
      { reach: { kind: "unreachable" }, pressed: pressed({ kind: "accepted" }), tryNow },
      { standing: "updating", line: "Updating…", shows: true, act: "none", tryNow: false },
    ],
    [
      "a press of Update done",
      { reach: { kind: "connected" }, pressed: pressed({ kind: "accepted" }), tryNow },
      { standing: "updated", line: "Updated", shows: false, act: "none", tryNow: false },
    ],
    [
      "a press of Update refused there",
      {
        reach: { kind: "outdated" },
        behind: ready,
        pressed: pressed({ kind: "refused", version: OLDER, why: "notReady" }),
        tryNow,
      },
      {
        standing: "still",
        line: `Still on ${OLDER}. It has no Matter ${NEWER} to update to yet.`,
        shows: true,
        act: "none",
        tryNow: false,
      },
    ],
  ];
  for (const [state, facts, says] of rows) expect([state, shown(facts)]).toEqual([state, says]);
});

test("offline, what the network explains is the page's one line, with nothing to try; what it doesn't keeps its own", () => {
  const phone: Asking = { adds: "pairing", online: false, link: false };
  const away = present({ computer: STUDIO, reach: { kind: "unreachable" }, tryNow }, phone, false);
  expect([away.offline, away.words.said, away.tryNow, away.act]).toEqual([
    true,
    "This phone is offline.",
    undefined,
    "none",
  ]);
  const out = present({ computer: STUDIO, reach: { kind: "unpaired" } }, phone, false);
  expect([out.offline, out.words.said, out.act]).toEqual([
    false,
    "studio no longer lets this phone in.",
    "pairAgain",
  ]);
});
