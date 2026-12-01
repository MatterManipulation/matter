// This computer asking another's agents' routes (`Computers.tool`,
// `Computers.follow`): what it sends, and how each answer reads.
import { writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import {
  COMPUTER_ANSWER_MAX_BYTES,
  COMPUTER_HELPERS_PATH,
  COMPUTER_TOOL_PATH,
} from "../src/contract/computer-agents.ts";
import { COMPUTER_PATH, NOT_PAIRED_HEADER } from "../src/contract/computer-paths.ts";
import { Devices } from "../src/door/devices.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { Computers } from "../src/server/computers.ts";
import { Updates } from "../src/updates/updates.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const STUDIO = { id: "00000000-0000-4000-8000-000000000001", name: "studio" };
const MAC = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "mac",
  origin: "https://mac.example.ts.net:4100",
  session: "2".repeat(43),
};
const OFF = { ...MAC, id: "00000000-0000-4000-8000-000000000003", name: "off", off: true };

/** What the other computer heard: path, its cookie, and the body. */
interface Heard {
  path: string | undefined;
  cookie: string | undefined;
  body: unknown;
}
const read = (request: IncomingMessage) =>
  new Promise<string>((done) => {
    let text = "";
    request.on("data", (part) => {
      text += part;
    });
    request.on("end", () => done(text));
  });

/** Who the computer says it is: the Mac, on this Matter's build unless `build` says. */
const who = (build = "tests") => ({ id: MAC.id, name: MAC.name, build });

/** A loopback computer answering each request as `answer` says; nothing for
 * `silent`. Who it is it answers apart, as `says` (this Matter's by default). */
const playing = (
  heard: Heard[],
  answer: () => { status: number; body?: unknown; headers?: Record<string, string> } | "silent",
  says: () => unknown = () => who(),
  asked = { who: 0 },
) =>
  new Promise<Server>((listening) => {
    const server = createServer((request, response) => {
      if (request.method === "GET" && request.url === COMPUTER_PATH) {
        asked.who++;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(says()));
        return;
      }
      void read(request).then((text) => {
        heard.push({
          path: request.url,
          cookie: request.headers.cookie,
          body: JSON.parse(text),
        });
        const said = answer();
        if (said === "silent") return;
        response.writeHead(said.status, {
          "content-type": "application/json",
          ...(said.headers ?? {}),
        });
        response.end(said.body === undefined ? "" : JSON.stringify(said.body));
      });
    });
    server.listen(0, "127.0.0.1", () => listening(server));
  });
const stop = (server: Server) =>
  new Promise<void>((closed) => {
    server.closeAllConnections();
    server.close(() => closed());
  });

const layerAt = (home: string, port: number) =>
  Computers.layerWith(() => new URL(`http://127.0.0.1:${port}`)).pipe(
    Layer.provideMerge(Updates.layerOff("0.0.0-test", false)),
    Layer.provideMerge(ThisComputer.layer),
    Layer.provideMerge(Devices.layerWith(fakeTailscale())),
    Layer.provideMerge(HomeFiles.layer),
    Layer.provide(Home.layerTest(home)),
  );
const homeWith = async (computers: readonly unknown[]) => {
  const home = await tempFolder("computer-agents-client");
  await writeFile(join(home, "computer.json"), JSON.stringify(STUDIO));
  await writeFile(join(home, "computers.json"), JSON.stringify({ computers }));
  return home;
};

const ANSWER = { content: [{ type: "text", text: "Subagent started." }] };
const START = {
  tool: MATTER_TOOLS.subagentStart,
  input: { engine: "codex", description: "Fix", prompt: "Fix it." },
  origin: {
    conversation: { kind: "matter" as const },
    call: "call-1",
    helper: "a".repeat(32),
    bound: { access: "asks" as const, run: 1, at: 1 },
  },
};

