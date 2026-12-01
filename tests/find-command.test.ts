import { expect, test } from "vitest";
import { bindAll, matterCommands, resolve } from "../src/renderer/shortcuts/registry.ts";

const keyed = (more: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey", boolean>>) => ({
  key: "f",
  code: "KeyF",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...more,
});

test.each([true, false])(
  "Find is the command key and F, with nothing else held (Mac: %s)",
  (mac) => {
    const bound = bindAll(matterCommands(), []);
    const found = (more: Parameters<typeof keyed>[0]) =>
      resolve(keyed(more), bound, { inField: true, inShell: false }, mac)?.key;
    expect(found({ metaKey: mac, ctrlKey: !mac })).toBe("find");
    expect(found({ metaKey: !mac, ctrlKey: mac })).toBeUndefined();
    expect(found({ metaKey: true, ctrlKey: true })).toBeUndefined();
    expect(found({ metaKey: mac, ctrlKey: !mac, shiftKey: true })).toBeUndefined();
  },
);
