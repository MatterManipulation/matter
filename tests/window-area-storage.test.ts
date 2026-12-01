import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { saveArea, savedArea } from "../src/home/window-area.ts";
import {
  EMPTY_AREA,
  minied,
  moved,
  started,
  withEndPanel,
  withEndPanelWidth,
} from "../src/renderer/window-area.ts";
import { computersOf, quarkWindow } from "./window-fixture.ts";

// Written by saveArea at ab4528c (main before end panels), and checked
// against that commit's restoredArea when the fixture was generated.
const mainRecord = JSON.parse(
  readFileSync(new URL("./fixtures/window-area-main.json", import.meta.url), "utf8"),
);
/** That record completed to the current format. */
const currentRecord = {
  ...mainRecord,
  computers: computersOf(["quark:a", "quark:a#2", "quark:b"]),
  endPanelCollapsed: {},
  endPanelWidths: {},
  away: null,
  mini: null,
  home: false,
};

test("records missing any required field are refused, and the current shape reads whole", () => {
  expect(() => savedArea({ getItem: () => JSON.stringify(mainRecord) })).toThrow(
    expect.objectContaining({ code: "WINDOW_AREA_UNREADABLE" }),
  );
  for (const field of [
    "computers",
    "endPanelCollapsed",
    "endPanelWidths",
    "away",
    "mini",
    "home",
  ] as const) {
    const { [field]: _, ...missing } = currentRecord;
    expect(() => savedArea({ getItem: () => JSON.stringify(missing) }), field).toThrow(
      expect.objectContaining({ code: "WINDOW_AREA_UNREADABLE" }),
    );
  }
  expect(savedArea({ getItem: () => JSON.stringify(currentRecord) })).toEqual({
    ...currentRecord,
    endPanelCollapsed: [],
  });
});

test("the small window and where the person moved it round-trip, and one that isn't open isn't read", () => {
  let stored: string | null = null;
  const storage = {
    getItem: () => stored,
    setItem: (_key: string, value: string) => {
      stored = value;
    },
  };
  const area = moved(
    minied(started([quarkWindow("a"), quarkWindow("a", 2)]), "quark:a#2"),
    "quark:a#2",
    { x: 20, y: 30, width: 360, height: 240 },
  );
  saveArea(area, storage);
  expect(savedArea(storage)).toEqual(area);
  stored = JSON.stringify({ ...JSON.parse(stored ?? "{}"), mini: { id: "quark:gone" } });
  expect(() => savedArea(storage)).toThrow(
    expect.objectContaining({ code: "WINDOW_AREA_UNREADABLE" }),
  );
});

test("end-panel maps keep each window's choices", () => {
  for (const { fields, collapsed, widths } of [
    { fields: {}, collapsed: [], widths: {} },
    {
      fields: { endPanelCollapsed: { "quark:a": false, "quark:closed": true } },
      collapsed: ["quark:closed"],
      widths: {},
    },
    { fields: { endPanelWidths: { "quark:a": 340 } }, collapsed: [], widths: { "quark:a": 340 } },
    {
      fields: { endPanelCollapsed: { "quark:a": true }, endPanelWidths: { "quark:a#2": 300 } },
      collapsed: ["quark:a"],
      widths: { "quark:a#2": 300 },
    },
  ]) {
    expect(savedArea({ getItem: () => JSON.stringify({ ...currentRecord, ...fields }) })).toEqual({
      ...currentRecord,
      endPanelCollapsed: collapsed,
      endPanelWidths: widths,
    });
  }
});

test("a missing window-area record starts empty, and current choices round-trip", () => {
  let stored: string | null = null;
  const storage = {
    getItem: () => stored,
    setItem: (_key: string, value: string) => {
      stored = value;
    },
  };
  expect(savedArea(storage)).toEqual(EMPTY_AREA);
  const area = withEndPanel(
    withEndPanelWidth(started([quarkWindow("a")]), "quark:a", 340),
    "quark:a",
    true,
  );
  saveArea(area, storage);
  expect(savedArea(storage)).toEqual(area);
});

test("unreadable storage and failed writes surface coded failures and leave the saved data alone", () => {
  let stored = "unreadable";
  const storage = {
    getItem: () => stored,
    setItem: (_key: string, value: string) => {
      stored = value;
    },
  };
  expect(() => savedArea(storage)).toThrow(
    expect.objectContaining({ code: "WINDOW_AREA_UNREADABLE" }),
  );
  expect(stored).toBe("unreadable");
  expect(() => saveArea({ ...EMPTY_AREA, endPanelWidths: { a: -5 } }, storage)).toThrow(
    expect.objectContaining({ code: "WINDOW_AREA_WRITE_FAILED" }),
  );
  expect(stored).toBe("unreadable");
  expect(() =>
    saveArea(EMPTY_AREA, {
      setItem: () => {
        throw new Error("Disk full");
      },
    }),
  ).toThrow(expect.objectContaining({ code: "WINDOW_AREA_WRITE_FAILED" }));
});

test("a record whose window in front isn't one of its open windows can't be read", () => {
  // A window it knows, Matter's own, that isn't open.
  const record = { ...mainRecord, active: "marketplace" };
  expect(() => savedArea({ getItem: () => JSON.stringify(record) })).toThrow(
    expect.objectContaining({ code: "WINDOW_AREA_UNREADABLE" }),
  );
});
