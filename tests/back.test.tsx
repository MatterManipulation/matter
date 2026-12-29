// @vitest-environment jsdom
import { type Dismissed, onLayers, peekTop, useEscapeLayer } from "@matter/ui/host";
import { act } from "react";
import { expect, onTestFinished, test } from "vitest";
import { back, backStep } from "../src/renderer/back.ts";
import { root, rootPerTest } from "./page-root.ts";

rootPerTest();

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

test("a page over the item goes before the view's own Back, and the same steps are told before they are taken", () => {
  const list = { shown: false, show: () => {}, over: () => {} };
  const headBack = () => {};
  // What Back would do now, from what is on top (`peekTop`).
  expect(backStep(false, "closed", { headBack, list })).toBe("top");
  expect(backStep(false, "held", { headBack, list })).toBe("top");
  expect(backStep(false, "none", { headBack, list })).toBe("over");
  expect(backStep(false, "none", { headBack, list: { ...list, over: undefined } })).toBe("parent");
  expect(backStep(false, "none", { headBack: undefined, list: { ...list, over: undefined } })).toBe(
    "list",
  );
  expect(backStep(false, "none", { headBack, list: { ...list, shown: true } })).toBe("home");
  expect(backStep(false, "none", { headBack: undefined, list: undefined })).toBe("home");
  expect(backStep(true, "none", { headBack, list })).toBe("leave");
  expect(backStep(true, "closed", { headBack, list })).toBe("top");
});

test("a peek at what is on top closes nothing, and each layer that comes or goes is heard", async () => {
  const did: string[] = [];
  function Layer({ held = false }: { held?: boolean }) {
    useEscapeLayer(() => did.push("closed"), true, undefined, { held });
    return null;
  }
  const stop = onLayers(() => did.push("heard"));
  onTestFinished(stop);
  expect(peekTop(null)).toBe("none");
  await act(async () => root.render(<Layer />));
  expect(peekTop(null)).toBe("closed");
  expect(did).toEqual(["heard"]);
  await act(async () => root.render(<Layer held />));
  expect(peekTop(null)).toBe("held");
  await act(async () => root.render(null));
  expect(peekTop(null)).toBe("none");
  expect(did).toEqual(["heard", "heard"]);
});
