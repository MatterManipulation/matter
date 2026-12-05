// A conversation's subagents on a phone, drawn for real: one line on the box,
// and the list it opens, one piece with the box.
import { expect, test } from "vitest";
import { noScreen, phonePage } from "./phone-page.ts";

type At = { top: number; bottom: number; left: number; right: number; height: number };
const CLEAR = "rgba(0, 0, 0, 0)";

test.skipIf(noScreen)(
  "on a phone a conversation's subagents at work are one line on its box, and the list it opens is one piece with the box and folds by its handle, its head or a swipe down",
  async () => {
    const { compact, sized: all } = await phonePage("phone-subagents");
    expect(compact).toBe(true);
    const keyboard = all.pop();
    // What asks keeps its room, its buttons in reach, and the open list gives way, its head whole.
    expect(keyboard.open).toBe("true");
    expect(keyboard.buttons.length).toBeGreaterThanOrEqual(2);
    for (const each of keyboard.buttons) expect(each).toMatchObject({ reached: true });
    expect(keyboard.card.top).toBeGreaterThanOrEqual(0);
    expect(keyboard.line.bottom).toBeLessThanOrEqual(keyboard.card.bottom);
    expect(keyboard.card.bottom).toBeLessThanOrEqual(keyboard.pending.top);
    for (const at of all) {
      const { rests, readUp } = at;
      const size = `${at.folded.page.width}x${at.folded.page.height}`;
      expect(rests.before, size).toMatchObject({ room: 0, under: 0, scrolls: true });
      // At its end, it rests there again however the list folds or shrinks.
      for (const after of [rests.pressed, rests.swiped]) expect(after, size).toEqual(rests.before);
      for (const during of [rests.open, rests.ended])
        expect(during, size).toMatchObject({ room: 0, under: 0, above: rests.before.above });
      // Read up, it stays where it was.
      expect(readUp.before.under, size).toBeGreaterThan(400);
      for (const after of [readUp.pressed, readUp.open, readUp.swiped, readUp.ended])
        expect(after, size).toMatchObject({ room: 0, at: readUp.before.at });
    }
    for (const at of all) {
      const { folded, asking, finished, many, failed, unfolded, working, swiped, pressed } = at;
      const { done, open } = at;
      const where = `${folded.page.width}x${folded.page.height}`;
      for (const read of [folded, asking, finished, many, failed, unfolded, working, done, open]) {
        expect(read.sideways, where).toBe(false);
        expect(read.line.overflows, where).toBe(false);
        // Over the box, never under it.
        expect(read.card.bottom, where).toBeLessThanOrEqual(read.composer.top + 0.5);
        for (const count of read.counts)
          expect([count.words, count.inView], where).toEqual([count.words, true]);
      }
      // Folded: one line a finger takes, with no card, no border and no list.
      for (const read of [folded, asking, finished, many, failed]) {
        expect(read.line.open, where).toBe("false");
        expect(read.card.height, where).toBe(40);
        expect(read.card.top, where).toBeLessThan(read.composer.top);
        expect([read.card.ground, read.line.ground], where).toEqual([CLEAR, CLEAR]);
        expect([read.card.border, read.rows.length, read.line.handle], where).toEqual([
          "0px",
          0,
          false,
        ]);
        // Marks overlap a little, then the words, the time and the chevron to the end.
        expect(read.line.time.right, where).toBeLessThanOrEqual(read.line.chevron.left);
        expect(read.line.chevron.right, where).toBeLessThanOrEqual(read.line.right);
      }
      expect(folded.line.words).toBe("4 at work");
      // One mark for each engine at work: two of Claude's are one.
      expect(folded.marks.map((each: { turns: boolean }) => each.turns)).toEqual(
        Array(3).fill(true),
      );
      for (const [index, mark] of folded.marks.slice(1).entries())
        expect(folded.marks[index].right - mark.left, where).toBeGreaterThan(0);
      // Who asks is first and ringed apart; so is who failed, and who just finished.
      expect(asking.line.words).toBe("Plain, true words asks you");
      expect(finished.line.words).toBe("A computer has an icon finished");
      expect(failed.line.words).toBe("3 failed");
      const rings = [asking, failed, finished].map((read) => read.marks[0]);
      expect(rings.map((each) => [each.state, each.turns])).toEqual([
        ["asking", false],
        ["failed", false],
        ["done", false],
      ]);
      expect(new Set([...rings, folded.marks[0]].map((each) => each.ring)).size).toBe(4);
      // However many work, one mark per engine, the words saying how many.
      expect(many.marks).toHaveLength(3);
      expect(many.line.words).toBe("9 at work");
      // Open, the box's own edge and ground, with nothing between them.
      for (const read of [unfolded, working]) {
        const { card, composer } = read as Record<
          "card" | "composer",
          At & Record<string, unknown>
        >;
        expect(Math.abs(card.bottom - composer.top), where).toBeLessThanOrEqual(0.5);
        expect([card.left, card.right], where).toEqual([composer.left, composer.right]);
        expect([card.border, card.line, card.ground], where).toEqual([
          composer.border,
          composer.line,
          composer.ground,
        ]);
        expect((card.radius as string[])[1], where).toBe("0px");
        expect((composer.radius as string[])[0], where).toBe("0px");
        expect(read.line, where).toMatchObject({ open: "true", handle: true, words: "4 at work" });
        // Its head is words alone: each row has its own mark.
        expect(read.marks, where).toEqual([]);
        expect(read.line.height, where).toBeGreaterThanOrEqual(40);
        // Never past half the conversation, its foot in it whole.
        expect(card.height, where).toBeLessThanOrEqual(read.log.height / 2 + 1);
        expect(read.foot.bottom, where).toBeLessThanOrEqual(card.bottom);
        expect(read.foot.height, where).toBeGreaterThanOrEqual(40);
        expect(read.stopAll.height, where).toBeGreaterThanOrEqual(40);
        for (const count of read.counts) expect(count.height, where).toBeGreaterThanOrEqual(20);
      }
      // Each at work: its name, under it what it does, its time, and a Stop in sight.
      expect(unfolded.rows.slice(0, 4).map((row: { now: boolean }) => row.now)).toEqual(
        Array(4).fill(true),
      );
      for (const row of unfolded.rows.slice(0, 4)) {
        expect(row, where).toMatchObject({ inside: true, stopSeen: true });
        expect(row.say.top, where).toBeGreaterThanOrEqual(row.name.bottom - 1);
        expect(row.height, where).toBe(50);
        expect(Math.min(row.stop.width, row.stop.height), where).toBeGreaterThanOrEqual(40);
        expect(row.time.right, where).toBeLessThanOrEqual(row.stop.left);
      }
      // The one on another computer shows its machine, a finger's target before its
      // time; a tap names it beside its status, another takes the name away.
      const [machine, named, unnamed] = at.machines;
      expect([machine.pressed, named.pressed, unnamed.pressed], where).toEqual([
        "false",
        "true",
        "false",
      ]);
      expect([machine.named, named.named, unnamed.named], where).toEqual([false, true, false]);
      for (const read of [machine, named]) {
        expect(Math.min(read.width, read.height), where).toBeGreaterThanOrEqual(40);
        expect(read.right, where).toBeLessThanOrEqual(read.time.left);
        expect(read.time.right, where).toBeLessThanOrEqual(read.stop.left);
        // A finger on its time presses the row, as before the machine stood beside it.
        expect(read.timePresses, where).toBe(
          "Open The person’s S23: why it takes so long to open a thread",
        );
      }
      // Its name shows whole, under its status where the row has no room beside it.
      expect([machine.height, unnamed.height], where).toEqual([50, 50]);
      expect([named.nameWhole, named.nameUnder], where).toEqual([true, true]);
      // A failure the line named opened the ended ones with it; their count folds them.
      expect(unfolded.rows.length, where).toBe(10);
      expect(working.rows.length, where).toBe(4);
      expect(unfolded.counts.map((count: { words: string }) => count.words)).toEqual([
        "9 finished",
        "4 stopped",
        "3 failed",
      ]);
      // A swipe down folds it from its head, its handle or a row, and a press on the handle too.
      expect(swiped.map((line: { open: string }) => line.open)).toEqual(
        Array(3).fill(["false", "true"]).flat(),
      );
      expect(pressed, where).toMatchObject({ open: "false", words: "4 at work" });
      // With none at work, its one line and, open, its card, as ever.
      expect(done.card.height, where).toBeLessThanOrEqual(44);
      expect(done.counts.map((count: { whole: boolean }) => count.whole)).toEqual([
        true,
        true,
        true,
      ]);
      expect(open.rows, where).toHaveLength(6);
      expect(open.composer.top - open.card.bottom, where).toBeGreaterThan(4);
    }
  },
);
