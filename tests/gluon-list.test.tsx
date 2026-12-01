// @vitest-environment jsdom

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { GluonList, UNDO_MS } from "../src/ui/gluons/GluonList.tsx";
import { GLUON_HINT, SEARCH_PAUSE_MS } from "../src/ui/gluons/GluonPicker.tsx";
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
    failed?: { quark: GluonQuark; problem: { message: string; guidance?: string } }[];
    off?: GluonQuark[];
  } = {},
) {
  const listeners = new Map<string, (showing: GluonShowing) => void>();
  const asked: string[] = [];
  const opened: string[] = [];
  const retried: string[] = [];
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
      const failed = answers.failed ?? [];
      events.asked([
        ...found.map(({ quark, icon }) => ({ quark, icon })),
        ...failed.map(({ quark }) => quark),
      ]);
      for (const answer of found) events.found(answer);
      for (const { quark, problem } of failed) events.failed(quark, problem);
      events.off(answers.off ?? []);
    },
    Box: ({ gluon: shown }) => <p>Box of {shown.id}</p>,
    open: (shown) => opened.push(shown.id),
    turnOn: async () => {},
    retry: async (shown) => void retried.push(shown.id),
  };
  const change = (id: string, showing: GluonShowing) =>
    act(async () => listeners.get(id)?.(showing));
  return { host, asked, opened, retried, change };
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

test("a list groups gluons by their quark in the owner's words, and one needing the person leads", async () => {
  const { host, change } = fakeHost({
    checkout: live("Checkout", { status: "Working" }),
    fix: live("Fix login"),
    web: live("web"),
  });
  await draw([web, session, fix], host);
  expect(groups()).toEqual(["Architecture: web", "Code: Checkout, Fix login"]);
  expect(shown()).toContain("Working");

  await change("fix", live("Fix login", { needsYou: true, status: "Waiting for review" }));
  expect(groups()).toEqual(["Code: Fix login, Checkout", "Architecture: web"]);
  expect(container.querySelector('[aria-label="Needs you"]')).not.toBeNull();
});

test("each row shows its saved title until its owner answers, and says why when it can't", async () => {
  const { host } = fakeHost({
    web: { state: "off" },
    fix: { state: "gone" },
    checkout: { state: "failed", message: "Canvas can't be reached", guidance: "Check Infra." },
    map: { state: "unwatched", message: "Matter couldn't watch it", guidance: "Close it." },
  });
  await draw([session, fix, web, gluon(graph, "api"), gluon(graph, "map")], host);
  // Only its owner's failure is asked again; Matter's own says what to do.
  expect(shown()).toContain("Matter couldn't watch it");
  expect(shown()).toContain("Close it.");
  expect(
    [...container.querySelectorAll("button")].filter((each) => each.textContent === "Try again"),
  ).toHaveLength(1);
  expect(shown()).toContain("api (saved)");
  expect(shown()).toContain("Architecture is off");
  expect(button("Turn on")).toBeTruthy();
  expect(shown()).toContain("No longer in Code");
  expect(shown()).toContain("Canvas can't be reached");
  expect(shown()).toContain("Check Infra.");
});

test("a row its owner couldn't describe offers Try again, which shows it asking at once until its owner answers", async () => {
  const failed: GluonShowing = { state: "failed", message: "Canvas can't be reached" };
  const { host, retried, change } = fakeHost({ checkout: failed });
  await draw([session], host);
  await press("Try again");
  expect(retried).toEqual(["checkout"]);
  expect(shown()).not.toContain("Canvas can't be reached");
  expect(() => button("Try again")).toThrow();
  await change("checkout", live("Checkout", { status: "Working" }));
  expect(shown()).toContain("Working");
  // Failed again, it offers Try again again.
  await change("checkout", { ...failed });
  expect(button("Try again")).toBeTruthy();
});

