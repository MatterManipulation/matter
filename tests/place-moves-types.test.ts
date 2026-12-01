// A place moves through `useNavigate` and `useOpen`, typed by its views: a
// wrong view name or a wrong argument doesn't compile. `pnpm typecheck`
// checks the `@ts-expect-error` lines; the test proves the hooks' types are
// the views' own.
import * as Schema from "effect/Schema";
import { expect, expectTypeOf, test } from "vitest";
import { defineViews, type Navigate, type Open } from "../src/sdk/views.ts";
import { useNavigate, useOpen } from "../src/sdk/window/everywhere.tsx";

const views = defineViews({
  home: { title: "Home", params: Schema.Struct({}) },
  item: { title: "Item", params: Schema.Struct({ id: Schema.String }) },
  note: {
    title: "Note",
    card: { input: Schema.Struct({ text: Schema.String }), result: Schema.String },
  },
});

/** Never drawn: what each wrong move says, as the compiler reads it. */
function Moves() {
  const navigate = useNavigate<typeof views>();
  const open = useOpen<typeof views>();
  navigate("item", { id: "a" });
  navigate("home", {});
  open("item", { id: "a" }, { mini: true });
  // @ts-expect-error No view of that name.
  navigate("items", { id: "a" });
  // @ts-expect-error A card isn't a place of the window.
  navigate("note", { text: "a" });
  // @ts-expect-error `id` is a string.
  navigate("item", { id: 1 });
  // @ts-expect-error `item` needs its `id`.
  navigate("item", {});
  // @ts-expect-error No view of that name.
  open("items", { id: "a" });
  // @ts-expect-error `id` is a string.
  open("item", { id: 1 });
  // @ts-expect-error No such option.
  open("item", { id: "a" }, { small: true });
}

test("useNavigate and useOpen take a place by its views' names and params", () => {
  expectTypeOf(useNavigate<typeof views>).returns.toEqualTypeOf<Navigate<typeof views>>();
  expectTypeOf(useOpen<typeof views>).returns.toEqualTypeOf<Open<typeof views>>();
  expect(Moves).toBeTypeOf("function");
});
