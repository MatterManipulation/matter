import { expect, test, vi } from "vitest";
import { PageGluons } from "../src/renderer/page-gluons.ts";
import { GLUON_LIMITS, type GluonAddress, type GluonChange } from "../src/sdk/gluons.ts";

const gluon = (id: string): GluonAddress => ({
  quark: { id: "code", installation: "code-1" },
  kind: "session",
  id,
});
const settled = () => new Promise<void>((resolve) => queueMicrotask(resolve));

test("the page asks main to watch each gluon it shows once, however many places show it, and hears its state", async () => {
  const told: GluonAddress[][] = [];
  let push: (changes: GluonChange[]) => void = () => {};
  const page = new PageGluons({
    watch: async (gluons) => void told.push(gluons),
    onChange: (listener) => {
      push = listener;
      return () => {};
    },
  });
  page.connect();
  const row = page.show(gluon("s1"));
  const box = page.show({ ...gluon("s1") });
  const other = page.show(gluon("s2"));
  await settled();
  expect(told).toEqual([[gluon("s1"), gluon("s2")]]);
  const described = { type: "described" as const, description: { title: "Fix login" } };
  push([{ gluon: gluon("s1"), state: described }]);
  expect(page.state(gluon("s1"))).toEqual(described);
  expect(page.state(gluon("s2"))).toBeNull();
  row();
  await settled();
  // Still shown in its box.
  expect(told).toHaveLength(1);
  box();
  other();
  await settled();
  expect(told.at(-1)).toEqual([]);
  // What main says of a gluon no longer shown is no one's.
  push([{ gluon: gluon("s1"), state: described }]);
  expect(page.state(gluon("s1"))).toBeNull();
});

test("a gluon hidden and shown again before main hears keeps its state, which goes once main stops watching it", async () => {
  const told: GluonAddress[][] = [];
  let push: (changes: GluonChange[]) => void = () => {};
  const page = new PageGluons({
    watch: async (gluons) => void told.push(gluons),
    onChange: (listener) => {
      push = listener;
      return () => {};
    },
  });
  page.connect();
  const row = page.show(gluon("s1"));
  await settled();
  const described = { type: "described" as const, description: { title: "Fix login" } };
  push([{ gluon: gluon("s1"), state: described }]);
  // A list drawn again: its row stops and starts in the same moment.
  row();
  const again = page.show(gluon("s1"));
  await settled();
  // Main, told the same gluons, says nothing more of it.
  expect(told.at(-1)).toEqual([gluon("s1")]);
  expect(page.state(gluon("s1"))).toEqual(described);
  again();
  await settled();
  expect(page.state(gluon("s1"))).toBeNull();
});

test("a gluon main couldn't watch shows unwatched with why, and opens again once a watch of it goes through", async () => {
  let refusing = true;
  const page = new PageGluons({
    watch: async () => {
      if (refusing) throw new Error("Main didn't answer");
    },
    onChange: () => () => {},
  });
  page.connect();
  const row = page.show(gluon("s1"));
  await vi.waitFor(() =>
    expect(page.state(gluon("s1"))).toMatchObject({
      type: "unwatched",
      problem: { code: "GLUON_WATCH_FAILED", guidance: expect.any(String) },
    }),
  );
  refusing = false;
  row();
  page.show(gluon("s1"));
  await vi.waitFor(() => expect(page.state(gluon("s1"))).toBeNull());
});

test("past the most gluons one watch names, main keeps watching only what it watched that still shows, and each new one shows why", async () => {
  const told: GluonAddress[][] = [];
  let push: (changes: GluonChange[]) => void = () => {};
  const page = new PageGluons({
    watch: async (gluons) => void told.push(gluons),
    onChange: (listener) => {
      push = listener;
      return () => {};
    },
  });
  page.connect();
  page.show(gluon("s0"));
  const hide = page.show(gluon("gone-from-view"));
  await settled();
  const described = { type: "described" as const, description: { title: "Fix login" } };
  push([{ gluon: gluon("s0"), state: described }]);
  hide();
  const more = Array.from({ length: GLUON_LIMITS.watches }, (_, at) =>
    page.show(gluon(`s${at + 1}`)),
  );
  await settled();
  // What went out of view stops being watched; nothing new is asked for.
  expect(told).toEqual([[gluon("s0"), gluon("gone-from-view")], [gluon("s0")]]);
  expect(page.state(gluon("s1"))).toMatchObject({
    type: "unwatched",
    problem: { code: "GLUON_WATCHES_FULL", guidance: expect.any(String) },
  });
  expect(page.state(gluon("s0"))).toEqual(described);
  more.pop()?.();
  await vi.waitFor(() => expect(told).toHaveLength(3));
  await vi.waitFor(() => expect(page.state(gluon("s1"))).toBeNull());
});
