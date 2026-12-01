import { once } from "node:events";
import { createServer as createHttpServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { jsonText, parseJson } from "../src/sdk/build/build-json.ts";
import { relay } from "../src/sdk/build/mcp-bridge.ts";
import { tempFolder } from "./temp-folder.ts";

const listening = (server: ReturnType<typeof createHttpServer>) =>
  Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(0, "127.0.0.1", () => resume(Effect.void));
    }),
    () =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );
const endpointOf = (server: ReturnType<typeof createHttpServer>) => ({
  MATTER_MCP_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/conversation`,
  MATTER_MCP_TOKEN: "session-token",
});

it.live(
  "the stdio bridge uses its conversation endpoint and token for requests and session cleanup",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("bridge-session"));
      const requests: { method?: string; token?: string }[] = [];
      const server = createHttpServer((request, response) => {
        requests.push({ method: request.method, token: request.headers.authorization });
        response.setHeader("content-type", "application/json");
        response.setHeader("mcp-session-id", "conversation-session");
        response.end(
          jsonText({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } }),
        );
      });
      yield* listening(server);
      const input = new PassThrough();
      const output = new PassThrough();
      const answer = yield* Effect.forkScoped(
        Effect.promise((signal) => once(output, "data", { signal })),
        { startImmediately: true },
      );
      const relayed = yield* Effect.forkScoped(
        relay(home, input, output, new PassThrough(), undefined, endpointOf(server)),
      );
      input.write(`${jsonText({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
      expect(parseJson(String((yield* Fiber.join(answer))[0]))).toMatchObject({
        id: 1,
        result: { protocolVersion: "2025-06-18" },
      });
      input.end();
      yield* Fiber.join(relayed);
      // Its session's stream too, opened before the client hears it is connected.
      expect(requests).toEqual([
        { method: "POST", token: "Bearer session-token" },
        { method: "GET", token: "Bearer session-token" },
        { method: "DELETE", token: "Bearer session-token" },
      ]);
    }),
);

it.live("concurrent requests share a failed session handshake", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("bridge-failed-handshake"));
    const firstHello = yield* Deferred.make<ServerResponse>();
    let hellos = 0;
    const server = createHttpServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const message = parseJson(Buffer.concat(chunks).toString("utf8")) as { method: string };
        if (message.method === "initialize") {
          hellos += 1;
          if (hellos === 1) {
            Deferred.doneUnsafe(firstHello, Exit.succeed(response));
            return;
          }
          response.statusCode = 503;
          response.end("starting");
          return;
        }
        response.statusCode = 401;
        response.end("not ready");
      });
    });
    yield* listening(server);
    const input = new PassThrough();
    const output = new PassThrough();
    const answers = yield* Queue.make<unknown>({ capacity: 2 });
    const lines = createInterface({ input: output });
    yield* Effect.addFinalizer(() => Effect.sync(() => lines.close()));
    lines.on("line", (line) => {
      Queue.offerUnsafe(answers, parseJson(line));
    });
    const relayed = yield* Effect.forkScoped(
      relay(home, input, output, new PassThrough(), undefined, endpointOf(server)),
    );
    for (const id of [1, 2])
      input.write(`${jsonText({ jsonrpc: "2.0", id, method: "tools/list" })}\n`);
    const hello = yield* Deferred.await(firstHello);
    hello.statusCode = 503;
    hello.end("starting");
    const replies = [yield* Queue.take(answers), yield* Queue.take(answers)];
    expect(replies).toEqual(
      expect.arrayContaining(
        [1, 2].map((id) => ({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: "Matter answered 401: not ready" },
        })),
      ),
    );
    expect(hellos).toBe(1);
    input.end();
    yield* Fiber.join(relayed);
  }),
);
