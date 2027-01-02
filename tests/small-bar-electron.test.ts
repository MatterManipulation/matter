import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { bundleMain, bundleShellPage, drawable, jsonLines, runElectron } from "./electron-page.ts";
import type { SmallBar } from "./fixtures/small-bar/page.tsx";

type Seen = ReturnType<SmallBar["now"]>;
/** The news a line of it tells. */
const LINES = ["news", "finished", "installing", "failed", "failedTwo"];
type Look = Record<string, Seen> & { home: Seen };

// The small bar as the person sees it: all of Matter drawn over a computer
// that asks, tells and installs, in one Electron launch.
describe.skipIf(!drawable)("the small bar in Electron", () => {
  let measured: Record<"wide" | "two" | "phone" | "narrow" | "short" | "side" | "atHome", Look> & {
    warp: Awaited<ReturnType<SmallBar["warp"]>>;
    moved: Awaited<ReturnType<SmallBar["moved"]>>;
    atWork: Awaited<ReturnType<SmallBar["atWork"]>>;
    sunk: Awaited<ReturnType<SmallBar["sinks"]>>;
    beside: {
      scene: string;
      tight: ReturnType<SmallBar["besideNow"]>;
      whole: ReturnType<SmallBar["besideNow"]>;
    }[];
    least: ReturnType<SmallBar["besideNow"]>;
    seconds: ({ scene: string; by: string } & Awaited<ReturnType<SmallBar["taken"]>>)[];
    newsTaps: Record<"early" | "late", ReturnType<SmallBar["newsNow"]>>;
    overBox: Awaited<ReturnType<SmallBar["overBox"]>>;
    homeSunk: Awaited<ReturnType<SmallBar["sinks"]>>;
  } & Record<
      "atHomeLines" | "homeSideLines",
      Record<string, Awaited<ReturnType<SmallBar["overHome"]>>>
    > &
    Record<"underMark" | "underPage", Awaited<ReturnType<SmallBar["covered"]>>> &
    Record<"typedUpright", Awaited<ReturnType<SmallBar["typing"]>>> & {
      typed: (ReturnType<SmallBar["typedNow"]> & { scene: string })[];
      turned: ReturnType<SmallBar["typedNow"]>;
    } & Record<"answered" | "putAway", Awaited<ReturnType<SmallBar["leaves"]>>>;
  let folder = "";
  let stop: (() => Promise<void>) | undefined;
  afterAll(async () => {
    await stop?.();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "matter-small-bar-"));
    await Promise.all([
      bundleShellPage("tests/fixtures/small-bar/page.tsx", join(folder, "page.js")),
      bundleMain("tests/fixtures/small-bar/main.ts", join(folder, "main.cjs")),
      writeFile(
        join(folder, "page.html"),
        '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="page.css"><script defer src="page.js"></script>',
      ),
    ]);
    const output = await runElectron(
      ["--force-device-scale-factor=1", join(folder, "main.cjs"), join(folder, "page.html")],
      {},
      (end) => {
        stop = end;
      },
    );
    [measured] = jsonLines(output, "BAR ");
  });
  const seen = (look: Look, scene: string): Seen & { card: NonNullable<Seen["card"]> } => {
    const now = look[scene];
    if (!now?.card) throw new Error(`No card for ${scene}`);
    return { ...now, card: now.card };
  };
  const cards = (look: Look) =>
    Object.keys(look).filter((each) => !["home", "toast"].includes(each));

  test("every card is centred in the same place, 560 wide, over the title row's middle; under the headers with two windows side by side", () => {
    for (const scene of cards(measured.wide)) {
      const { card } = seen(measured.wide, scene);
      expect([scene, card.top, card.left, card.width]).toEqual([scene, 11, 360, 560]);
    }
    expect(seen(measured.two, "command").card).toMatchObject({ top: 54, left: 360, width: 560 });
    expect(measured.wide.toast?.toast).toMatchObject({ top: 11 });
  });

  test("in a narrow window it opens over the title row, 12 px in from each side", () => {
    for (const scene of cards(measured.narrow)) {
      const { card } = seen(measured.narrow, scene);
      expect([scene, card.top, card.left, card.right]).toEqual([scene, 2, 12, 348]);
    }
  });

  test("on a phone what waits is at the page's foot in the bar's place, news is one line over the bar, and neither has a place for the mark", () => {
    const { phone } = measured;
    for (const scene of [
      "command",
      "long",
      "endless",
      "fields",
      "secret",
      "theme",
      "turnOn",
      "wide",
    ]) {
      const { card, foot, thing, stated, cut } = seen(phone, scene);
      expect(cut, scene).toBe(false);
      // As tall as what it states, and no more; choices are buttons.
      if (scene !== "wide") expect((thing?.bottom ?? 0) - stated, scene).toBeLessThanOrEqual(8);
      expect([scene, card.left, card.right, card.bottom]).toEqual([scene, 8, 352, 752]);
      // About 60 % of the page at the most, its foot whole under what scrolls.
      expect(card.height, scene).toBeLessThanOrEqual(760 * 0.6 + 1);
      expect(foot?.bottom, scene).toBeLessThanOrEqual(card.bottom);
      expect(thing?.bottom, scene).toBeLessThanOrEqual((foot?.top ?? 0) + 1);
    }
    for (const scene of LINES) {
      const { card } = seen(phone, scene);
      expect([scene, card.left, card.right, card.bottom]).toEqual([scene, 12, 348, 760 - 72]);
      expect(card.height, scene).toBeLessThanOrEqual(84);
    }
    expect(seen(phone, "news").card.height).toBe(64);
    // The mark is in its circle, whatever shows.
    for (const scene of cards(phone)) {
      expect(phone[scene]).toMatchObject({ seat: null, seated: false });
      expect(phone[scene]?.button).toEqual(phone.home.button);
    }
    expect(phone.home.button).toMatchObject({ left: 12, width: 52, height: 52, bottom: 752 });
  });

  test("on a phone's home a line of news lies on nothing: home keeps its room over the tiles, and scrolls whole where it is short of it", () => {
    for (const [name, look] of [
      ["upright", measured.atHomeLines],
      ["side", measured.homeSideLines],
    ] as const)
      for (const scene of LINES) {
        const said = look[scene];
        if (!said) throw new Error(`No line for ${scene}`);
        const { without, start, end } = said;
        for (const { line, activity, lines, tiles } of [start, end]) {
          const at = `${scene} ${name}`;
          expect(tiles?.height, at).toBeGreaterThan(80);
          expect(line?.bottom, at).toBeCloseTo((tiles?.top ?? 0) - 8, 0);
          expect(line?.top, at).toBeGreaterThanOrEqual(activity?.bottom ?? 760);
          expect(line?.top, at).toBeGreaterThanOrEqual(lines?.bottom ?? 760);
        }
        // Its tiles stay where they were; what needs the person gives the room, and scrolls.
        if (name === "upright") expect(start.tiles, scene).toEqual(without);
        // At its end all of them, over the bar.
        expect(end.tiles?.bottom, scene).toBeLessThanOrEqual(name === "side" ? 296 : 688);
        expect(end.rows, scene).toBe(3);
        expect(end.last?.bottom, scene).toBeLessThanOrEqual(end.activity?.bottom ?? 0);
      }
    expect(seen(measured.atHome, "turnOn").card.bottom).toBe(752);
    // Put away, it sinks from where it stood.
    const { was, tops, after } = measured.homeSunk;
    expect(tops.length).toBeGreaterThan(3);
    expect(tops[0]).toBeGreaterThanOrEqual(was?.top ?? 0);
    expect(tops[0]).toBeLessThan(760 - 72 - 64);
    expect(tops).toEqual(tops.toSorted((a, b) => a - b));
    expect(tops.at(-1)).toBeGreaterThan(600);
    expect(after).toBeNull();
  });

  test("on a phone with no room for what is asked the card is its foot, with nothing to answer by, and whole again with the room", () => {
    expect(measured.beside).toHaveLength(3);
    for (const { scene, tight, whole } of measured.beside) {
      expect(tight.presses, scene).toEqual(["Put away", "Open Move sign-in to passkeys"]);
      expect(tight.thing, scene).toBe(0);
      expect(tight.card?.bottom, scene).toBeLessThanOrEqual((tight.dock?.top ?? 0) - 8);
      expect(tight.who?.bottom, scene).toBeLessThanOrEqual(tight.card?.bottom ?? 0);
      expect(tight.who?.height, scene).toBeGreaterThanOrEqual(40);
      expect(whole.same, scene).toBe(true);
      expect(whole.thing, scene).toBeGreaterThanOrEqual(42);
      expect(whole.presses, scene).toContain("Decline");
      if (scene === "long") expect(whole.presses).toContain("Allow");
    }
  });

  test("on a phone with less room than that the foot has all there is between the system's bar and the box, its mark and both lines whole", () => {
    const { presses, card, ring, name, says, dock } = measured.least;
    expect(presses).toEqual(["Open Move sign-in to passkeys"]);
    expect(card?.top).toBeGreaterThanOrEqual(24);
    expect(card?.bottom).toBeLessThanOrEqual(dock?.top ?? 0);
    expect(card?.height).toBeGreaterThanOrEqual(43);
    for (const part of [ring, name, says]) {
      expect(part?.top).toBeGreaterThanOrEqual(card?.top ?? Number.POSITIVE_INFINITY);
      expect(part?.bottom).toBeLessThanOrEqual(card?.bottom ?? 0);
    }
  });

  test("on a phone nothing under a card that was answered, or went by itself, takes a second tap, the rest of the page does, and a card put away leaves its place at once", () => {
    expect(measured.seconds).toHaveLength(8);
    for (const { scene, by, gone, page, left } of measured.seconds) {
      const at = `${scene} by ${by}`;
      expect(gone, at).toBe(true);
      expect(left, at).toBe(0);
      const [first, ...more] = page;
      if (by === ".hand-card-grip" || by === "Put away") {
        // At 300 ms where it was, elsewhere, and at 900 ms.
        expect(page, at).toHaveLength(3);
        continue;
      }
      expect(first, at).toBe(200);
      expect(more, at).toHaveLength(1);
      expect(more[0], at).toBeGreaterThan(400);
    }
  });

  test("on a phone a line of news takes no press as it comes, where a second tap may be, and opens at one after", () => {
    const { early, late } = measured.newsTaps;
    expect(early).toEqual({ pressed: [null], shows: true });
    expect(late.pressed).toEqual([null, expect.stringMatching(/^Open /)]);
    expect(late.shows).toBe(false);
  });

  test("on a phone a tall card over the message box ends under the system's bar, with its grip, its first lines and the edges behind it", () => {
    const { behind, card, grip, thing, dock } = measured.overBox;
    expect(behind).toBe("2");
    expect(card?.bottom).toBe((dock?.top ?? 0) - 8);
    // The edge furthest behind is 14 px over it.
    expect((card?.top ?? 0) - 14).toBeGreaterThanOrEqual(62);
    expect(grip?.top).toBeGreaterThanOrEqual(card?.top ?? 0);
    expect(thing?.height).toBeGreaterThan(100);
  });

  test("on a phone the circles are 46 px, never cut, and in the same place on every card that has both", () => {
    for (const look of [measured.phone, measured.short, measured.side])
      for (const scene of ["command", "long", "endless", "secret", "theme"]) {
        if (!look[scene]) continue;
        const { buttons, card } = seen(look, scene);
        const [no, yes] = buttons.slice(-2);
        for (const circle of [no, yes])
          expect(circle, scene).toMatchObject({ width: 46, height: 46 });
        expect(card.right - (yes?.right ?? 0), scene).toBe(13);
        expect((yes?.left ?? 0) - (no?.right ?? 0), scene).toBe(8);
        expect(yes?.bottom, scene).toBeLessThan(card.bottom);
      }
  });

  test("a short question is two rows, its answers beside what it asks; a long one is whole, its answers under it", () => {
    const short = seen(measured.wide, "command");
    const answer = (now: Seen, label: string) =>
      now.buttons.find((button) => button.label === label);
    expect(short.card.height).toBeLessThanOrEqual(90);
    const long = seen(measured.wide, "long");
    const bottom = (now: Seen) => now.exact?.bottom ?? 0;
    expect(answer(short, "Allow")?.top).toBeLessThan(bottom(short));
    // Their row has its width, so nothing of a longer one shows beside them.
    expect(long.answers?.top).toBeGreaterThanOrEqual(bottom(long));
    expect(long.answers).toMatchObject({ left: long.exact?.left, right: long.exact?.right });
    // One row of news.
    for (const scene of ["news", "finished", "installing"])
      expect([scene, seen(measured.wide, scene).card.height]).toEqual([scene, 42]);
  });

  test("a card is never taller than the page, and its head and its answers stay in sight however long it is", () => {
    const heights = { wide: 860, narrow: 760 } as const;
    for (const [look, height] of Object.entries(heights))
      for (const scene of cards(measured[look as keyof typeof heights])) {
        const now = seen(measured[look as keyof typeof heights], scene);
        const name = `${look} ${scene}`;
        expect(now.card.bottom, name).toBeLessThanOrEqual(height);
        expect(now.head?.top, name).toBeLessThanOrEqual(now.card.top + 2);
        for (const button of now.buttons.filter(({ label }) =>
          /^(Open|Put away|Dismiss|Decline|Allow|Send|Sign in|Use it)$/.test(label ?? ""),
        )) {
          expect(button.bottom, `${name}: ${button.label}`).toBeLessThanOrEqual(now.card.bottom);
          expect(button.right, `${name}: ${button.label}`).toBeLessThanOrEqual(now.card.right);
        }
      }
  });

  test("a card's menu opens under its button, over nothing it asks; the reason to decline has a narrow card's width", () => {
    for (const look of [measured.wide, measured.narrow]) {
      const { menu, buttons, card } = seen(look, "more");
      const more = buttons.find(({ label }) => label === "More choices");
      expect(menu?.top).toBeGreaterThanOrEqual(more?.bottom ?? Number.POSITIVE_INFINITY);
      expect(menu?.left).toBeGreaterThanOrEqual(card.left);
    }
    const { why, card } = seen(measured.narrow, "why");
    expect(why?.width).toBeGreaterThan(card.width * 0.85);
  });

  test("a small notice is in the page's middle, and clear of the answers of a card as tall as the page", () => {
    for (const [look, width] of [
      [measured.wide, 1280],
      [measured.phone, 360],
      [measured.narrow, 360],
    ] as const) {
      const alone = look.toast?.toast;
      expect(((alone?.left ?? 0) + (alone?.right ?? 0)) / 2).toBeCloseTo(width / 2, 0);
      // The phone's card is at the page's other end.
      if (look === measured.phone) continue;
      const { toast, buttons } = seen(look, "over");
      const allow = buttons.find(({ label }) => label === "Allow");
      expect(toast?.bottom).toBeLessThan(allow?.top ?? 0);
    }
  });

  test("the mark is in each card's place for it, and at home when none shows", () => {
    for (const look of [measured.wide, measured.narrow]) {
      for (const scene of cards(look)) {
        const { mark, seat, seated } = seen(look, scene);
        expect([scene, seated]).toEqual([scene, true]);
        expect(Math.abs((mark?.x ?? 0) - (seat?.x ?? 0)), scene).toBeLessThanOrEqual(1);
        expect(Math.abs((mark?.y ?? 0) - (seat?.y ?? 0)), scene).toBeLessThanOrEqual(2);
      }
      expect(look.home).toMatchObject({ card: null, seated: false });
      // A small notice doesn't move it.
      expect(look.toast?.mark).toEqual(look.home.mark);
    }
  });

  test("on a phone a sheet the person opens is over the card, which takes no press until the sheet is gone, nor a second tap meant for it", () => {
    for (const { before, under, leaving, sinking, second, after } of [
      measured.underMark,
      measured.underPage,
    ]) {
      expect(before).toBe("Allow");
      expect(under).toBe("sheet");
      expect(leaving).toBe(true);
      expect(sinking).not.toBe("Allow");
      expect(second).not.toBe("Allow");
      expect(after).toBe("Allow");
    }
  });

  test("on a phone a card stays over a dialog at work, which may wait on it", () => {
    expect(measured.atWork.card).toBeGreaterThan(measured.atWork.dialog);
  });

  test("on a phone on its side what is typed and the foot are whole over its keyboard, however little it leaves, and as the phone turns", () => {
    expect(measured.typed.map(({ height }) => height)).toEqual([
      150, 162, 191, 220, 150, 162, 191, 220,
    ]);
    for (const { scene, height, card, field, foot } of [
      ...measured.typed,
      { scene: "turned", ...measured.turned },
    ]) {
      const at = `${scene} at ${height}`;
      // Under the system's bar.
      expect(card?.top, at).toBeGreaterThanOrEqual(26);
      expect(field?.top, at).toBeGreaterThanOrEqual(card?.top ?? Number.POSITIVE_INFINITY);
      expect(field?.bottom, at).toBeLessThanOrEqual((foot?.top ?? 0) + 1);
      expect(foot?.bottom, at).toBeLessThanOrEqual(card?.bottom ?? 0);
      expect(card?.bottom, at).toBeLessThanOrEqual(height);
    }
  });

  test("on a phone a card put away sinks, as a sheet does, and is gone", () => {
    const { was, tops, after } = measured.sunk;
    expect(tops).toEqual([...tops].sort((one, other) => one - other));
    expect(tops.at(-1)).toBeGreaterThan((was?.top ?? 0) + 40);
    expect(after).toBeNull();
  });

  test("on a phone the mark's circle steps aside for what is typed in a card, as for every field", () => {
    expect(measured.typedUpright.circle).toEqual([true, false]);
  });

  test("the mark warps: it folds where it is, leaning towards where it goes, and opens there from that side, never drawn between", () => {
    const { home, seat, seen: frames } = measured.warp;
    expect(new Set(frames.map(({ x }) => x))).toEqual(new Set([home, seat]));
    // Closed to a point as it leaves each place, whole again once there.
    const leaves = frames.flatMap(({ x }, at) => (at > 0 && x !== frames[at - 1]?.x ? [at] : []));
    expect(leaves).toHaveLength(2);
    for (const at of leaves) expect(frames[at]?.open).toBeLessThan(0.75);
    // Right out of home and into the card, left out of the card and into home;
    // a small part of the way each time.
    const [there = 0, back = 0] = leaves;
    const leans = (from: number, to: number) => frames.slice(from, to).map(({ lean }) => lean);
    const [out, into, away, homeward] = [
      leans(0, there),
      leans(there, there + 4),
      leans(back - 4, back),
      leans(back, back + 4),
    ];
    expect(Math.max(...out)).toBeGreaterThan(0);
    expect(Math.min(...into)).toBeLessThan(0);
    expect(Math.min(...away)).toBeLessThan(0);
    expect(Math.max(...homeward)).toBeGreaterThan(0);
    for (const { lean } of frames) expect(Math.abs(lean)).toBeLessThan((seat - home) / 8);
    expect(frames.at(-1)).toEqual({ x: home, open: 1, lean: 0 });
  });

  test("a card answered or put away fades once, all of it as one, a little upwards, and is gone", () => {
    for (const { was, last, shows, moving, after } of [measured.answered, measured.putAway]) {
      // Never back once it goes.
      expect(shows).toEqual([...shows].sort((one, other) => other - one));
      expect(shows.at(-1)).toBeLessThan(0.6);
      expect(last?.top).toBeLessThan(was?.top ?? 0);
      expect(last?.left).toBeGreaterThan(was?.left ?? 0);
      // The card's own fade: nothing in it arrives again.
      expect(moving).toBe(1);
      expect(after).toBeNull();
    }
  });

  test("the mark stays in its card's place as a second window moves the card, and over the card under a dialog", () => {
    const { before, after, layers } = measured.moved;
    expect([before.card?.top, after.card?.top]).toEqual([11, 54]);
    expect(Math.abs((after.mark?.y ?? 0) - (after.seat?.y ?? 0))).toBeLessThanOrEqual(1);
    expect(layers.card).toBeGreaterThan(layers.scrim);
    expect(layers.mark).toBeGreaterThan(layers.card);
  });
});
