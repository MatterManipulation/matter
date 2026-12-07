// @vitest-environment jsdom

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { GluonList, UNDO_MS } from "../src/ui/gluons/GluonList.tsx";
import { SEARCH_PAUSE_MS } from "../src/ui/gluons/GluonPicker.tsx";
import {
  type GluonFound,
  type GluonHost,
  GluonHostContext,
  type GluonQuark,
  type GluonShowing,
} from "../src/ui/gluons/host.ts";
import { QuarkScopeContext } from "../src/ui/scope.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  localStorage.clear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const code = { id: "code", installation: "i-code", title: "Code" };
const graph = { id: "graph", installation: "i-graph", title: "Architecture" };
const gluon = (quark: GluonRef["quark"], id: string): GluonRef => ({
  quark,
  kind: "item",
  id,
  title: `${id} (saved)`,
});
const session = gluon(code, "checkout");
const fix = gluon(code, "fix");
const web = gluon(graph, "web");

/** A host whose gluons stand as `standing` says, and which records what the list asks. */
function fakeHost(
  standing: Record<string, GluonShowing>,
  answers: {
    found?: GluonFound[];
    off?: GluonQuark[];
  } = {},
) {
  const listeners = new Map<string, (showing: GluonShowing) => void>();
  const asked: string[] = [];
  const opened: string[] = [];
  const host: GluonHost = {
    iconOf: () => "icon.svg",
    onIcons: () => () => {},
    watch(held, listener) {
      listeners.set(held.id, listener);
      const showing = standing[held.id];
      if (showing) listener(showing);
      return () => listeners.delete(held.id);
    },
    search(query, _options, events) {
      asked.push(query);
      const found = answers.found ?? [];
      events.asked(found.map(({ quark, icon }) => ({ quark, icon })));
      for (const answer of found) events.found(answer);
      events.off(answers.off ?? []);
    },
    Box: ({ gluon: shown }) => <p>Box of {shown.id}</p>,
    open: (shown) => opened.push(shown.id),
    turnOn: async () => {},
    retry: async () => {},
  };
  const change = (id: string, showing: GluonShowing) =>
    act(async () => listeners.get(id)?.(showing));
  return { host, asked, opened, change };
}

/** A holder that keeps what the list changes, as a quark's window would. */
function Holder({
  start,
  host,
  label = "Gluons",
}: {
  start: GluonRef[];
  host: GluonHost;
  label?: string;
}) {
  const [held, setHeld] = useState(start);
  return (
    <GluonHostContext.Provider value={host}>
      <GluonList held={held} onChange={setHeld} listKey={label} label={label} />
    </GluonHostContext.Provider>
  );
}
const draw = (start: GluonRef[], host: GluonHost) =>
  act(async () => root.render(<Holder start={start} host={host} />));
const live = (title: string, extra: Partial<Extract<GluonShowing, { state: "live" }>> = {}) =>
  ({ state: "live", title, needsYou: false, ...extra }) as GluonShowing;
/** Each group of the first list, by its quark's name, and its rows, as Remove names them. */
const groupRegions = () => [
  ...container.querySelectorAll<HTMLElement>("section[aria-label] section[aria-label]"),
];
const groups = () =>
  groupRegions().map(
    (group) =>
      `${group.getAttribute("aria-label")}: ${[
        ...group.querySelectorAll("button[aria-label^='Remove ']"),
      ]
        .map((remove) => remove.getAttribute("aria-label")?.slice("Remove ".length))
        .join(", ")}`,
  );
const button = (name: string) => {
  const found = [...container.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`No ${name} button`);
  return found;
};
const press = (name: string) => act(async () => button(name).click());
const shown = () => container.textContent ?? "";

test("a row folds open into its owner's box, its way to the owner's window at the row's end, and the list remembers it", async () => {
  const { host, opened } = fakeHost({ checkout: live("Checkout") });
  await draw([session], host);
  await press("Checkout");
  expect(shown()).toContain("Box of checkout");
  await press("Open Checkout in Code");
  expect(opened).toEqual(["checkout"]);

  await act(async () => root.unmount());
  root = createRoot(container);
  await draw([session], host);
  expect(shown()).toContain("Box of checkout");
});

