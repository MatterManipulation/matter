import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { bundleMain, bundleShellPage, drawable, jsonLines, runElectron } from "./electron-page.ts";
import type { SmallBar } from "./fixtures/small-bar/page.tsx";

type Seen = ReturnType<SmallBar["now"]>;
type Look = Record<string, Seen> & { home: Seen };

// The small bar as the person sees it: all of Matter drawn over a computer
// that asks, tells and installs, in one Electron launch.
describe.skipIf(!drawable)("the small bar in Electron", () => {
  let measured: Record<"wide" | "two" | "phone" | "narrow" | "short" | "side", Look> & {
    warp: Awaited<ReturnType<SmallBar["warp"]>>;
    moved: Awaited<ReturnType<SmallBar["moved"]>>;
    atWork: Awaited<ReturnType<SmallBar["atWork"]>>;
  } & Record<"underMark" | "underPage" | "underOwn", Awaited<ReturnType<SmallBar["covered"]>>> &
    Record<
      "secretTyped" | "fieldsTyped" | "typedUpright",
      Awaited<ReturnType<SmallBar["typing"]>>
    > &
    Record<"answered" | "putAway" | "putAwayOnPhone", Awaited<ReturnType<SmallBar["leaves"]>>>;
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

  test("in a narrow window it opens over the title row, on a phone under the window's head, 12 px in from each side", () => {
    for (const [look, top] of [
      ["narrow", 2],
      ["phone", 64],
    ] as const)
      for (const scene of cards(measured[look])) {
        const { card } = seen(measured[look], scene);
        expect([scene, card.top, card.left, card.right]).toEqual([scene, top, 12, 348]);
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
    const heights = { wide: 860, phone: 760, narrow: 760, short: 380 } as const;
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

  test("a card's menu opens under its button, over nothing it asks, and on a phone from the page's foot; the reason to decline has a narrow card's width", () => {
    for (const look of [measured.wide, measured.narrow]) {
      const { menu, buttons, card } = seen(look, "more");
      const more = buttons.find(({ label }) => label === "More choices");
      expect(menu?.top).toBeGreaterThanOrEqual(more?.bottom ?? Number.POSITIVE_INFINITY);
      expect(menu?.left).toBeGreaterThanOrEqual(card.left);
    }
    const { menu, card } = seen(measured.phone, "more");
    expect(menu?.top).toBeGreaterThan(card.bottom);
    for (const look of [measured.phone, measured.narrow]) {
      const { why, card } = seen(look, "why");
      expect(why?.width).toBeGreaterThan(card.width * 0.85);
    }
  });

  test("a small notice is in the page's middle, and clear of the answers of a card as tall as the page", () => {
    for (const [look, width] of [
      [measured.wide, 1280],
      [measured.phone, 360],
      [measured.narrow, 360],
    ] as const) {
      const alone = look.toast?.toast;
      expect(((alone?.left ?? 0) + (alone?.right ?? 0)) / 2).toBeCloseTo(width / 2, 0);
      const { toast, buttons } = seen(look, "over");
      const allow = buttons.find(({ label }) => label === "Allow");
      expect(toast?.bottom).toBeLessThan(allow?.top ?? 0);
    }
  });

  test("the mark is in each card's place for it, and at home when none shows", () => {
    for (const look of [measured.wide, measured.narrow, measured.phone]) {
      for (const scene of cards(look)) {
        const { mark, seat, seated } = seen(look, scene);
        expect([scene, seated]).toEqual([scene, true]);
        expect(Math.abs((mark?.x ?? 0) - (seat?.x ?? 0)), scene).toBeLessThanOrEqual(1);
        // Its shapes' middle is drawn a little over its button's, which a phone's leaves behind.
        expect(Math.abs((mark?.y ?? 0) - (seat?.y ?? 0)), scene).toBeLessThanOrEqual(2);
      }
      expect(look.home).toMatchObject({ card: null, seated: false });
      // A small notice doesn't move it.
      expect(look.toast?.mark).toEqual(look.home.mark);
    }
  });

  test("on a phone its button stays in the bar at the foot, whatever card shows", () => {
    const { phone } = measured;
    expect(phone.home.button).toMatchObject({ left: 12, width: 52, height: 52, bottom: 752 });
    for (const scene of cards(phone)) expect(phone[scene]?.button).toEqual(phone.home.button);
  });

  test("on a phone a sheet the person opens is over the card, which takes no press until the sheet is gone, nor a second tap meant for it", () => {
    for (const { before, under, leaving, sinking, second, after } of [
      measured.underMark,
      measured.underPage,
      measured.underOwn,
    ]) {
      expect(before).toBe("Allow");
      expect(under).toMatch(/matter-sheet-scrim|matter-dialog-backdrop-btn/);
      expect(leaving).toBe(true);
      expect(sinking).not.toBe("Allow");
      expect(second).not.toBe("Allow");
      expect(after).toBe("Allow");
    }
  });

  test("on a phone a card stays over a dialog at work, which may wait on it, and the card's own sheet is over both", () => {
    const { dialog, card, mark, sheet } = measured.atWork;
    expect(card).toBeGreaterThan(dialog);
    expect(mark).toBeGreaterThan(card);
    expect(sheet).toBeGreaterThan(mark);
  });

  test("on a phone on its side, its keyboard up, a card takes the head's room, what is typed and an answer in view", () => {
    for (const { height, card, field, answers } of [measured.secretTyped, measured.fieldsTyped]) {
      expect(height).toBe(152);
      // Under the system's bar.
      expect(card?.top).toBe(28);
      expect(field?.top).toBeGreaterThanOrEqual(card?.top ?? Number.POSITIVE_INFINITY);
      expect(field?.bottom).toBeLessThanOrEqual(answers?.top ?? 0);
      expect(answers?.bottom).toBeLessThanOrEqual(card?.bottom ?? 0);
    }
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
    for (const { was, last, shows, moving, after } of [
      measured.answered,
      measured.putAway,
      measured.putAwayOnPhone,
    ]) {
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
