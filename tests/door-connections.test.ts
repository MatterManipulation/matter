import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, test } from "vitest";
import { Connection } from "../src/door/connection.ts";
import { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import type { Presence } from "../src/sdk/desktop.ts";
import { heardOn, testSides } from "./test-connection.ts";

/** The connections of one Matter, and the quarks on screen it publishes. */
const matter = () =>
  ManagedRuntime.make(Layer.mergeAll(Connections.layer, QuarkStates.layer({ installed: [] })));
const shared = matter();

/** One connection, in a scope of its own whose end is its end, hearing its
 * pushes in `heard`. */
function connect(runtime: ReturnType<typeof matter> = shared, presence?: Presence) {
  const scope = Effect.runSync(Scope.make());
  const { sides, heard } = testSides(presence);
  const connection = runtime.runSync(
    Connections.use((connections) => connections.open({ device: "a-device" }, sides)).pipe(
      Scope.provide(scope),
    ),
  );
  return { connection, heard, end: () => Effect.runPromise(Scope.close(scope, Exit.void)) };
}

test("a handler's push reaches the connection that asked, and no other", async () => {
  const door = makeDoor<never>(() => {});
  door.answer("matter.state", () =>
    Effect.gen(function* () {
      (yield* Connection).push("matter.onShowWaiting", null);
      return { quarks: [] } as never;
    }),
  );
  const asking = connect();
  const other = connect();
  await Effect.runPromise(door.dispatch(asking.connection, "matter.state", []));
  expect(asking.heard).toEqual([["matter.onShowWaiting", null]]);
  expect(other.heard).toEqual([]);
});

test("a push to everyone reaches every connection live, and none that ended", async () => {
  const runtime = matter();
  const first = connect(runtime);
  const second = connect(runtime);
  const tell = (line: string) =>
    runtime.runSync(
      Connections.use((connections) =>
        Effect.sync(() => connections.everyone("matter.quarkLogs.subscribe", "pages", line)),
      ),
    );
  tell("one");
  await first.end();
  tell("two");
  expect(heardOn(first.heard, "matter.quarkLogs.subscribe")).toEqual([["pages", "one"]]);
  expect(heardOn(second.heard, "matter.quarkLogs.subscribe")).toEqual([
    ["pages", "one"],
    ["pages", "two"],
  ]);
});

test("the person looks at Matter while one connection of two has their focus, and not once it ends", async () => {
  const runtime = matter();
  const focused = () =>
    runtime.runSync(Connections.use((connections) => Effect.sync(connections.focused)));
  connect(runtime, { visible: true, focused: false });
  expect(focused()).toBe(false);
  const looked = connect(runtime, { visible: true, focused: false });
  expect(focused()).toBe(false);
  // What a client says of itself is its presence from then.
  looked.connection.report({ visible: true, focused: true });
  expect(focused()).toBe(true);
  await looked.end();
  expect(focused()).toBe(false);
});

test("the quarks on screen are every connection's together, and a connection's end takes only its own", async () => {
  const runtime = matter();
  const read = () =>
    [...runtime.runSync(QuarkStates.use((states) => SubscriptionRef.get(states.seen)))].sort();
  const set = (connection: Connection["Service"], ids: string[]) =>
    runtime.runSync(
      QuarkStates.use((states) => states.setSeen(ids)).pipe(
        Effect.provideService(Connection, connection),
      ),
    );
  const first = connect(runtime);
  const second = connect(runtime);
  set(first.connection, ["pages", "notes"]);
  set(second.connection, ["notes", "board"]);
  expect(read()).toEqual(["board", "notes", "pages"]);
  // One says anew: only its own changes.
  set(first.connection, ["pages"]);
  expect(read()).toEqual(["board", "notes", "pages"]);
  await second.end();
  expect(read()).toEqual(["pages"]);
});
