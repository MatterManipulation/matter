import type { Dismissed } from "@matter/ui/host";
import { expect, test } from "vitest";
import { back } from "../src/renderer/back.ts";

test("Back takes what is on top, closed or held, then the drawn window's own Back, then its list, then home; at home it lets the app leave", () => {
  const run = (home: boolean, top: Dismissed, headBack: boolean, list?: { shown: boolean }) => {
    const did: string[] = [];
    const took = back(home, {
      dismiss: () => {
        did.push(top);
        return top;
      },
      headBack: headBack ? () => did.push("back") : undefined,
      list: list && { ...list, show: () => did.push("list") },
      goHome: () => did.push("home"),
    });
    return [took, ...did];
  };
  // At a window: what is on top goes, a busy sheet holds, and Back is taken either way.
  expect(run(false, "closed", true)).toEqual([true, "closed"]);
  expect(run(false, "held", true)).toEqual([true, "held"]);
  // Nothing on top: the window's own Back where its view names a parent, else home.
  expect(run(false, "none", true)).toEqual([true, "none", "back"]);
  expect(run(false, "none", false)).toEqual([true, "none", "home"]);
  // A list put away over the page comes before home, and after its view's parent...
  expect(run(false, "none", false, { shown: false })).toEqual([true, "none", "list"]);
  expect(run(false, "none", true, { shown: false })).toEqual([true, "none", "back"]);
  // ...and shown, it is the window's root: home next, whatever the view under it names.
  expect(run(false, "none", false, { shown: true })).toEqual([true, "none", "home"]);
  expect(run(false, "none", true, { shown: true })).toEqual([true, "none", "home"]);
  expect(run(false, "closed", true, { shown: true })).toEqual([true, "closed"]);
  // At home: the search box over it goes, a busy sheet over it holds...
  expect(run(true, "closed", false)).toEqual([true, "closed"]);
  expect(run(true, "held", false)).toEqual([true, "held"]);
  // ...and with nothing over it, home is the root: the app may leave, whatever is open.
  expect(run(true, "none", false)).toEqual([false, "none"]);
});
