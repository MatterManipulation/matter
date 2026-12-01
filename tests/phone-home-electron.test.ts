// Home's rows on a phone, drawn for real: what needs the person says so under
// its name, which keeps its room.
import { expect, test } from "vitest";
import { noScreen, phonePage } from "./phone-page.ts";

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  height: number;
}
interface Row {
  state: string;
  row: Box;
  name: Box;
  letters: number;
  says?: string;
  saysWhole?: boolean;
  saysInk?: string;
  saysAt?: Box;
  end: Box;
  endWords: string;
  endInk: string;
}

test.skipIf(noScreen)(
  "on a phone's home a row that needs the person says how under its name, its time at the end, and one at work is one line",
  async () => {
    const { sized } = await phonePage("phone-home");
    expect(sized).toHaveLength(2);
    for (const { width, sideways, rows } of sized as {
      width: number;
      sideways: boolean;
      rows: Row[];
    }[]) {
      const where = `${width}`;
      expect(sideways, where).toBe(false);
      expect(
        rows.map((row) => [row.state, row.says, row.endWords]),
        where,
      ).toEqual([
        ["approval", "Pending approval", "40m"],
        ["input", "Awaiting input", "12m"],
        ["failed", undefined, "18m"],
        ["waiting", undefined, "Waiting 21m"],
        ["working", undefined, "3m"],
      ]);
      for (const row of rows) {
        // Its time at the row's end, beside the name's middle.
        expect(row.row.right - row.end.right, where).toBeLessThanOrEqual(16);
        const middle = (box: Box) => (box.top + box.bottom) / 2;
        expect(Math.abs(middle(row.end) - middle(row.row)), where).toBeLessThanOrEqual(1);
        if (!row.saysAt) {
          expect(row.row.height, where).toBe(44);
          continue;
        }
        expect(row.saysAt.top, where).toBeGreaterThanOrEqual(row.name.bottom - 1);
        expect(row.saysAt.left, where).toBe(row.name.left);
        expect(row.row.height, where).toBeGreaterThanOrEqual(48);
        expect(row.saysWhole, where).toBe(true);
        expect(row.saysInk, where).toBe(row.endInk);
      }
      // A long name keeps its room, under what needs the person and what failed.
      expect(rows[0]?.letters, where).toBeGreaterThanOrEqual(20);
      expect(rows[2]?.letters, where).toBeGreaterThanOrEqual(20);
    }
  },
);
