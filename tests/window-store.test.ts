import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { stripObject } from "../src/sdk/build/strip-object.ts";
import { windowStore } from "../src/ui/conversation/window-store.ts";

function storage() {
  const items = new Map<string, string>();
  return {
    items,
    get length() {
      return items.size;
    },
    key: (i: number) => [...items.keys()][i] ?? null,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  };
}
test("corrupt entries read as absent and cannot stop oldest-first eviction or its companion cleanup", () => {
  const kept = storage();
  const store = windowStore(
    "draft:",
    stripObject(Schema.Struct({ at: Schema.Finite, text: Schema.String })),
    2,
  );
  kept.setItem("draft:broken", "{");
  kept.setItem("other:keep", "x");
  expect(store.read("broken", kept)).toBeUndefined();
  const gone: string[] = [];
  store.write("new", { at: 10, text: "new" }, kept, (k) => gone.push(k));
  store.write("old", { at: 1, text: "old" }, kept, (k) => gone.push(k));
  store.write("middle", { at: 5, text: "middle" }, kept, (k) => gone.push(k));
  expect(gone).toEqual(["broken", "old"]);
  expect(store.keys(kept).sort()).toEqual(["middle", "new"]);
  expect(store.read("new", kept)?.text).toBe("new");
  expect(kept.getItem("other:keep")).toBe("x");
});
