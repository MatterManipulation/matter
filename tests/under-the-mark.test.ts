import { expect, test } from "vitest";
import type { UnwatchedInstalls } from "../src/renderer/InstallCard.tsx";
import { type MarkFacts, underTheMark } from "../src/renderer/under-the-mark.ts";
import type { FinishedCard } from "../src/sdk/desktop.ts";
import type { UnseenNotification } from "../src/sdk/notifications.ts";

const reporting: UnwatchedInstalls = {
  pass: false,
  tools: false,
  building: [{ id: "b1", quark: "board", title: "Board", step: "building", by: "agent" }],
  waiting: 0,
  failed: [],
  updatable: [],
} as unknown as UnwatchedInstalls;
const failing: UnwatchedInstalls = {
  ...reporting,
  failed: [{ id: "f1", quark: "board", title: "Board", reason: "It broke.", by: "agent" }],
} as unknown as UnwatchedInstalls;
const notification = { id: "n1" } as UnseenNotification;
const finished = { id: "t1" } as FinishedCard;
const none: MarkFacts = {
  shows: true,
  waiting: false,
  asksInPlace: false,
  installs: undefined,
  installsStepAside: false,
  installsRead: false,
  notification: null,
  finished: null,
};
const kind = (facts: Partial<MarkFacts>) => underTheMark({ ...none, ...facts }).kind;

test("the small bar is one card, the first of waiting, a failed install, a notification, a finished turn, installs that only report", () => {
  const all: Partial<MarkFacts> = {
    waiting: true,
    installs: failing,
    notification,
    finished,
  };
  expect(kind(all)).toBe("waiting");
  expect(kind({ ...all, waiting: false })).toBe("failedInstall");
  expect(kind({ ...all, waiting: false, installs: reporting })).toBe("notification");
  expect(kind({ finished, installs: reporting })).toBe("finished");
  expect(kind({ installs: reporting })).toBe("installing");
  expect(kind({})).toBe("none");
});

test("nothing shows while the first open has the screen, and installs step aside while Matter's agent is asked to fix them", () => {
  expect(kind({ shows: false, waiting: true, notification })).toBe("none");
  expect(kind({ installs: failing, installsStepAside: true, notification })).toBe("notification");
  expect(kind({ installs: reporting, installsStepAside: true })).toBe("none");
});

test("while the page itself asks on a phone, news and installs wait; what waits for an answer doesn't", () => {
  const asks = { asksInPlace: true };
  expect(kind({ ...asks, notification })).toBe("none");
  expect(kind({ ...asks, finished })).toBe("none");
  expect(kind({ ...asks, installs: reporting })).toBe("none");
  expect(kind({ ...asks, installs: failing })).toBe("none");
  expect(kind({ ...asks, waiting: true, finished })).toBe("waiting");
});

test("installs under way are read once; one that fails still asks", () => {
  expect(kind({ installs: reporting, installsRead: true })).toBe("none");
  expect(kind({ installs: failing, installsRead: true })).toBe("failedInstall");
});
