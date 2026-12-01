import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as TestClock from "effect/testing/TestClock";
import { toast } from "sonner";
import { expect, test, vi } from "vitest";
import {
  dragAppearanceAtom,
  keepAppearanceAtom,
  savedAppearanceAtom,
} from "../src/renderer/shell/appearance.ts";
import { asked, saying, settled } from "../src/renderer/shell/main.ts";
import { changeOnboardingAtom, onboardingAtom } from "../src/renderer/shell/onboarding.ts";
import { keepPersonAtom, personAtom } from "../src/renderer/shell/person.ts";
import { keepViewPreferencesAtom, viewPreferencesAtom } from "../src/renderer/shell/preferences.ts";
import { shellValues } from "../src/renderer/shell/registry.tsx";
import {
  type Appearance,
  type AppearanceSnapshot,
  DEFAULT_APPEARANCE,
} from "../src/sdk/appearance.ts";
import { FIRST_OPEN } from "../src/sdk/onboarding.ts";
import type { Onboarding } from "../src/sdk/onboarding-schema.ts";
import type { Person } from "../src/sdk/person.ts";
import type { ViewPreferences, ViewPreferencesSnapshot } from "../src/sdk/preferences.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { desktopBridge, refused } from "./bridge-fixture.ts";
import { HERE } from "./window-fixture.ts";

const settle = () => new Promise<void>((done) => setImmediate(done));
/** What the page's toaster would draw. */
const said = () => toast.getToasts().map((shown) => "title" in shown && shown.title);

function pushes<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    onChange: (listener: (value: T) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send: (value: T) => {
      for (const listener of listeners) listener(value);
    },
  };
}

test("a page shows the saved appearance, onboarding, person and preferences pushed by main", () => {
  const bridge = desktopBridge();
  const appearance = pushes<AppearanceSnapshot>();
  const onboarding = pushes<Onboarding>();
  const person = pushes<Person>();
  const preferences = pushes<ViewPreferencesSnapshot>();
  const registry = AtomRegistry.make({
    initialValues: shellValues({
      ...bridge,
      appearance: { ...bridge.appearance, onChange: appearance.onChange },
      onboarding: { ...bridge.onboarding, onChange: onboarding.onChange },
      person: { ...bridge.person, onChange: person.onChange },
      viewPreferences: { ...bridge.viewPreferences, onChange: preferences.onChange },
    }),
  });
  registry.mount(savedAppearanceAtom);
  registry.mount(onboardingAtom(HERE));
  registry.mount(personAtom(HERE));
  registry.mount(viewPreferencesAtom);

  const compact = { ...DEFAULT_APPEARANCE, density: "compact" } as const;
  appearance.send(appearanceSnapshot({ appearance: compact }));
  onboarding.send({ ...FIRST_OPEN, greeted: true });
  person.send({ name: "Grace" });
  preferences.send({ ok: true, preferences: { timeFormat: "24h" } });

  expect(registry.get(savedAppearanceAtom)).toEqual(compact);
  expect(registry.get(onboardingAtom(HERE))).toEqual({ ...FIRST_OPEN, greeted: true });
  expect(registry.get(personAtom(HERE))).toEqual({ name: "Grace" });
  expect(registry.get(viewPreferencesAtom)).toEqual({ timeFormat: "24h" });
});

