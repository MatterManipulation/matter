// A phone's dock drawn for real: at the foot of the side it is of, in the
// pill's own glass, words fading out over it. A real browser, since only its
// styles say so.
import { expect, test } from "vitest";
import { noScreen, phonePage } from "./phone-page.ts";

test.skipIf(noScreen)(
  "a compact page's dock stands at its side's foot, words fading over it until the end, and where there is none there is no band",
  async () => {
    const scene = await phonePage("phone-dock");
    const { body, rest, end, list, panel, none, solid } = scene;
    // At the foot, clear of the edges, what scrolls ending where its band begins.
    expect(rest.dock.height).toBeGreaterThanOrEqual(52);
    expect(rest.dock.height).toBeLessThanOrEqual(54);
    expect(body.bottom - rest.dock.bottom).toBeCloseTo(12, 0);
    expect([rest.dock.left, 360 - rest.dock.right]).toEqual([16, 16]);
    expect(rest.reached).toBe(true);
    expect(rest.bottom).toBeCloseTo(rest.foot, 0);
    for (const height of rest.controls) expect(height).toBeGreaterThanOrEqual(40);
    // Words fade out over it, and at the end the last row is whole above it.
    expect(rest.mask).toMatch(/calc\(100% - 24px\), rgba\(0, 0, 0, 0\)\)$/);
    expect(rest.fades).toBe("24px");
    expect(rest.beside).toBe("24px");
    expect(rest.clears).toBe("24px");
    expect(end.fades).toBe("0px");
    expect(end.last).toBeLessThanOrEqual(end.foot + 0.5);
    // The pill's glass, with no blur of its own, and whole where glass is.
    expect(rest.look.blur).toBe("none");
    expect(rest.look.background).toBe(rest.look.pill);
    expect(solid.alpha).toBe(1);
    // Why its act is off, over the dock, inside the page.
    expect(scene.said.bottom).toBeLessThanOrEqual(rest.dock.top);
    expect(scene.said.left).toBeGreaterThanOrEqual(0);
    expect(scene.said.right).toBeLessThanOrEqual(360);
    // The list's whole page has its own and not the page's, as the panel does.
    expect(list).toMatchObject({ reached: true, page: false, fades: "24px" });
    expect(list.bottom).toBeCloseTo(list.foot, 0);
    expect(body.bottom - list.dock.bottom).toBeCloseTo(12, 0);
    expect(panel).toMatchObject({ reached: true, page: false });
    expect(panel.scrolls).toEqual([expect.closeTo(panel.foot, 0)]);
    expect(body.bottom - panel.dock.bottom).toBeCloseTo(12, 0);
    // Settings' search is the pill itself, what it finds over the list above it.
    const { settings } = scene;
    // A page with a fade of its own keeps that one, whatever scrolls under the dock.
    expect(settings.fade.split("linear-gradient")).toHaveLength(3);
    expect(settings.dock.height).toBeCloseTo(52, 0);
    expect(body.bottom - settings.dock.bottom).toBeCloseTo(12, 0);
    expect(settings.field.right).toBeGreaterThan(settings.dock.right - 12);
    expect(settings.bottom).toBeCloseTo(settings.foot, 0);
    expect(settings).toMatchObject({ listed: true, over: true });
    expect(settings.dock.top - settings.hits.bottom).toBeCloseTo(7, 0);
    expect(settings.hits.left).toBeCloseTo(settings.dock.left + 1, 0);
    expect(settings.hits.top).toBeGreaterThanOrEqual(48);
    // Words in it start in from its edge and are cut short; a control is 40 px and round.
    const { parts } = scene;
    expect(parts.text - panel.dock.left).toBeCloseTo(17, 0);
    expect(parts).toMatchObject({ cut: true, dots: "ellipsis" });
    expect(parts.key.left).toBeGreaterThanOrEqual(parts.words.right);
    for (const each of [parts.key, rest.arrow]) {
      expect(each.height).toBe(40);
      expect(each.right - each.left).toBe(40);
      expect(each.radius).toBeGreaterThanOrEqual(20);
    }
    // A view as long as its words are leaves its dock its place.
    expect(scene.bare.body.bottom - scene.bare.dock.bottom).toBeCloseTo(12, 0);
    // None declared: no band, and nothing fades at the foot.
    expect(none.bottom).toBe(none.body);
    expect(none.marked).toBe(0);
    expect(none.mask).toBe("none");
    // The keyboard up, a phone on its side, and both: at the foot, words over it.
    const [keyboard, sideways, short, wide, ...searches] = scene.sized;
    for (const at of [keyboard, sideways, short]) {
      expect(at.reached).toBe(true);
      expect(at.body.bottom - at.dock.bottom).toBeGreaterThanOrEqual(4);
      expect(at.page.bottom).toBeCloseTo(at.foot, 0);
      // A menu on it is between its own head and the dock, whichever way it opens.
      expect(at.menu.top).toBeGreaterThanOrEqual(at.page.top);
      expect(at.menu.bottom).toBeLessThanOrEqual(at.foot);
    }
    expect(short.page.height).toBeGreaterThanOrEqual(44);
    // Room for panes: no dock, no foot and nothing faded.
    expect(wide.feet).toBe(0);
    expect(wide.dock).toBeUndefined();
    expect(wide.mask).toBe("none");
    // A menu on the page ends over its dock, its last choice whole and in full ink.
    expect(scene.menu.box.bottom).toBeLessThanOrEqual(scene.menu.foot);
    expect(scene.menu).toMatchObject({ whole: true, fades: "0px" });
    expect(scene.marks).toBe(0);
    // Back goes to the list from the page, and home from the list, which stays as it was.
    expect(scene.backs).toEqual([
      { list: true, home: false },
      { list: true, home: true },
    ]);
    // The panel's place stays as its dock comes and goes.
    expect([scene.undocked, scene.docked]).toEqual([200, 200]);
    // The sheet is over a notice, drawn again as it closes.
    expect(scene.notice.told).toBeGreaterThan(0);
    expect(scene.notice.over).toEqual({ drawn: false, sheet: true });
    // But what waits for an answer, a notification's consent among it.
    expect(scene.notice.asking).toEqual({ card: true, consent: true, notice: false });
    expect(scene.notice.after).toBe(true);
    // What Settings' search finds has the room there is, every row of it at rest whole.
    for (const at of searches) {
      const where = `${at.body.right}x${at.body.bottom}`;
      const room = at.dock.top - at.body.top;
      expect(at.rows, where).toBeGreaterThan(10);
      expect(at.height, where).toBe(44);
      expect(at.hits.top, where).toBeGreaterThanOrEqual(at.body.top);
      expect(at.cut, where).toBe(0);
      // No whole row more would have fitted, but for the most it is ever high.
      expect(at.whole, where).toBe(
        Math.max(1, Math.min(7, Math.floor((room - 8 - 4 - 10 + 1) / 45))),
      );
    }
  },
);
