import { expect, test } from "vitest";
import { saveArea, savedArea } from "../src/home/window-area.ts";
import { EMPTY_AREA, minied, moved, started } from "../src/renderer/window-area.ts";
import { storage as mapStorage } from "./map-storage.ts";
import { quarkWindow } from "./window-fixture.ts";

test("the small window and where the person moved it round-trip, and one that isn't open isn't read", () => {
  const storage = mapStorage();
  const area = moved(
    minied(started([quarkWindow("a"), quarkWindow("a", 2)]), "quark:a#2"),
    "quark:a#2",
    { x: 20, y: 30, width: 360, height: 240 },
  );
  saveArea(area, storage);
  expect(savedArea(storage)).toEqual(area);
  const key = "matter:ui:window-area:v1";
  const stored = JSON.parse(storage.getItem(key) ?? "{}");
  storage.setItem(key, JSON.stringify({ ...stored, mini: { id: "quark:gone" } }));
  expect(() => savedArea(storage)).toThrow(
    expect.objectContaining({ code: "WINDOW_AREA_UNREADABLE" }),
  );
});

test("a missing window-area record starts empty", () => {
  expect(savedArea({ getItem: () => null })).toEqual(EMPTY_AREA);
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
