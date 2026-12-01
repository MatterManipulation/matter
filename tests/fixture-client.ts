import { windowPort } from "../src/renderer/window-port.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { failureError } from "../src/sdk/errors.ts";
import { type InputOf, type OutputOf, SERVICE } from "../src/sdk/service.ts";
import { type Status, Workspace } from "./fixtures/host-quark/src/service.ts";

type Members = (typeof Workspace)[typeof SERVICE]["members"];
type FixtureService = {
  [K in keyof Members as K extends "status" | "list" ? never : K]: (
    input: InputOf<Members[K]> extends void ? Record<string, never> : InputOf<Members[K]>,
    signal?: AbortSignal,
  ) => Promise<OutputOf<Members[K]>>;
} & { status: { value: typeof Status.Type | undefined } };
/** A window port on a test's bridge, with explicit lifetime and snapshot
 * readiness: bound, as a window's is, to the run its quark is in when it
 * opens, so a quark that starts again is reached by binding again. */
export function bindFixture(id: string, desktop: DesktopBridge) {
  let port: ReturnType<typeof windowPort> | undefined;
  const status: FixtureService["status"] = { value: undefined };
  let ready: Promise<void>;
  /** Which opening is the binding's own: a dispose or a rebind while one
   * reads Matter's state makes it stale, and it then opens nothing. */
  let opening = 0;
  const open = () => {
    const mine = ++opening;
    ready = desktop.state().then(
      ({ quarks }) =>
        new Promise((resolve) => {
          if (mine !== opening) return resolve();
          const run = quarks.find((quark) => quark.manifest.id === id)?.run;
          if (typeof run !== "number") throw new Error(`${id} has no run to bind to`);
          port = windowPort(desktop, id, run, () => {
            status.value = undefined;
          });
          port.live("workspace", "status", {
            value: (value) => {
              status.value = value as typeof Status.Type;
              resolve();
            },
            lost: () => {
              status.value = undefined;
            },
          });
        }),
    );
  };
  open();
  const methods = Object.fromEntries(
    Object.keys(Workspace[SERVICE].members)
      .filter((name) => name !== "status" && name !== "list")
      .map((member) => [
        member,
        async (input: unknown, signal = new AbortController().signal) => {
          if (!port) throw new Error("Window is closed");
          const reply = await port.call("workspace", member, input, signal);
          if (!reply.ok) throw failureError(reply.error);
          return reply.value;
        },
      ]),
  );
  return {
    service: { ...methods, status } as FixtureService,
    ready: () => ready,
    async rebind(enabled: boolean) {
      opening += 1;
      port?.dispose();
      port = undefined;
      status.value = undefined;
      if (enabled) open();
    },
    async dispose() {
      opening += 1;
      port?.dispose();
      port = undefined;
      status.value = undefined;
    },
  };
}