/** A page whose main keeps each preference save when the test says. */
function page() {
  const saves: { next: ViewPreferences; kept(): void; refused(): void }[] = [];
  const { onChange, send } = pushes<ViewPreferencesSnapshot>();
  const bridge = desktopBridge({
    viewPreferences: {
      onChange,
      snapshot: { ok: true, preferences: {} },
      save: (next) =>
        new Promise<void>((resolve, reject) =>
          saves.push({
            next,
            kept: () => {
              send({ ok: true, preferences: next });
              resolve();
            },
            refused: () => reject(refused("Save refused")),
          }),
        ),
      restoreDefaults: async () => ({ ok: true, preferences: {} }),
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  registry.mount(viewPreferencesAtom);
  const keep = (next: ViewPreferences) => void settled(registry.get(keepViewPreferencesAtom)(next));
  return { keep, saves, send, shown: () => registry.get(viewPreferencesAtom) };
}

test("a change shows at once, saves go to main one at a time in order, and a refused latest save shows what main last kept", async () => {
  const { keep, saves, shown } = page();
  keep({ send: "mod-enter" });
  expect(shown()).toEqual({ send: "mod-enter" });
  keep({ send: "enter" });
  expect(shown()).toEqual({ send: "enter" });
  await settle();
  expect(saves.map((save) => save.next)).toEqual([{ send: "mod-enter" }]);
  saves[0]?.kept();
  await vi.waitFor(() =>
    expect(saves.map((save) => save.next)).toEqual([{ send: "mod-enter" }, { send: "enter" }]),
  );
  saves[1]?.refused();
  await vi.waitFor(() => expect(shown()).toEqual({ send: "mod-enter" }));
});

test("a pushed preference waits behind a pending local save and shows if the save is refused", async () => {
  const { keep, saves, send, shown } = page();
  keep({ send: "mod-enter" });
  await settle();
  send({ ok: true, preferences: { timeFormat: "24h" } });
  expect(shown()).toEqual({ send: "mod-enter" });
  saves[0]?.refused();
  await settle();
  expect(shown()).toEqual({ timeFormat: "24h" });
});

test("a refused save that a newer change has replaced leaves the newer change showing", async () => {
  const { keep, saves, shown } = page();
  keep({ send: "mod-enter" });
  keep({ send: "enter" });
  await settle();
  saves[0]?.refused();
  await settle();
  expect(shown()).toEqual({ send: "enter" });
  saves[1]?.kept();
  await settle();
  expect(shown()).toEqual({ send: "enter" });
});

test("personal answers show at once, save in order, and a refusal shows the answer main kept", async () => {
  const saves: { next: Person; kept(as: Person): void; refused(): void }[] = [];
  let secondAsked!: () => void;
  const second = new Promise<void>((asked) => {
    secondAsked = asked;
  });
  const bridge = desktopBridge({
    person: {
      snapshot: { name: "Ada" },
      save: (next) =>
        new Promise<Person>((resolve, reject) => {
          saves.push({
            next,
            kept: resolve,
            refused: () => reject(refused("the disk is full")),
          });
          if (saves.length === 2) secondAsked();
        }),
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  registry.mount(personAtom(HERE));
  const keep = registry.get(keepPersonAtom(HERE));
  const first = settled(keep({ name: " Grace " }));
  expect(registry.get(personAtom(HERE))).toEqual({ name: " Grace " });
  const later = settled(keep({ name: "Grace", work: "Compilers" }));
  await settle();
  expect(registry.get(personAtom(HERE))).toEqual({ name: "Grace", work: "Compilers" });
  expect(saves.map((save) => save.next)).toEqual([{ name: " Grace " }]);
  saves[0]?.kept({ name: "Grace" });
  expect(await first).toBeUndefined();
  await second;
  expect(saves[1]?.next).toEqual({ name: "Grace", work: "Compilers" });
  expect(registry.get(personAtom(HERE))).toEqual({ name: "Grace", work: "Compilers" });
  saves[1]?.refused();
  expect(await later).toEqual({ message: "the disk is full" });
  expect(registry.get(personAtom(HERE))).toEqual({ name: "Grace" });
});

test("a save that fails for no reason main gave is said as Matter's unexpected failure, and the preference shows what main last kept", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const bridge = desktopBridge({
      viewPreferences: {
        snapshot: { ok: true, preferences: { send: "enter" } },
        save: async () => {
          throw new Error("no handler");
        },
        restoreDefaults: async () => ({ ok: true, preferences: {} }),
      },
    });
    const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
    registry.mount(viewPreferencesAtom);
    expect(await settled(registry.get(keepViewPreferencesAtom)({ send: "mod-enter" }))).toEqual({
      message: "Matter couldn't do that",
    });
    expect(registry.get(viewPreferencesAtom)).toEqual({ send: "enter" });
    expect(said()).toContain("That setting was not saved: Matter couldn't do that");
    expect(String(logged.mock.calls[0]?.[1])).toContain("no handler");
  } finally {
    toast.dismiss();
    logged.mockRestore();
  }
});

test("preferences main can't read take no save: nothing shows and nothing is sent", async () => {
  const save = vi.fn(async () => {});
  const bridge = desktopBridge({
    viewPreferences: {
      snapshot: { ok: false, problem: { message: "preferences.json can't be read" } },
      save,
      restoreDefaults: async () => ({ ok: true, preferences: {} }),
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  registry.mount(viewPreferencesAtom);
  expect(
    await settled(registry.get(keepViewPreferencesAtom)({ send: "mod-enter" })),
  ).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
  expect(registry.get(viewPreferencesAtom)).toBeUndefined();
});

test("the first open's changes show at once and are saved one at a time in the order made; one that changes nothing saves nothing, and one main refused is said", async () => {
  const saves: { next: Onboarding; kept(): void; refused(): void }[] = [];
  const bridge = desktopBridge({
    onboarding: {
      snapshot: FIRST_OPEN,
      save: (next) =>
        new Promise<void>((resolve, reject) =>
          saves.push({ next, kept: resolve, refused: () => reject(refused("The disk is full")) }),
        ),
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  const change = registry.get(changeOnboardingAtom(HERE));
  try {
    void settled(change({ advance: true }));
    expect(registry.get(onboardingAtom(HERE)).step).toBe("agent");
    void settled(change({ greeted: true }));
    expect(registry.get(onboardingAtom(HERE)).greeted).toBe(true);
    // Greeted already: nothing to keep.
    expect(await settled(change({ greeted: true }))).toBeUndefined();
    await settle();
    expect(saves.map((save) => save.next)).toEqual([{ ...FIRST_OPEN, step: "agent" }]);
    saves[0]?.kept();
    await vi.waitFor(() => expect(saves).toHaveLength(2));
    expect(saves[1]?.next).toEqual({ ...FIRST_OPEN, step: "agent", greeted: true });
    saves[1]?.refused();
    await vi.waitFor(() =>
      expect(said()).toContain("Your welcome progress was not saved: The disk is full"),
    );
    // What shows stays: the first open goes on all the same.
    expect(registry.get(onboardingAtom(HERE)).greeted).toBe(true);
    expect(saves).toHaveLength(2);
  } finally {
    toast.dismiss();
  }
});

test("a request interrupted on its way says nothing where the person is", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const waiting = Effect.runFork(
      asked(() => new Promise<void>(() => {})).pipe(saying((problem) => problem.message)),
    );
    await settle();
    await Effect.runPromise(Fiber.interrupt(waiting));
    expect(await settled(Effect.interrupt.pipe(saying((problem) => problem.message)))).toBe(
      undefined,
    );
    expect(said()).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
  } finally {
    toast.dismiss();
    logged.mockRestore();
  }
});

it.effect(
  "a slider's drag shows each step at once and saves the look once it rests; a look kept meanwhile is saved now, in the wait's place",
  () =>
    Effect.gen(function* () {
      const saves: Appearance[] = [];
      const bridge = desktopBridge({
        appearance: {
          snapshot: appearanceSnapshot(),
          save: async (next) => void saves.push(next),
        },
      });
      const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
      registry.mount(savedAppearanceAtom);
      const drag = registry.get(dragAppearanceAtom);
      const keep = registry.get(keepAppearanceAtom);
      const look = (blur: number): Appearance => ({
        ...DEFAULT_APPEARANCE,
        glass: { ...DEFAULT_APPEARANCE.glass, blur },
      });
      const saved = () => saves.map((look) => look.glass.blur);
      yield* Effect.forkScoped(drag(look(4)), { startImmediately: true });
      expect(registry.get(savedAppearanceAtom).glass.blur).toBe(4);
      yield* Effect.forkScoped(drag(look(8)), { startImmediately: true });
      expect(registry.get(savedAppearanceAtom).glass.blur).toBe(8);
      yield* TestClock.adjust(299);
      expect(saved()).toEqual([]);
      yield* TestClock.adjust(1);
      expect(saved()).toEqual([8]);
      yield* Effect.forkScoped(drag(look(12)), { startImmediately: true });
      yield* keep(look(16));
      yield* TestClock.adjust(1_000);
      expect(saved()).toEqual([8, 16]);
      expect(registry.get(savedAppearanceAtom).glass.blur).toBe(16);
    }),
);

test("a look main refuses goes back to the one main last kept, unless a newer look shows", async () => {
  const saves: { next: Appearance; kept(): void; refused(): void }[] = [];
  const snapshot = appearanceSnapshot();
  const bridge = desktopBridge({
    appearance: {
      snapshot,
      save: (next) =>
        new Promise<void>((resolve, reject) =>
          saves.push({ next, kept: resolve, refused: () => reject(refused("The disk is full")) }),
        ),
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  registry.mount(savedAppearanceAtom);
  const keep = (next: Appearance) => void settled(registry.get(keepAppearanceAtom)(next));
  try {
    const latte = { ...DEFAULT_APPEARANCE, theme: "catppuccin-latte" };
    keep(latte);
    expect(registry.get(savedAppearanceAtom)).toEqual(latte);
    await settle();
    saves[0]?.refused();
    await vi.waitFor(() => expect(registry.get(savedAppearanceAtom)).toEqual(snapshot.appearance));
    // Kept, then refused while a newer look shows: the newer one stays.
    keep(latte);
    await settle();
    saves[1]?.kept();
    await settle();
    const white = { ...DEFAULT_APPEARANCE, theme: "white" };
    keep(white);
    await settle();
    keep({ ...white, font: "departure-mono" });
    saves[2]?.refused();
    await settle();
    expect(registry.get(savedAppearanceAtom)).toEqual({ ...white, font: "departure-mono" });
    saves[3]?.refused();
    await settle();
    expect(registry.get(savedAppearanceAtom)).toEqual(latte);
  } finally {
    toast.dismiss();
  }
});
