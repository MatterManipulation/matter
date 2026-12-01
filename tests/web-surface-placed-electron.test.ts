import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";
import { drawable, sockets, surface } from "./web-surface.ts";

describe.skipIf(!drawable)("a web surface in Electron, placed and moved", () => {
  describe("a page placed by Matter's engine", () => {
    // One run answers every test here: the first to ask starts it.
    // biome-ignore lint/suspicious/noExplicitAny: the scenario's own shape.
    let placed: Promise<Record<string, any>> | undefined;
    const placement = () => {
      placed ??= surface("placement", "engine").then((run) => {
        process.stdout.write(`moving-page placement: ${JSON.stringify(run)}\n`);
        return run;
      });
      return placed;
    };

    test("costs nothing at rest, under a clip, nor while text streams elsewhere", async () => {
      const run = await placement();
      expect(run.idle).toEqual({ frames: 0, writes: 0, reads: 0 });
      expect(run.stream).toEqual({ frames: 0, writes: 0, reads: 0 });
      // A layout that moves nothing reads the slot, and writes nothing.
      expect(run.still).toMatchObject({ frames: 0, writes: 0 });
      expect(run.crop.rest).toEqual({ frames: 0, writes: 0, reads: 0 });
    });

    test("follows its window in the same frame, and its window's content within two", async () => {
      const run = await placement();
      expect(run.drag).toEqual(Array.from({ length: 12 }, () => 0));
      expect(run.banner.at(-1)).toBe(0);
      for (const moved of run.scripted) expect(moved.errors.at(-1), moved.position).toBe(0);
      expect(run.clipped.at(-1)).toBe(0);
      expect(run.scrolled).toEqual({ scrolled: 60, error: 0 });
      // Wholly clipped away, then moved back into view by layout alone.
      expect(run.reenter).toEqual({ place: 0, crop: 0 });
    });

    test("waits out its window's own motion, and shows as it ends", async () => {
      const run = await placement();
      for (const motion of [run.flight, run.arrival])
        expect(motion).toEqual({ during: true, after: { parked: false, error: 0 } });
    });

    test("lands where an ancestor's transform slid it, and wakes for no animation that never ends", async () => {
      const run = await placement();
      expect(run.slide.after).toBe(0);
      expect(run.decorative).toEqual({ running: true, frames: 0, writes: 0, reads: 0 });
    });

    test("is cut to what its clipping ancestors leave in view, as they change", async () => {
      const run = await placement();
      for (const step of [run.crop.before, run.crop.grown, run.crop.back])
        expect(step).toEqual({ place: 0, crop: 0 });
      // Clipped away whole, it shows nothing of itself.
      expect(run.crop.gone.crop).toBe(0);
    });

    test("is cut where an ancestor's clip-path cuts its content, with no resize, and back", async () => {
      const run = await placement();
      expect(run.cut).toEqual({ cut: 120, back: 0 });
    });

    test("is out of the pointer's reach while its place is, and the press lands on what is under it", async () => {
      const run = await placement();
      expect(run.reach.inReach).toEqual({ page: 1, matter: [] });
      expect(run.reach.under).not.toBe("WEBVIEW");
      // What is inert is no target either: the press is its window's.
      expect(run.reach.outOfReach).toEqual({ page: 1, matter: ["settings"] });
      expect(run.reach.back).toEqual({ page: 2, matter: ["settings"] });
    });

    test("is stacked just above its own window: under a window in front, over one behind", async () => {
      const run = await placement();
      expect(run.stack).toEqual({ behind: "marketplace", inFront: "the page" });
    });

    test("is inside its window for a screen reader, though drawn outside it", async () => {
      const run = await placement();
      expect(run.readIn).toEqual(["First window"]);
    });

    test("moves between places, parks and comes back as the one guest, its page never loaded again", async () => {
      const run = await placement();
      expect(run.hit).toBe("WEBVIEW");
      for (const state of run.continuity) expect(state).toEqual(run.before);
      expect(run.leftBehind).toContain("Shown in Second window");
      for (const move of [run.moved, run.back, run.restored]) {
        expect(move.firstMs).toBeGreaterThan(0);
        expect(move.blankAfter).toBe(0);
      }
    });

    test("rests while no place shows it, and draws on, out of sight, where a place keeps it", async () => {
      const run = await placement();
      // At rest it keeps its size and draws no frame.
      expect(Math.min(...run.parked.size)).toBeGreaterThan(100);
      expect(run.parked.draws).toBe(0);
      // Kept out of sight it draws and gives its quark a picture, shows none of
      // itself and takes no pointer.
      expect(run.outOfSight.draws).toBeGreaterThan(0);
      expect(run.outOfSight.picture.width).toBeGreaterThan(0);
      expect(run.outOfSight.pixel).not.toEqual([0, 255, 0]);
      expect(run.outOfSight.hit).not.toBe("WEBVIEW");
      // It held the person's keys before, and gave them up as it went, as it
      // did when its window was put away.
      expect(run.outOfSight.focused).toEqual([true, false]);
      expect(run.outOfSight.putAway).toBe(false);
    });
  });

  test("sibling window bands cover a stationary guest, which parks and moves without reloading", async () => {
    const socketsBefore = sockets;
    const run = await surface("moves", "slots");
    expect(run.electron).toBe(createRequire(import.meta.url)("electron/package.json").version);
    expect(run.first).toMatchObject({ field: "typed", scroll: 1234, socket: 1 });
    expect(run.stacking.guestPress).toEqual({ host: [], guest: 1 });
    expect(run.stacking.frontPresses).toEqual(
      Array.from({ length: 3 }, () => ({ host: ["b"], guest: 0 })),
    );
    for (const name of ["glass", "edge", "corner", "shadow"]) {
      expect(run.stacking.stacked[name]).not.toEqual(run.stacking.uncovered[name]);
    }
    expect(run.over).toEqual({ pixel: [255, 0, 255], press: { host: ["over"], guest: 0 } });
    expect(run.parking.map((park: { name: string }) => park.name)).toEqual([
      "offscreen",
      "visibility",
      "display",
    ]);
    for (const park of run.parking) {
      expect(park.parkedMs).toBeGreaterThanOrEqual(5000);
      expect(park.restored.frames).toBeGreaterThan(0);
      expect(park.restored.samples).toBeGreaterThan(0);
    }
    const { origin, field, scroll, socket, revision, commits, guest } = run.first;
    for (const state of run.continuity)
      expect(state).toMatchObject({ origin, field, scroll, socket, revision, commits, guest });
    expect(sockets - socketsBefore).toBe(1);
    expect(run.raise.before).toEqual(run.raise.after);
    expect(run.raise.pixel).toEqual([0, 255, 0]);
    expect(run.move.geometry.x).toBeGreaterThan(run.raise.before.x);
    expect(run.move.state.size).not.toEqual(run.first.size);
    expect(run.move.oldPixel).not.toEqual([0, 255, 0]);
    expect(run.back.state.size).toEqual(run.first.size);
    expect(run.destroyed).toMatchObject({
      main: true,
      element: { event: "destroyed", connected: true },
      events: expect.arrayContaining(["destroyed"]),
    });
    process.stdout.write(
      `moving-page proof: ${JSON.stringify({
        platform: run.platform,
        electron: run.electron,
        backdropSamplesGuest: run.backdrop.changesGuestBoundary,
        parking: run.parking.map((park: Record<string, unknown>) => ({
          name: park.name,
          parkedMs: park.parkedMs,
          loadBefore: park.loadBefore,
          loadAfter: park.loadAfter,
          restored: park.restored,
        })),
        raise: run.raise.timing,
        move: run.move.timing,
        back: run.back.timing,
        ended: run.destroyed.events,
      })}\n`,
    );
  });
});
