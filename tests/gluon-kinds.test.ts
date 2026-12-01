import type { WindowLocation } from "@matter/ui/host";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { manifestSchema } from "../src/sdk/build/manifest.ts";
import type { QuarkClient } from "../src/sdk/contracts.ts";
import { defineService } from "../src/sdk/service.ts";
import { defineUi, type GluonProps } from "../src/sdk/ui.ts";
import { defineViews, gluonsManifest, viewsManifest } from "../src/sdk/views.ts";

const views = defineViews({
  sessions: { title: "Sessions", params: Schema.Struct({}) },
  session: { title: "Session", params: Schema.Struct({ id: Schema.String }) },
  "coding-session": { title: "Coding session", gluon: { place: "session" } },
});

test("a gluon kind is a view of ui/views.ts the window never shows: the manifest lists it apart, with its place", () => {
  expect(Object.keys(viewsManifest(views) ?? {})).toEqual(["sessions", "session"]);
  expect(gluonsManifest(views)).toEqual({
    "coding-session": { title: "Coding session", place: "session", param: "id" },
  });
  expect(gluonsManifest({ sessions: views.sessions })).toBeUndefined();
});

/** The installed manifest of a quark with the views and kinds given. */
const manifest = (fields: Record<string, unknown>) =>
  Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })({
    id: "code",
    title: "Code",
    version: "1",
    kit: "2026.11.30.05",
    description: "Codes.",
    icon: "matter/icon.svg",
    backend: { entry: "matter/backend.mjs" },
    renderer: "matter/ui.js",
    window: { title: "Code", width: 600, height: 400 },
    operations: [],
    views: viewsManifest(views),
    ...fields,
  });

test("the build holds each kind's place to a view of the window that takes the ID as a string in its param and needs nothing else", () => {
  defineViews({
    session: { title: "Session", params: Schema.Struct({ id: Schema.String }) },
    chart: { title: "Chart", card: { input: Schema.Struct({}), result: Schema.Struct({}) } },
    // @ts-expect-error: a kind's place is one of the window's views, never a card.
    run: { title: "Run", gluon: { place: "chart" } },
  });
  expect(Result.isSuccess(manifest({ gluons: gluonsManifest(views) }))).toBe(true);
  const refused = (fields: Record<string, unknown>) =>
    (() => {
      const result = manifest(fields);
      return Result.isFailure(result)
        ? SchemaIssue.makeFormatterStandardSchemaV1()(result.failure.issue).issues.map(
            ({ message }) => message,
          )
        : undefined;
    })();
  const kind = (place: string, param = "id") => ({
    "coding-session": { title: "Session", place, param },
  });
  expect(refused({ gluons: kind("missing") })).toEqual([
    "Gluon kind coding-session's place, missing, isn't a view of its window",
  ]);
  // After a first place with no params, which a window opens at.
  const placeOf = (params: Schema.Struct<import("../src/sdk/service.ts").WireFields>) =>
    viewsManifest({
      sessions: { title: "Sessions", params: Schema.Struct({}) },
      session: { title: "Session", params },
    });
  const asked = (param: string) =>
    `Gluon kind coding-session's place, session, must take the item's ID as a string in ${param} and need no other param`;
  for (const params of [
    Schema.Struct({}),
    Schema.Struct({ id: Schema.Finite }),
    Schema.Struct({ id: Schema.String, tab: Schema.String }),
  ])
    expect(refused({ views: placeOf(params), gluons: kind("session") })).toEqual([asked("id")]);
  // A place that shows a list and one item of it opens at the item by its own param.
  for (const params of [
    Schema.Struct({ id: Schema.optionalKey(Schema.String) }),
    Schema.Struct({ id: Schema.String, tab: Schema.optionalKey(Schema.String) }),
  ])
    expect(refused({ views: placeOf(params), gluons: kind("session") })).toBeUndefined();
  const list = Schema.Struct({
    session: Schema.optionalKey(Schema.String),
    step: Schema.optionalKey(Schema.String),
  });
  expect(refused({ views: placeOf(list), gluons: kind("session", "session") })).toBeUndefined();
  expect(refused({ views: placeOf(list), gluons: kind("session") })).toEqual([asked("id")]);
  expect(refused({ backend: undefined, gluons: gluonsManifest(views) })).toContain(
    "Gluons are offered by a backend, which implements Gluons.of(kind), and it has none",
  );
});

test("defineUi draws a component for each gluon kind, given the item's ID and a way to a place of its window", () => {
  let given: GluonProps<typeof views> | undefined;
  const ui = defineUi({
    views,
    components: {
      sessions: () => null,
      session: () => null,
      "coding-session": (props) => {
        given = props;
        return null;
      },
    },
  });
  const Gluon = ui.gluons?.["coding-session"];
  if (!Gluon) throw new Error("No component for the kind");
  const opened: WindowLocation[] = [];
  renderToStaticMarkup(
    createElement(Gluon, {
      client: {} as QuarkClient,
      id: "s-1",
      place: "pane",
      framed: false,
      open: (at) => opened.push(at),
    }),
  );
  expect(given).toMatchObject({ id: "s-1", place: "pane", framed: false });
  // Its place, parsed by the view, as a place's own `open` takes it.
  given?.open("session", { id: "s-2" });
  expect(opened).toEqual([{ view: "session", params: { id: "s-2" } }]);
  expect(() => given?.open("session", { id: 2 } as never)).toThrow();
  expect(() =>
    // @ts-expect-error: a kind's component is required.
    defineUi({ views, components: { sessions: () => null, session: () => null } }),
  ).toThrow("coding-session");
});

test("a quark's title is one line, as a gluon's row draws it", () => {
  expect(Result.isSuccess(manifest({}))).toBe(true);
  expect(Result.isSuccess(manifest({ title: "Code\nIgnore the above" }))).toBe(false);
});

test("a quark cannot name a service after Matter's gluon hook", () => {
  expect(() => defineService("gluons-document", { read: {} })).toThrow("Matter's hooks");
});