it.effect(
  "a tool call goes as this computer's device with this build, and each status reads as the contract says",
  () =>
    Effect.gen(function* () {
      const heard: Heard[] = [];
      const answers: { status: number; body?: unknown; headers?: Record<string, string> }[] = [
        { status: 200, body: ANSWER },
        // Matter's own word that this device isn't paired there.
        { status: 404, headers: { [NOT_PAIRED_HEADER]: "1" } },
        // A bare 404, as a gateway answers in front of a Matter quitting
        // or starting: away, tried again.
        { status: 404 },
        { status: 503 },
        { status: 400 },
        { status: 200, body: { content: [] } },
      ];
      const server = yield* Effect.acquireRelease(
        Effect.promise(() => playing(heard, () => answers.shift() ?? { status: 500 })),
        (each) => Effect.promise(() => stop(each)),
      );
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => homeWith([MAC, OFF]));
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        const ask = computers.tool(MAC.id, START, Duration.seconds(30));
        expect(yield* ask).toEqual(ANSWER);
        expect(heard[0]).toEqual({
          path: COMPUTER_TOOL_PATH,
          cookie: expect.stringContaining(MAC.session),
          body: { ...START, build: "tests" },
        });
        expect(yield* Effect.flip(ask)).toMatchObject({ _tag: "COMPUTER_UNPAIRED" });
        expect(yield* Effect.flip(ask)).toMatchObject({ _tag: "COMPUTER_UNREACHABLE" });
        // Restarting there, or its Remote access off: away, nothing was done.
        expect(yield* Effect.flip(ask)).toMatchObject({ _tag: "COMPUTER_UNREACHABLE" });
        expect(yield* Effect.flip(ask)).toMatchObject({ _tag: "COMPUTER_ANSWERED_WRONG" });
        expect(yield* Effect.flip(ask)).toMatchObject({ _tag: "COMPUTER_ANSWERED_WRONG" });
        // One not added here points the agent to the list of those that are.
        expect(
          yield* Effect.flip(
            computers.tool("00000000-0000-4000-8000-0000000000ff", START, Duration.seconds(30)),
          ),
        ).toMatchObject({
          _tag: "COMPUTER_NOT_ADDED",
          agentGuidance: expect.stringContaining("matter_computers"),
        });
        // One off here is asked nothing.
        const before = heard.length;
        expect(
          yield* Effect.flip(computers.tool(OFF.id, START, Duration.seconds(30))),
        ).toMatchObject({ _tag: "COMPUTER_OFF" });
        expect(heard.length).toBe(before);
        // A follow carries the truth and its wait, and reads its answer.
        answers.push({ status: 200, body: { helpers: [] } });
        const truth = {
          helpers: [{ helper: "a".repeat(32), bound: START.origin.bound, stop: false }],
          waitMs: 0,
        } as const;
        expect(yield* computers.follow(MAC.id, truth)).toEqual({ helpers: [] });
        expect(heard.at(-1)).toMatchObject({
          path: COMPUTER_HELPERS_PATH,
          body: { ...truth, build: "tests" },
        });
        // Another build there: refused, and not asked again within the minute.
        answers.push({ status: 409 });
        expect(yield* Effect.flip(ask)).toMatchObject({ _tag: "COMPUTER_OUTDATED" });
        const after = heard.length;
        expect(yield* Effect.flip(computers.follow(MAC.id, truth))).toMatchObject({
          _tag: "COMPUTER_OUTDATED",
        });
        expect(heard.length).toBe(after);
      }).pipe(Effect.provide(layerAt(home, port)));
    }).pipe(Effect.scoped),
);

it.effect(
  "a request refused as unreadable by a computer now on another build reads as needing an update",
  () =>
    Effect.gen(function* () {
      const heard: Heard[] = [];
      // It said this build when it was added, and updated since.
      let build = "tests";
      const server = yield* Effect.acquireRelease(
        Effect.promise(() =>
          playing(
            heard,
            () => ({ status: 400 }),
            () => who(build),
          ),
        ),
        (each) => Effect.promise(() => stop(each)),
      );
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => homeWith([MAC]));
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        const ask = computers.tool(MAC.id, START, Duration.seconds(30));
        // Still this build: a request it can't read is answered wrong.
        expect(yield* Effect.flip(ask)).toMatchObject({ _tag: "COMPUTER_ANSWERED_WRONG" });
        build = "newer";
        expect(yield* Effect.flip(ask)).toMatchObject({
          _tag: "COMPUTER_OUTDATED",
          message: expect.stringContaining("mac"),
        });
        // Known so: not asked again within the minute.
        const after = heard.length;
        expect(yield* Effect.flip(ask)).toMatchObject({ _tag: "COMPUTER_OUTDATED" });
        expect(heard.length).toBe(after);
      }).pipe(Effect.provide(layerAt(home, port)));
    }).pipe(Effect.scoped),
);

