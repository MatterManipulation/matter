import { expect, test } from "vitest";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { added, arranged, movedWithin, removed, restored } from "../src/ui/gluons/arrange.ts";

const quarks = {
  code: { id: "code", installation: "i-code", title: "Code" },
  graph: { id: "graph", installation: "i-graph", title: "Architecture" },
  brain: { id: "brain", installation: "i-brain", title: "Brain" },
};
const gluon = (quark: keyof typeof quarks, id: string, kind = "item"): GluonRef => ({
  quark: quarks[quark],
  kind,
  id,
  title: id,
});
const ids = (list: readonly GluonRef[]) => list.map((each) => each.id);
const shown = (groups: ReturnType<typeof arranged>) =>
  groups.map((group) => `${group.owner.title}: ${ids(group.gluons).join(" ")}`);

const web = gluon("graph", "web");
const api = gluon("graph", "api");
const checkout = gluon("code", "checkout");
const fix = gluon("code", "fix");
const notes = gluon("brain", "notes");

test("a list groups each quark's gluons under it, in the order the person left them", () => {
  expect(shown(arranged([web, api, checkout, fix, notes], () => false))).toEqual([
    "Architecture: web api",
    "Code: checkout fix",
    "Brain: notes",
  ]);
});

test("a group holding something that needs the person rises, and that row leads its group", () => {
  const needs = (each: GluonRef) => each.id === "fix";
  expect(shown(arranged([web, api, checkout, fix, notes], needs))).toEqual([
    "Code: fix checkout",
    "Architecture: web api",
    "Brain: notes",
  ]);
});

test("a gluon added goes to the top of its quark's group, a new quark's group to the top, and one held already stays where it is", () => {
  const list = added([web, checkout], [api, notes, gluon("graph", "web")]);
  expect(ids(list)).toEqual(["notes", "api", "web", "checkout"]);
});

test("the same ID from another kind or installation is another gluon; a new title is the same one", () => {
  const renamed = { ...web, title: "Web front end" };
  const otherKind = gluon("graph", "web", "team");
  expect(ids(added([web], [renamed, otherKind]))).toEqual(["web", "web"]);
  expect(added([web], [renamed, otherKind])[0]?.kind).toBe("team");
});

test("a gluon removed comes back where it was, and in a list changed since, beside its own quark's gluons", () => {
  const list = [web, api, checkout, fix];
  const { held, at } = removed(list, api);
  expect(ids(held)).toEqual(["web", "checkout", "fix"]);
  expect(ids(restored(held, api, at))).toEqual(["web", "api", "checkout", "fix"]);

  const changed = [checkout, web, fix];
  expect(ids(restored(changed, api, at))).toEqual(["checkout", "fix", "api", "web"]);
  expect(ids(restored([...held, api], api, at))).toEqual(["web", "checkout", "fix", "api"]);
});

test("a row dropped on another takes its place among its own quark's gluons: after it when moved down, before it when moved up", () => {
  const list = [web, api, checkout, fix];
  expect(ids(movedWithin(list, fix, checkout))).toEqual(["web", "api", "fix", "checkout"]);
  expect(ids(movedWithin(list, web, api))).toEqual(["api", "web", "checkout", "fix"]);
  // A move never leaves its group, and a row the list no longer holds moves nothing.
  expect(ids(movedWithin(list, web, fix))).toEqual(ids(list));
  expect(ids(movedWithin(list, web, gluon("graph", "gone")))).toEqual(ids(list));
});

test("a row moves by the one it was dropped on, whatever order the list shows", () => {
  // Shown, the review that needs the person leads: "review checkout fix".
  const review = gluon("code", "review");
  const list = [checkout, fix, review];
  expect(ids(movedWithin(list, fix, checkout))).toEqual(["fix", "checkout", "review"]);
  expect(ids(movedWithin(list, checkout, review))).toEqual(["fix", "review", "checkout"]);
});