test("a row folds open into its owner's box, its way to the owner's window at the row's end, and the list remembers it", async () => {
  const { host, opened } = fakeHost({ checkout: live("Checkout") });
  await draw([session], host);
  await press("Checkout");
  expect(shown()).toContain("Box of checkout");
  // Under the box there is nothing of Matter's: the row names it and opens its window.
  expect(
    [...container.querySelectorAll(".matter-gluon-box button")].map((each) => each.textContent),
  ).toEqual([]);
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

test("a box open as its quark starts again stays open in its place, its row keeping the item's words, and folds once the quark can't run", async () => {
  const { host, change } = fakeHost({ checkout: live("Checkout", { status: "Working" }) });
  await draw([session], host);
  await press("CheckoutWorking");
  expect(shown()).toContain("Box of checkout");
  // The box says the wait; the row keeps the item's words until its owner answers.
  for (const showing of [
    { state: "waiting", text: "Starting Code…" },
    { state: "opening" },
  ] as const) {
    await change("checkout", showing);
    expect(shown()).toContain("Box of checkout");
    expect(button("CheckoutWorking").getAttribute("aria-expanded")).toBe("true");
  }
  await change("checkout", live("Checkout", { status: "Idle" }));
  // Folded, the row says the wait itself.
  await press("CheckoutIdle");
  await change("checkout", { state: "waiting", text: "Starting Code…" });
  expect(button("CheckoutStarting Code…")).toBeTruthy();
  await press("CheckoutStarting Code…");
  expect(shown()).toContain("Box of checkout");
  // A quark that can't run has nothing to show: the box folds, and the row says why.
  await change("checkout", { state: "down", text: "Code is unavailable" });
  expect(shown()).not.toContain("Box of checkout");
  expect(shown()).toContain("Code is unavailable");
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

test("clearing a picker's search keeps selected gluons absent from the owner's default results, once each", async () => {
  vi.useFakeTimers();
  const answer = { quark: code, icon: "code.svg", gluons: [fix], more: false };
  const found = [answer];
  const f = fakeHost({ checkout: live("Checkout"), fix: live("Fix") }, { found });
  const search = f.host.search;
  f.host.search = (query, signal, events) => {
    found[0] = { ...answer, gluons: query ? [session, fix] : [fix] };
    search(query, signal, events);
  };
  await draw([session, fix], f.host);
  await press("Add from a quark");
  await act(async () => vi.advanceTimersByTime(0));
  const options = () => [...container.querySelectorAll('[role="option"]')];
  expect(options().map((option) => option.textContent)).toEqual([
    "fix (saved)",
    "checkout (saved)",
  ]);
  expect(options().every((option) => option.getAttribute("aria-selected") === "true")).toBe(true);
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Search"]');
  const type = async (text: string) => {
    await act(async () => {
      if (!field) throw new Error("No search");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTime(SEARCH_PAUSE_MS));
  };
  await type("checkout");
  expect(options()).toHaveLength(2);
  await type("");
  expect(options().map((option) => option.textContent)).toEqual([
    "fix (saved)",
    "checkout (saved)",
  ]);
  await act(async () =>
    options()
      .find((option) => option.textContent === "checkout (saved)")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  expect(options().map((option) => option.textContent)).toEqual(["fix (saved)"]);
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

test("the picker lists only quarks with something to add, and says once when none has", async () => {
  vi.useFakeTimers();
  const empty = (quark: GluonQuark["quark"]) => ({ quark, icon: "q.svg", gluons: [], more: false });
  const { host } = fakeHost(
    {},
    { found: [empty(graph), { quark: code, icon: "code.svg", gluons: [fix], more: false }] },
  );
  await draw([], host);
  await press("Add from a quark");
  await act(async () => vi.advanceTimersByTime(0));
  const groups = () =>
    [...container.querySelectorAll('[role="listbox"] fieldset')].map((group) =>
      group.getAttribute("aria-label"),
    );
  expect(groups()).toEqual(["Code"]);
  expect(shown()).not.toContain("Nothing");
  await act(async () => root.unmount());
  root = createRoot(container);
  const none = fakeHost({}, { found: [empty(graph), empty(code)] });
  await draw([], none.host);
  await press("Add from a quark");
  await act(async () => vi.advanceTimersByTime(0));
  expect(groups()).toEqual([]);
  expect(shown().match(/Nothing to add yet/g)).toHaveLength(1);
});

test("a picker row says its owner's line beside its title, so two of one name tell apart, and a quark's list offers no Open beside", async () => {
  vi.useFakeTimers();
  const phone = (id: string): GluonRef => ({ quark: code, kind: "device", id, title: "iPhone 17" });
  const [on, off] = [phone("on"), phone("off")];
  const { host } = fakeHost(
    {
      on: live("iPhone 17", { status: "iPhone simulator · On" }),
      off: live("iPhone 17", { status: "iPhone simulator · Off" }),
    },
    { found: [{ quark: code, icon: "code.svg", gluons: [on, off], more: false }] },
  );
  await draw([on], host);
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((each) => each.textContent?.startsWith("iPhone 17"))
      ?.click(),
  );
  const labels = [...container.querySelectorAll("button")].map((each) =>
    each.getAttribute("aria-label"),
  );
  expect(labels).toContain("Open iPhone 17 in Code");
  expect(labels.filter((label) => label?.endsWith(" beside"))).toEqual([]);
  await press("Add from a quark");
  await act(async () => vi.advanceTimersByTime(0));
  const options = [...container.querySelectorAll('[role="option"]')].map(
    (item) => item.textContent,
  );
  expect(options).toEqual(["iPhone 17iPhone simulator · On", "iPhone 17iPhone simulator · Off"]);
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

test("Escape or a press away closes the picker, and Escape gives the focus back to Add from a quark", async () => {
  const { host } = fakeHost({});
  await draw([], host);
  const search = () => container.querySelector('input[aria-label="Search"]');
  await press("Add from a quark");
  await act(async () => {
    search()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(search()).toBeNull();
  expect(document.activeElement).toBe(button("Add from a quark"));
  await press("Add from a quark");
  await act(async () => {
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(search()).toBeNull();
});

test("Add from a quark is an icon at the list's heading, empty or full; a second press closes its picker", async () => {
  const { host } = fakeHost({ checkout: live("Checkout"), fix: live("Fix login") });
  const heading = () => container.querySelector("section[aria-label='Gluons'] h3");
  const search = () => container.querySelector('input[aria-label="Search"]');
  await draw([], host);
  expect(heading()?.textContent).toBe("Gluons");
  expect(heading()?.parentElement?.contains(button("Add from a quark"))).toBe(true);
  expect(button("Add from a quark").textContent).toBe("");
  expect(shown()).toContain(GLUON_HINT);
  await act(async () => root.unmount());
  root = createRoot(container);
  await draw([session, fix], host);
  expect(heading()?.parentElement?.contains(button("Add from a quark"))).toBe(true);
  expect(shown()).not.toContain(GLUON_HINT);
  await press("Add from a quark");
  expect(search()).not.toBeNull();
  // The press itself is a press away for the picker; it doesn't open it again.
  await act(async () => {
    button("Add from a quark").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    button("Add from a quark").click();
  });
  expect(search()).toBeNull();
});

test("the picker says why a quark has no answer, and what to do", async () => {
  vi.useFakeTimers();
  const brain = { quark: { id: "brain", installation: "i-brain", title: "Brain" }, icon: "b.svg" };
  const problem = { message: "Brain can't reach Canvas", guidance: "Check Infra." };
  const { host } = fakeHost({}, { failed: [{ quark: brain, problem }] });
  await draw([], host);
  await press("Add from a quark");
  await act(async () => vi.advanceTimersByTime(0));
  expect(shown()).toContain(problem.message);
  expect(shown()).toContain(problem.guidance);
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

test("a row drags into another list, and within its own reorders its quark's rows", async () => {
  const { host } = fakeHost({
    checkout: live("Checkout"),
    fix: live("Fix login"),
    web: live("web"),
  });
  await act(async () =>
    root.render(
      <GluonHostContext.Provider value={host}>
        <Holder start={[session, fix, web]} host={host} />
        <Holder start={[]} host={host} label="Other" />
      </GluonHostContext.Provider>,
    ),
  );
  await drag(button("Fix login"), button("Checkout"));
  expect(groups()).toEqual(["Code: Fix login, Checkout", "Architecture: web"]);
  await drag(button("Fix login"), region("Other"));
  expect(region("Other").textContent).toContain("Fix login");
});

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

test("an off quark that stays off after Turn on offers Turn on again", async () => {
  vi.useFakeTimers();
  const brain = { quark: { id: "brain", installation: "i-brain", title: "Brain" }, icon: "b.svg" };
  const { host } = fakeHost({}, { off: [brain] });
  await draw([], host);
  await press("Add from a quark");
  await act(async () => vi.advanceTimersByTime(0));
  await press("Turn on");
  await act(async () => vi.advanceTimersByTime(SEARCH_PAUSE_MS));
  expect(shown()).toContain("Brain is off");
  expect(button("Turn on").disabled).toBe(false);
});