test("a box open when its item goes or fails stays open until the person closes it, so what they did there isn't lost", async () => {
  const { host, change } = fakeHost({ checkout: live("Checkout"), fix: live("Fix login") });
  await draw([session, fix], host);
  await press("Checkout");
  expect(shown()).toContain("Box of checkout");
  await change("checkout", { state: "gone" });
  expect(shown()).toContain("No longer in Code");
  expect(shown()).toContain("Box of checkout");
  await press("checkout (saved)No longer in Code");
  expect(shown()).not.toContain("Box of checkout");
  // Closed, it doesn't open again: there is nothing to show.
  await press("checkout (saved)No longer in Code");
  expect(shown()).not.toContain("Box of checkout");
  // One that went before the person opened it never opens.
  await change("fix", { state: "failed", message: "Code can't read it" });
  await press("fix (saved)Code can't read it");
  expect(shown()).not.toContain("Box of fix");
  // Nor one left open that went while the list wasn't drawn.
  await act(async () => root.unmount());
  root = createRoot(container);
  await draw([session, fix], fakeHost({ fix: live("Fix login") }).host);
  await press("Fix login");
  await act(async () => root.unmount());
  root = createRoot(container);
  await draw([session, fix], fakeHost({ fix: { state: "gone" } }).host);
  expect(shown()).toContain("No longer in Code");
  expect(shown()).not.toContain("Box of fix");
});

test("a gluon removed goes at once and comes back with Undo, which lasts a few seconds", async () => {
  vi.useFakeTimers();
  const { host } = fakeHost({ checkout: live("Checkout"), fix: live("Fix login") });
  await draw([session, fix], host);
  await press("Remove Checkout");
  expect(shown()).toContain("Removed checkout (saved)");
  await press("Undo");
  expect(groups()).toEqual(["Code: Checkout, Fix login"]);

  await press("Remove Checkout");
  await act(async () => vi.advanceTimersByTime(UNDO_MS));
  expect(shown()).not.toContain("Undo");
  expect(groups()).toEqual(["Code: Fix login"]);
});

test("an Undo belongs to the list it was removed from: another holder's list never takes it", async () => {
  const { host } = fakeHost({ checkout: live("Checkout"), web: live("Web") });
  const saved: Record<string, GluonRef[]> = { a: [session], b: [web] };
  const show = (holder: "a" | "b") =>
    act(async () =>
      root.render(
        <GluonHostContext.Provider value={host}>
          <GluonList
            held={saved[holder] ?? []}
            onChange={(held) => {
              saved[holder] = held;
            }}
            listKey={holder}
            label="Gluons"
          />
        </GluonHostContext.Provider>,
      ),
    );
  await show("a");
  await press("Remove Checkout");
  await show("a");
  expect(shown()).toContain("Undo");
  // The same view now shows another holder, within the Undo's few seconds.
  await show("b");
  expect(shown()).not.toContain("Undo");
  expect(shown()).not.toContain("checkout");
  expect(groups()).toEqual(["Architecture: Web"]);
  expect(saved).toEqual({ a: [], b: [web] });
});

