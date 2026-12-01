import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, test } from "vitest";
import { settled } from "../src/renderer/shell/main.ts";
import {
  matterAtom,
  quarkAtom,
  quarksOfAtom,
  startAgainAtom,
} from "../src/renderer/shell/matter-state.ts";
import { shellValues } from "../src/renderer/shell/registry.tsx";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { desktopBridge, noQuarkChanges } from "./bridge-fixture.ts";
import { HERE } from "./window-fixture.ts";

const quark = (id: string, status: QuarkDescriptor["status"]): QuarkDescriptor => ({
  manifest: {
    id,
    title: id,
    version: "1",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: id,
    operations: [],
  },
  installation: `${id}-install`,
  revision: "r1",
  enabled: true,
  // A quark with no backend, which is ready as installed.
  ...(status === "ready" ? { status, run: "none" as const } : { status }),
  source: { kind: "folder", path: `/quarks/${id}` },
});
/** Matter's state as main sends it: every quark a new object each time. */
const stateOf = (...quarks: QuarkDescriptor[]): MatterState =>
  structuredClone({
    quarks,
    hostStatus: "ready",
    permissions: { installations: {}, seeWindows: true },
  });

/** A page whose main pushes when the test says. */
function page(first: MatterState, quarks: DesktopBridge["quarks"] = noQuarkChanges) {
  let push!: (state: MatterState) => void;
  const bridge = desktopBridge({
    state: async () => first,
    subscribe: (listener) => {
      push = listener;
      return () => {};
    },
    quarks,
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  registry.mount(matterAtom(HERE));
  return { registry, push: (state: MatterState) => push(state) };
}
const settle = () => new Promise<void>((done) => setImmediate(done));

test("a push that changes one quark gives that quark a new entry and leaves the others theirs", async () => {
  const { registry, push } = page(stateOf(quark("board", "ready"), quark("notes", "ready")));
  await settle();
  const board = registry.get(quarkAtom(HERE)("board"));
  const notes = registry.get(quarkAtom(HERE)("notes"));
  expect(board?.status).toBe("ready");
  push(stateOf(quark("board", "ready"), quark("notes", "starting")));
  await settle();
  expect(registry.get(quarkAtom(HERE)("board"))).toBe(board);
  expect(registry.get(quarksOfAtom(HERE))[0]).toBe(board);
  expect(registry.get(quarkAtom(HERE)("notes"))).not.toBe(notes);
  expect(registry.get(quarkAtom(HERE)("notes"))?.status).toBe("starting");
});

test("a quark the person starts again reads as starting from the press until main answers", async () => {
  let answer!: (change: Awaited<ReturnType<DesktopBridge["quarks"]["startAgain"]>>) => void;
  const asked: string[] = [];
  const { registry } = page(stateOf(quark("board", "failed"), quark("notes", "failed")), {
    ...noQuarkChanges,
    startAgain: (id) => {
      asked.push(id);
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
  });
  await settle();
  const started = settled(registry.get(startAgainAtom(HERE))("board"));
  await settle();
  expect(asked).toEqual(["board"]);
  expect(registry.get(quarkAtom(HERE)("board"))?.status).toBe("starting");
  expect(registry.get(quarkAtom(HERE)("notes"))?.status).toBe("failed");
  answer({ ok: false, problem: { message: "Still broken" } });
  expect(await started).toEqual({ message: "Still broken" });
  expect(registry.get(quarkAtom(HERE)("board"))?.status).toBe("failed");
});
