import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { uiMismatch } from "../src/renderer/quark-runtime.tsx";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";

const views = defineViews({
  list: { title: "List", params: Schema.Struct({}) },
  entry: { title: "Entry", params: Schema.Struct({ id: Schema.String }), parent: "list" },
});
const window = { title: "List", width: 400, height: 300 };

test("a UI loads only from defineUi, with the views the build read", () => {
  const viewed = defineUi({ views, components: { list: () => null, entry: () => null } });
  expect(uiMismatch(viewed, { window, views: viewsManifest(views) })).toBeUndefined();
  expect(
    uiMismatch(oneScreen({ View: () => null }), { window, views: ONE_SCREEN_VIEWS }),
  ).toBeUndefined();
  // Not made by defineUi.
  expect(uiMismatch({ View: () => null }, { window })).toContain("defineUi");
  // Views other than the build read, as when the views argument is left out.
  expect(
    uiMismatch(oneScreen({ View: () => null }), { window, views: viewsManifest(views) }),
  ).toContain("views");
});

test("a UI has a component for exactly the settings pages and backgrounds quark.json names", () => {
  const page = () => null;
  const manifest = {
    settingsPages: [{ id: "key", title: "Key" }],
    backgrounds: [{ name: "sky", title: "Sky" }],
  };
  expect(
    uiMismatch(defineUi({ settingsPages: { key: page }, backgrounds: { sky: page } }), manifest),
  ).toBeUndefined();
  // A page quark.json names, which defineUi draws nothing for.
  expect(uiMismatch(defineUi({ backgrounds: { sky: page } }), manifest)).toContain("key");
  // A page defineUi draws, which quark.json no longer names.
  expect(
    uiMismatch(
      defineUi({ settingsPages: { key: page, account: page }, backgrounds: { sky: page } }),
      manifest,
    ),
  ).toContain("account");
  expect(
    uiMismatch(
      defineUi({ settingsPages: { key: page }, backgrounds: { sky: page, sea: page } }),
      manifest,
    ),
  ).toContain("sea");
  // A window needs a place to draw.
  expect(uiMismatch(defineUi({}), { window })).toContain("no place");
  // A place needs a window.
  expect(uiMismatch(oneScreen({ View: page }), { views: ONE_SCREEN_VIEWS })).toContain(
    "opens no window",
  );
});

test("a UI's views must be the ones the build read, not only of the same names", () => {
  const other = defineViews({
    list: { title: "List", params: Schema.Struct({}) },
    entry: { title: "Entry", params: Schema.Struct({ id: Schema.Finite }), parent: "list" },
  });
  const ui = defineUi({ views: other, components: { list: () => null, entry: () => null } });
  expect(uiMismatch(ui, { window, views: viewsManifest(views) })).toContain("views");
  expect(uiMismatch(ui, { window, views: viewsManifest(other) })).toBeUndefined();
});

test("a param with a generated default is the same view at the build and as the window loads", () => {
  const generated = () =>
    defineViews({
      list: {
        title: "List",
        params: Schema.Struct({
          draft: Schema.String.pipe(
            Schema.withDecodingDefaultKey(Effect.sync(() => crypto.randomUUID())),
          ),
        }),
      },
    });
  const ui = defineUi({ views: generated(), components: { list: () => null } });
  expect(uiMismatch(ui, { window, views: viewsManifest(generated()) })).toBeUndefined();
});