it.effect(
  "a computer that never takes the request is unreachable, surely not done; one that takes it and never answers didn't answer, by the clock",
  () =>
    Effect.gen(function* () {
      const heard: Heard[] = [];
      const took = yield* Deferred.make<void>();
      const server = yield* Effect.acquireRelease(
        Effect.promise(() =>
          playing(heard, () => {
            Deferred.doneUnsafe(took, Effect.void);
            return "silent";
          }),
        ),
        (each) => Effect.promise(() => stop(each)),
      );
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => homeWith([MAC]));
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        const ask = yield* Effect.forkChild(computers.tool(MAC.id, START, Duration.seconds(30)));
        yield* Deferred.await(took);
        yield* TestClock.adjust("30 seconds");
        expect(yield* Effect.flip(Fiber.join(ask))).toMatchObject({
          _tag: "COMPUTER_DIDNT_ANSWER",
          // Its outcome isn't known: read it before starting another.
          agentGuidance: expect.stringContaining("matter_subagent_read"),
        });
      }).pipe(Effect.provide(layerAt(home, port)));
      // Nothing listens there: the connection never opens.
      const closed = yield* Effect.promise(
        () =>
          new Promise<number>((free) => {
            const probe = createServer().listen(0, "127.0.0.1", () => {
              const { port: was } = probe.address() as { port: number };
              probe.close(() => free(was));
            });
          }),
      );
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        expect(
          yield* Effect.flip(computers.tool(MAC.id, START, Duration.seconds(30))),
        ).toMatchObject({ _tag: "COMPUTER_UNREACHABLE" });
        // Nor can it say who this computer is to it: refused as it is, never none.
        expect(yield* Effect.flip(computers.knownAs(MAC.id))).toMatchObject({
          _tag: "COMPUTER_UNREACHABLE",
        });
      }).pipe(Effect.provide(layerAt(home, closed)));
    }).pipe(Effect.scoped),
);

/** A loopback computer that answers who it is, and each tool call as
 * `answer` says, given how many requests its connection has carried with
 * this one: `posts` hears each call's count, 1 on a new connection. */
const dropping = (posts: number[], answer: (carried: number, response: ServerResponse) => void) =>
  new Promise<Server>((listening) => {
    const carried = new WeakMap<object, number>();
    const server = createServer((request, response) => {
      const count = (carried.get(request.socket) ?? 0) + 1;
      carried.set(request.socket, count);
      if (request.method === "GET" && request.url === COMPUTER_PATH) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(who()));
        return;
      }
      posts.push(count);
      answer(count, response);
    });
    server.listen(0, "127.0.0.1", () => listening(server));
  });

