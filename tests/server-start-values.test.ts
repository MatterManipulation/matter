// The server as the shell starts it, on Node: from its start values alone,
// decoded from what their schema encoded, answering where it listens, with
// a fake shell connected as its desk. It waits on events alone: a close.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { expect, onTestFinished, test } from "vitest";
import { deskClient } from "../src/contract/desk-client.ts";
import { doorClient } from "../src/contract/door-client.ts";
import { serverStartSchema } from "../src/contract/server.ts";
import { APP_SERVED, doorAddress, holdSocket, QUITTING_CLOSE } from "../src/contract/start.ts";
import { startServer } from "../src/server/server-start.ts";
import { fakeDesk } from "./desk-link-fake.ts";
import { testRoot, testStart } from "./main-owners.ts";
import { tempFolder } from "./temp-folder.ts";

test("the server's start values round-trip their schema, and a function is none of them", async () => {
  const values = testStart(await tempFolder("start-values"), await tempFolder("start-root"));
  const sent = JSON.stringify(Schema.encodeSync(serverStartSchema)(values));
  expect(Schema.decodeUnknownSync(serverStartSchema)(JSON.parse(sent))).toEqual(values);
  expect(() =>
    Schema.decodeUnknownSync(serverStartSchema)({ ...values, locale: () => "en-US" }),
  ).toThrow();
});

test("the server starts from its decoded start values alone, answers where its desk and pages reach it, and its stop ends them", async () => {
  const home = await tempFolder("start-home");
  const encoded = JSON.stringify(
    Schema.encodeSync(serverStartSchema)(testStart(home, await testRoot())),
  );
  const server = startServer(Schema.decodeUnknownSync(serverStartSchema)(JSON.parse(encoded)));
  let stopped = false;
  onTestFinished(() => (stopped ? undefined : server.stop()));
  const reach = await server.listening;

  // The shell's desk, by the port and ticket it was answered, then a page
  // by a ticket the desk asked for.
  const scope = Effect.runSync(Scope.make());
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const desk = holdSocket(`ws://127.0.0.1:${reach.port}/?ticket=${reach.deskTicket}`);
  const client = await Effect.runPromise(Scope.provide(deskClient(desk), scope));
  await Effect.runPromise(Scope.provide(client.serve(fakeDesk([])), scope));
  const page = holdSocket(
    doorAddress(
      {
        kind: "app",
        door: `ws://127.0.0.1:${reach.port}`,
        ticket: await Effect.runPromise(client.raise.ticket()),
        windowState: { fullScreen: false },
        preload: __MATTER_BUILD__,
        platform: "linux",
        pathOf: () => null,
        served: APP_SERVED,
      },
      __MATTER_BUILD__,
    ),
  );
  await doorClient(page, async () => undefined).snapshot;

  stopped = true;
  await server.stop();
  expect(await page.closed).toMatchObject({ code: QUITTING_CLOSE });
  expect(await desk.closed).toMatchObject({ code: QUITTING_CLOSE });
});
