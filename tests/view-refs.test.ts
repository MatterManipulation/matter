import { expect, it } from "@effect/vitest";
import { type WindowLocation, WindowRouteContext } from "@matter/ui/host";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defineQuark, implement } from "../src/sdk/backend/quark.ts";
import { Windows } from "../src/sdk/backend/services.ts";
import { defineService } from "../src/sdk/service.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews } from "../src/sdk/views.ts";
import { useNavigate, useOpen } from "../src/sdk/window/everywhere.tsx";
import { startQuark } from "../src/testing/start-quark.ts";

it.effect("view refs keep their name and definition frozen", () =>
  Effect.sync(() => {
    const entry = { title: "Entry", params: Schema.Struct({ id: Schema.String }) };
    const views = defineViews({ entry });
    entry.title = "Changed";
    expect(views.entry.name).toBe("entry");
    expect(views.entry.title).toBe("Entry");
    expect(Object.isFrozen(views)).toBe(true);
    expect(Object.isFrozen(views.entry)).toBe(true);
  }),
);

it.effect("a card decodes its schemas strictly and shows incompatible calls", () =>
  Effect.sync(() => {
    const views = defineViews({
      count: {
        title: "Count",
        card: { input: Schema.Struct({ id: Schema.String }), result: Schema.FiniteFromString },
      },
    });
    const ui = defineUi({
      views,
      components: { count: ({ input, result }) => `${input.id}: ${result + 1}` },
    });
    const Card = ui.cards?.count;
    if (!Card) throw new Error("Missing card");
    const draw = (input: unknown, result: unknown) =>
      renderToStaticMarkup(createElement(Card, { input, result } as never));
    expect(draw({ id: "one" }, "2")).toContain("one: 3");
    expect(draw({ id: "one", extra: true }, "2")).toContain("This result can no longer be shown.");
    expect(draw({ id: "one" }, "invalid")).toContain("This result can no longer be shown.");
  }),
);

it.effect("empty place params refuse non-objects and unknown keys", () =>
  Effect.sync(() => {
    const views = defineViews({ list: { title: "List", params: Schema.Struct({}) } });
    let open: ((view: "list", params: object) => void) | undefined;
    const ui = defineUi({
      views,
      components: {
        list: function List() {
          open = useOpen<typeof views>();
          return "List";
        },
      },
    });
    if (!ui.View) throw new Error("Missing view");
    renderToStaticMarkup(createElement(ui.View, {} as never));
    expect(() => open?.("list", { unexpected: true })).toThrow();
    expect(() => open?.("list", 1 as never)).toThrow();
  }),
);

it.effect("Windows.open sends the ref's name and params under its call", () =>
  Effect.gen(function* () {
    const views = defineViews({
      entry: { title: "Entry", params: Schema.Struct({ id: Schema.String }) },
    });
    const Entries = defineService("entries", { open: { input: { id: Schema.String } } });
    const quark = yield* startQuark(
      defineQuark({
        services: [Entries],
        start: Effect.succeed([
          implement(Entries, { open: ({ id }) => Windows.open(views.entry, { id }) }),
        ]),
      }),
    );
    yield* quark.call(Entries.open, { id: "chosen" });
    expect(quark.opened).toEqual([{ view: "entry", props: { id: "chosen" } }]);
  }),
);

it.effect("navigation retains wire params for the destination to decode", () =>
  Effect.sync(() => {
    const views = defineViews({
      list: { title: "List", params: Schema.Struct({}) },
      entry: { title: "Entry", params: Schema.Struct({ id: Schema.FiniteFromString }) },
    });
    let navigate: ((view: "entry", params: { id: string }) => void) | undefined;
    const ui = defineUi({
      views,
      components: {
        list: function List() {
          navigate = useNavigate<typeof views>();
          return "List";
        },
        entry: ({ params }) => `Entry ${params.id + 1}`,
      },
    });
    if (!ui.View) throw new Error("Missing view");
    const moved: WindowLocation[] = [];
    const draw = (location: WindowLocation) =>
      renderToStaticMarkup(
        createElement(
          WindowRouteContext.Provider,
          { value: { location, navigate: (at) => moved.push(at), open: (at) => moved.push(at) } },
          createElement(ui.View as NonNullable<typeof ui.View>, {} as never),
        ),
      );
    draw({ view: "list", params: {} });
    navigate?.("entry", { id: "2" });
    expect(moved).toEqual([{ view: "entry", params: { id: "2" } }]);
    expect(draw(moved[0] as WindowLocation)).toContain("Entry 3");
  }),
);