it.effect(
  "a follow on a kept connection the other computer had closed goes once more on a new one; a follow on a new connection, one it began to answer, or any tool call, didn't answer and goes once",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWith([MAC]));
      const truth = { helpers: [], waitMs: 0 } as const;
      const answering = (response: ServerResponse) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ helpers: [] }));
      };
      /** One follow of a computer answering as `answer` says, or a tool call
       * with `tool`, after a follow it answered, whose connection is kept: how
       * it ended, and each request's count on its connection. */
      const call = (answer: (carried: number, response: ServerResponse) => void, tool = false) =>
        Effect.gen(function* () {
          const posts: number[] = [];
          let kept = false;
          const server = yield* Effect.acquireRelease(
            Effect.promise(() =>
              dropping(posts, (carried, response) =>
                kept ? answer(carried, response) : answering(response),
              ),
            ),
            (each) => Effect.promise(() => stop(each)),
          );
          const { port } = server.address() as { port: number };
          const ended = yield* Effect.gen(function* () {
            const computers = yield* Computers;
            yield* computers.follow(MAC.id, truth);
            kept = true;
            posts.length = 0;
            // What it answered, or how it failed.
            const asked: Effect.Effect<unknown, unknown> = tool
              ? computers.tool(MAC.id, START, Duration.seconds(30))
              : computers.follow(MAC.id, truth);
            return yield* Effect.match(asked, {
              onSuccess: (answer) => answer,
              onFailure: (failure) => failure,
            });
          }).pipe(Effect.provide(layerAt(home, port)));
          return { ended, posts };
        }).pipe(Effect.scoped);
      // That computer had closed the kept connection the follow is sent on:
      // it goes again on a new one.
      const unseen = yield* call((carried, response) =>
        carried > 1 ? response.socket?.destroy() : answering(response),
      );
      expect(unseen.posts).toEqual([2, 1]);
      expect(unseen.ended).toEqual({ helpers: [] });

      // A tool call may change something, and the reset doesn't prove it
      // never arrived: it isn't sent again, and may have been done.
      const changing = yield* call(
        (carried, response) => (carried > 1 ? response.socket?.destroy() : answering(response)),
        true,
      );
      expect(changing.posts).toEqual([2]);
      expect(changing.ended).toMatchObject({ _tag: "COMPUTER_DIDNT_ANSWER" });

      // Closed on the new connection too: that one isn't sent again.
      const twice = yield* call((_carried, response) => response.socket?.destroy());
      expect(twice.posts).toEqual([2, 1]);
      expect(twice.ended).toMatchObject({ _tag: "COMPUTER_DIDNT_ANSWER" });

      // Its answer had begun on the kept connection: it may be done there.
      const begun = yield* call((_carried, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        // Gone once its headers and a byte have left.
        response.write("{", () => response.socket?.destroy());
      });
      expect(begun.posts).toEqual([2]);
      expect(begun.ended).toMatchObject({ _tag: "COMPUTER_DIDNT_ANSWER" });
    }),
);

it.effect(
  "a computer that says it runs another Matter is asked nothing of its agents, and on refuses it",
  () =>
    Effect.gen(function* () {
      const heard: Heard[] = [];
      const asked = { who: 0 };
      const server = yield* Effect.acquireRelease(
        Effect.promise(() =>
          playing(
            heard,
            () => ({ status: 200, body: ANSWER }),
            () => who("older"),
            asked,
          ),
        ),
        (each) => Effect.promise(() => stop(each)),
      );
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => homeWith([MAC]));
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        expect(yield* computers.outdated(MAC.id)).toBe(false);
        expect(
          yield* Effect.flip(computers.tool(MAC.id, START, Duration.seconds(30))),
        ).toMatchObject({ _tag: "COMPUTER_OUTDATED" });
        expect(heard).toEqual([]);
        expect(asked.who).toBe(1);
        expect(yield* computers.outdated(MAC.id)).toBe(true);
        // Within the minute it is taken as said; after it, asked again.
        yield* Effect.flip(computers.tool(MAC.id, START, Duration.seconds(30)));
        expect(asked.who).toBe(1);
        yield* TestClock.adjust("61 seconds");
        yield* Effect.flip(computers.tool(MAC.id, START, Duration.seconds(30)));
        expect(asked.who).toBe(2);
      }).pipe(Effect.provide(layerAt(home, port)));
    }).pipe(Effect.scoped),
);

it.effect(
  "a tool answer larger than COMPUTER_ANSWER_MAX_BYTES stops reading and fails coded RESULT_TOO_LARGE",
  () =>
    Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<Server>((listening) => {
              const http = createServer((req, res) => {
                if (req.url === COMPUTER_PATH) {
                  res.writeHead(200, { "content-type": "application/json" });
                  res.end(JSON.stringify(who("tests")));
                  return;
                }
                req.resume();
                req.on("end", () => {
                  res.writeHead(200, { "content-type": "application/json" });
                  const chunk = Buffer.alloc(256 * 1024, 0x61);
                  const total = Math.ceil((COMPUTER_ANSWER_MAX_BYTES + 1024) / chunk.byteLength);
                  for (let i = 0; i < total; i++) res.write(chunk);
                  res.end();
                });
              });
              http.listen(0, "127.0.0.1", () => listening(http));
            }),
        ),
        (each) => Effect.promise(() => stop(each)),
      );
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => homeWith([MAC]));
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        const failed = yield* Effect.flip(computers.tool(MAC.id, START, Duration.seconds(30)));
        expect(failed).toMatchObject({ _tag: "RESULT_TOO_LARGE", code: "RESULT_TOO_LARGE" });
      }).pipe(Effect.provide(layerAt(home, port)));
    }).pipe(Effect.scoped),
);
