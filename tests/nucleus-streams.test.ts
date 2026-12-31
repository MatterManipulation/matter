import { describe, expect, it } from "vitest";
import {
  arrive,
  createStreams,
  inkFor,
  type MarkState,
  markHit,
  markLayout,
  STAGE_MARK_WIDTH,
  settled,
  shapeFor,
  turnTo,
} from "../src/renderer/nucleus-streams.ts";
import { MARK_SIZE } from "../src/sdk/appearance.ts";

const resting: MarkState = {
  working: false,
  waiting: false,
  notified: false,
  trouble: undefined,
  pointing: false,
  dictation: undefined,
};

describe("what the mark shows", () => {
  it("shapes what Matter is doing, waiting first, and colours whether it needs the person", () => {
    expect([shapeFor(resting), inkFor(resting)]).toEqual(["galaxy", "accent"]);
    const working = { ...resting, working: true };
    expect([shapeFor(working), inkFor(working)]).toEqual(["blackHole", "accent"]);
    const waiting = { ...working, waiting: true, trouble: "danger" as const };
    expect([shapeFor(waiting), inkFor(waiting)]).toEqual(["pulsar", "warn"]);
    // An install that failed waits too, in red.
    const broken = { ...working, waiting: "failed" as const };
    expect([shapeFor(broken), inkFor(broken)]).toEqual(["pulsar", "danger"]);
    // Trouble that can wait for the menu keeps the shape and tints it.
    const failed = { ...working, trouble: "danger" as const };
    expect([shapeFor(failed), inkFor(failed)]).toEqual(["blackHole", "danger"]);
    // A note not seen yet tints it too, under any trouble.
    const notified = { ...resting, notified: true };
    expect([shapeFor(notified), inkFor(notified)]).toEqual(["galaxy", "warn"]);
    expect(inkFor({ ...notified, trouble: "danger" })).toBe("danger");
    // Dictation turns it into a star over anything else: red while it listens.
    const listening = { ...waiting, dictation: "listening" as const };
    expect([shapeFor(listening), inkFor(listening)]).toEqual(["star", "danger"]);
    const writing = { ...waiting, dictation: "writing" as const };
    expect([shapeFor(writing), inkFor(writing)]).toEqual(["star", "accent"]);
  });
});

describe("where the mark takes the pointer", () => {
  it("is the title row alone, so the windows it is drawn over take their own clicks", () => {
    const row = 40;
    for (const size of [MARK_SIZE.max, STAGE_MARK_WIDTH])
      for (const growth of [1, 1.3]) {
        const { extent } = markLayout(size, growth);
        const hit = markHit(size, growth, row);
        // Drawn past the row's foot, it is clicked only above it, at its full width.
        expect(extent.top + extent.height).toBeGreaterThan(row);
        expect(hit.top + hit.height).toBe(row);
        expect(hit.width).toBe(extent.width);
      }
  });
});

it("opened out of a point, the mark is already what it was turning to", () => {
  const streams = createStreams(10);
  turnTo(streams, { shape: "pulsar", ink: "warn", growth: 1 }, 20);
  expect(settled(streams, 20.1)).toBe(false);
  arrive(streams, 20.1);
  expect(settled(streams, 20.1)).toBe(true);
  expect(streams.shape).toBe("pulsar");
});