test("the picker shows each quark's gluons with held ones checked, toggles them, and names quarks that are off", async () => {
  vi.useFakeTimers();
  const { host, asked } = fakeHost(
    { checkout: live("Checkout"), web: live("web") },
    {
      found: [
        { quark: code, icon: "code.svg", gluons: [session, fix], more: false },
        { quark: graph, icon: "graph.svg", gluons: [web], more: true },
      ],
      off: [{ quark: { id: "brain", installation: "i-brain", title: "Brain" }, icon: "b.svg" }],
    },
  );
  await draw([session], host);
  await press("Add from a quark");
  await act(async () => vi.advanceTimersByTime(0));
  expect(asked).toEqual([""]);
  const option = (title: string) =>
    [...container.querySelectorAll('[role="option"]')].find((item) => item.textContent === title);
  expect(option("checkout (saved)")?.getAttribute("aria-selected")).toBe("true");
  expect(option("fix (saved)")?.getAttribute("aria-selected")).toBe("false");
  expect(shown()).toContain("Brain is off");
  expect(shown()).toContain("More in Architecture");

  await act(async () => (option("fix (saved)") as HTMLElement).click());
  expect(option("fix (saved)")?.getAttribute("aria-selected")).toBe("true");
  expect(groups()).toEqual(["Code: fix (saved), Checkout"]);

  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search"]');
  await act(async () => {
    if (!search) return;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(search, "chec");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(asked).toEqual([""]);
  await act(async () => vi.advanceTimersByTime(SEARCH_PAUSE_MS));
  expect(asked).toEqual(["", "chec"]);
});

test("the picker's Enter acts on the list its search answered, never on the one before it", async () => {
  vi.useFakeTimers();
  const answer = { quark: code, icon: "code.svg", gluons: [session, fix], more: false };
  const found = [answer];
  const f = fakeHost({ checkout: live("Checkout"), fix: live("Fix") }, { found });
  const search = f.host.search;
  f.host.search = (query, signal, events) => {
    found[0] = { ...answer, gluons: query ? [fix] : [session, fix] };
    search(query, signal, events);
  };
  await draw([session], f.host);
  await press("Add from a quark");
  await act(async () => vi.advanceTimersByTime(0));
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Search"]');
  if (!field) throw new Error("No search");
  const enter = () =>
    act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "fi");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // Typed, and its search not yet answered: the held first row of the list
  // before stays held, and no row is the one Enter would take.
  await enter();
  expect(groups()).toEqual(["Code: Checkout"]);
  expect(field.hasAttribute("aria-activedescendant")).toBe(false);
  await act(async () => vi.advanceTimersByTime(SEARCH_PAUSE_MS));
  await enter();
  expect(groups()).toEqual(["Code: Fix, Checkout"]);
});

test("a list in a quark's window never offers the item that holds it", async () => {
  vi.useFakeTimers();
  const { host } = fakeHost(
    {},
    { found: [{ quark: code, icon: "code.svg", gluons: [session, fix], more: false }] },
  );
  await act(async () =>
    root.render(
      <QuarkScopeContext.Provider value={code}>
        <GluonHostContext.Provider value={host}>
          <GluonList
            held={[]}
            onChange={() => {}}
            listKey="Gluons"
            label="Gluons"
            holder={{ kind: session.kind, id: session.id }}
          />
        </GluonHostContext.Provider>
      </QuarkScopeContext.Provider>,
    ),
  );
  await press("Add from a quark");
  await act(async () => vi.advanceTimersByTime(0));
  const options = [...container.querySelectorAll('[role="option"]')].map(
    (item) => item.textContent,
  );
  expect(options).toEqual(["fix (saved)"]);
});

/** A drag's data, as the page's drag events carry it. */
function transfer() {
  const data = new Map<string, string>();
  return {
    get types() {
      return [...data.keys()];
    },
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    effectAllowed: "all",
    dropEffect: "none",
  };
}
const fire = (element: Element, type: string, dataTransfer: ReturnType<typeof transfer>) =>
  act(async () => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    element.dispatchEvent(event);
  });
const drag = async (from: Element, to: Element) => {
  const data = transfer();
  await fire(from, "dragstart", data);
  await fire(to, "dragover", data);
  await fire(to, "drop", data);
  await fire(from, "dragend", data);
};
const region = (name: string) => {
  const found = container.querySelector(`section[aria-label="${name}"]`);
  if (!found) throw new Error(`No ${name} region`);
  return found;
};

test("the item a list belongs to doesn't join it when dropped there either", async () => {
  const { host } = fakeHost({ checkout: live("Checkout") });
  const Own = () => {
    const [held, setHeld] = useState<GluonRef[]>([]);
    return (
      <QuarkScopeContext.Provider value={code}>
        <GluonList
          held={held}
          onChange={setHeld}
          listKey="Own"
          label="Own"
          holder={{ kind: session.kind, id: session.id }}
        />
      </QuarkScopeContext.Provider>
    );
  };
  await act(async () =>
    root.render(
      <GluonHostContext.Provider value={host}>
        <Holder start={[session]} host={host} />
        <Own />
      </GluonHostContext.Provider>,
    ),
  );
  await drag(button("Checkout"), region("Own"));
  expect(region("Own").textContent).not.toContain("Checkout");
});

test("a row keeps where it stands when the list changes beside it", async () => {
  // As Matter's page answers: a watch opens at once, and its owner's words
  // come once for each gluon, which a watch made again wouldn't hear.
  const told = new Set<string>();
  const host: GluonHost = {
    ...fakeHost({}).host,
    watch(held, listener) {
      listener({ state: "opening" });
      if (!told.has(held.id)) {
        told.add(held.id);
        listener(live(`${held.id} live`));
      }
      return () => {};
    },
  };
  await draw([session, fix], host);
  expect(groups()).toEqual(["Code: checkout live, fix live"]);
  await press("Remove fix live");
  expect(groups()).toEqual(["Code: checkout live"]);
});
