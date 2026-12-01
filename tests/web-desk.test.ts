import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import * as Ports from "../src/quark-host/ports.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { paletteTheme } from "../src/sdk/pages.ts";
import type { WebEvent } from "../src/sdk/web.ts";
import { WebDesk } from "../src/server/desks.ts";
import { registerPageIpc } from "../src/server/page-handlers.ts";
import { Looks } from "../src/server/themes.ts";
import { WebRoutes, webPort } from "../src/server/web-routes.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { heardOn, testSides } from "./test-connection.ts";

const quark = { id: "pages", installation: "inst1", revision: "r1" };
const handle = "0123456789abcdef0123456789abcdef";
const theme = paletteTheme(appearanceSnapshot().themes[0].palette);

/** The shell as the server's side sees it: closing a run says its surfaces
 * closed, as the shell does, and a shown page is served until its asker is
 * gone. */
const shellStandIn = Effect.gen(function* () {
  const { said } = yield* WebRoutes;
  const served = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
  const runs = yield* Ref.make<readonly string[]>([]);
  const desk = WebDesk.of({
    request: ({ run }) => Ref.update(runs, (all) => [...all, run]),
    gone: (owner) =>
      owner.kind === "run"
        ? Effect.sync(() =>
            said({
              type: "web",
              run: owner.run,
              event: { type: "closed", handle, reason: "stopping" },
            }),
          )
        : Ref.update(
            served,
            (all) => new Map([...all].filter(([, asker]) => asker !== owner.connection)),
          ),
    takeShortcuts: () => Effect.void,
    shown: () => Effect.void,
    take: () => Effect.void,
    showPage: ({ asker }) =>
      Effect.gen(function* () {
        const url = `matter-page://${(yield* Ref.get(served)).size}/`;
        yield* Ref.update(served, (all) => new Map(all).set(url, asker));
        return url;
      }),
    loopback: () => Effect.void,
    dropPage: (url) =>
      Ref.update(served, (all) => {
        const rest = new Map(all);
        rest.delete(url);
        return rest;
      }),
    drawPage: () => Effect.die(new Error("No page is drawn here")),
  });
  return { desk, served, runs };
});

const serverSide = WebRoutes.layer.pipe(Layer.provideMerge(Connections.layer));

describe("the server's side of the web port", () => {
  it.effect(
    "a run hears what its surfaces say until its end, the closing among it, and nothing after",
    () =>
      Effect.gen(function* () {
        const { desk, runs } = yield* shellStandIn;
        const { said } = yield* WebRoutes;
        const states = { bound: () => Effect.void } as unknown as QuarkStates["Service"];
        const port = yield* Ports.WebPages.pipe(
          Effect.provide(
            webPort.pipe(
              Layer.provide(Layer.succeed(WebDesk, desk)),
              Layer.provide(Layer.succeed(QuarkStates, states)),
            ),
          ),
        );
        const heard: WebEvent[] = [];
        const ended = yield* Scope.make();
        const pages = yield* port
          .open(quark, (event) => heard.push(event))
          .pipe(Scope.provide(ended));
        const other = yield* Scope.make();
        const otherPages = yield* port.open(quark, () => {}).pipe(Scope.provide(other));
        // Each run is named by an ID the server minted for it, as the shell
        // hears it with each request.
        yield* pages.request({ op: "close", handle }, false);
        yield* otherPages.request({ op: "close", handle }, false);
        const [run, otherRun] = yield* Ref.get(runs);
        expect(run).not.toEqual(otherRun);
        const moved = { type: "closed", handle, reason: "closed" } as const;
        said({ type: "web", run: otherRun ?? "", event: moved });
        said({ type: "web", run: run ?? "", event: moved });
        yield* Scope.close(ended, Exit.void);
        said({ type: "web", run: run ?? "", event: moved });
        expect(heard).toEqual([moved, { type: "closed", handle, reason: "stopping" }]);
      }).pipe(Effect.provide(serverSide), Effect.scoped),
  );

  it.effect(
    "a page shown for a connection is served until that connection ends, not a moment more",
    () =>
      Effect.gen(function* () {
        const { desk, served } = yield* shellStandIn;
        const door = makeDoor<WebDesk | Looks>(() => {});
        yield* Effect.provideService(registerPageIpc(door.answer as never), WebDesk, desk);
        const looks = {
          painted: Effect.succeed(appearanceSnapshot()),
        } as unknown as Looks["Service"];
        const connections = yield* Connections;
        const shows = (scope: Scope.Scope) =>
          Effect.gen(function* () {
            const asker = yield* connections
              .open("window", testSides().sides)
              .pipe(Scope.provide(scope));
            return door
              .dispatch(asker, "matter.pages.show", [{ html: "<p>hi</p>", theme }])
              .pipe(Effect.provideService(WebDesk, desk), Effect.provideService(Looks, looks));
          });
        const first = yield* Scope.make();
        const second = yield* Scope.make();
        const fromFirst = yield* shows(first);
        expect(yield* fromFirst).toMatchObject({ ok: true });
        expect(yield* fromFirst).toMatchObject({ ok: true });
        expect(yield* yield* shows(second)).toMatchObject({ ok: true });
        yield* Scope.close(first, Exit.void);
        expect([...(yield* Ref.get(served)).values()]).toHaveLength(1);
        yield* Scope.close(second, Exit.void);
        expect(yield* Ref.get(served)).toEqual(new Map());
      }).pipe(Effect.provide(serverSide), Effect.scoped),
  );

  it.effect(
    "a push the shell says reaches Matter's window's connection, and none while there is none",
    () =>
      Effect.gen(function* () {
        const { said } = yield* WebRoutes;
        said({ type: "window", push: "matter.pages.onWheel", args: ["matter-page://a/"] });
        const { sides, heard } = testSides();
        yield* (yield* Connections).open("window", sides);
        said({ type: "window", push: "matter.pages.onHeight", args: ["matter-page://a/", 320] });
        expect(heardOn(heard, "matter.pages.onWheel")).toEqual([]);
        expect(heardOn(heard, "matter.pages.onHeight")).toEqual([["matter-page://a/", 320]]);
      }).pipe(Effect.provide(serverSide), Effect.scoped),
  );
});
