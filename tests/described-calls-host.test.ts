import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import { afterAll, beforeAll, expect, test } from "vitest";
import { makeCallDescriptions } from "../src/agent/described-calls.ts";
import type { FromAgent } from "../src/agent/protocol.ts";
import { Home } from "../src/home/home.ts";
import { startHome } from "../src/home/home-format.ts";
import { listeners } from "../src/listeners.ts";
import { describeFromSession } from "../src/quark-host/described-calls.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { OwnAgents } from "../src/quark-host/ports.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { MATTER_SERVER } from "../src/sdk/matter-names.ts";
import { type DescribeAsked, type HeardPort, makeHeard } from "../src/server/agent/heard.ts";
import type { AgentProcess } from "../src/server/agent/process.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { KIT_COMMAND, testHost } from "./host-fixture.ts";
import { sessionHarness } from "./session-harness.ts";

const run = promisify(execFile);
let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "matter-call-lines-"));
  await run(process.execPath, [
    KIT_COMMAND,
    "build",
    "tests/fixtures/call-lines",
    "--out",
    join(root, "package"),
  ]);
});

test.each([
  { who: "own", title: "an own agent's approval carries its key to the describer" },
  { who: "matter", title: "Matter's agent gives the describer ownAgent undefined" },
  { who: "outside", title: "an outside agent gives the describer ownAgent undefined" },
  { who: "other", title: "another installation's agent gives the describer ownAgent undefined" },
  { who: "forged", title: "an input's claimed ownAgent cannot replace the session's key" },
  { who: "forged-outside", title: "an outside agent's input cannot claim an own-agent key" },
  { who: "helper", title: "a helper's approval carries the same own-agent key as its calls" },
])("$title", async ({ who }) => {
  const home = join(root, who);
  await startHome(home);
  await installQuark(home, join(root, "package"), {
    source: { kind: "folder", path: "tests/fixtures/call-lines" },
  });
  const installed = await loadInstalledQuarks(home);
  const installation = installed[0]?.installation ?? "";
  const host = testHost(installed, home, {
    agentAccess: async () => "asks",
    describeAgent: async ({ installation, key }) => ({
      record: `${installation}/${key}/life`,
      quark: { id: "call-lines", title: "Board" },
      name: "Builder",
    }),
  });
  try {
    await host.start();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            EndpointAccess.layer.pipe(Layer.provide(Layer.succeed(Home, { path: home }))),
          );
          const access = Context.get(context, EndpointAccess);
          const address = yield* access.address;
          const token =
            who === "matter"
              ? address.agentToken
              : who === "outside" || who === "forged-outside"
                ? address.token
                : who === "helper"
                  ? // A helper of the own agent calls with a token of its own.
                    yield* access.issueHelper({
                      kind: "helper",
                      parent: {
                        kind: "quark",
                        installation,
                        key: "c2",
                        // The life it was started in, as its parent's address names it.
                        record: (yield* Context.get(host.ports, OwnAgents).describe({
                          installation,
                          key: "c2",
                        })).record,
                      },
                      helper: "b".repeat(32),
                    })
                  : yield* access.issue({
                      installation: who === "other" ? "another-installation" : installation,
                      key: "c2",
                    });
          const describe = describeFromSession(
            (tool, input, caller) => Effect.promise(() => host.describeCall(tool, input, caller)),
            access,
            Context.get(host.ports, OwnAgents),
          );
          const descriptions = yield* makeCallDescriptions;
          const sent = yield* Effect.acquireRelease(Queue.unbounded<FromAgent>(), Queue.shutdown);
          const asked = yield* Effect.acquireRelease(
            Queue.unbounded<DescribeAsked>(),
            Queue.shutdown,
          );
          const describes = listeners<DescribeAsked>();
          yield* describes.heard((request) => {
            Queue.offerUnsafe(asked, request);
          });
          // Only describe-call is delivered: these are the real message producer,
          // main's receiver and reply, with the ordered IPC channel in memory.
          const heard = makeHeard({ describes } as HeardPort);
          const from = {
            send: (message) =>
              message.type === "describe-call"
                ? descriptions.answered(message)
                : Effect.die("Unexpected reply"),
          } as AgentProcess;
          const h = yield* sessionHarness(
            {},
            {
              access: "asks",
              deps: {
                endpoint: { url: address.url, token },
                describe: descriptions.forSession(token, (message) => {
                  Queue.offerUnsafe(sent, message);
                }),
              },
            },
          );
          yield* h.session.send({ text: "Rename the card" });
          const parent = yield* h.opened;
          const prompt = yield* Queue.take(parent.prompts);
          const input = JSON.stringify({
            title: "Ship it",
            ...(who === "forged" || who === "forged-outside" ? { ownAgent: "c1" } : {}),
          });
          const approving = yield* Effect.forkScoped(
            parent.host.approve({
              id: "approval",
              call: "rename",
              title: "Rename a card",
              server: MATTER_SERVER,
              mcp: { server: MATTER_SERVER, tool: "matter_call-lines_rename" },
              input,
              options: [{ id: "yes", name: "Allow", kind: "allow_once" }],
            }),
          );
          yield* heard(yield* Queue.take(sent), from);
          const request = yield* Queue.take(asked);
          const line = yield* describe(request.token, request.tool, request.input);
          expect(line).toBe(
            who === "own" || who === "forged" || who === "helper"
              ? "Rename Matter test to “Ship it”"
              : "Rename a card to “Ship it”",
          );
          yield* request.answer(line);
          const view = yield* h.whenView((v) => v.approvals[0]?.described === line);
          yield* h.session.answer(view.approvals[0]?.id ?? "", "yes");
          yield* Fiber.join(approving);
          yield* h.finish(parent, prompt.turn);
        }),
      ),
    );
    // Describing it has not renamed anything.
    expect(await host.call("call-lines", { service: "call-lines.board", member: "read" })).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "c2", title: "Matter test" })]),
    );
  } finally {
    await host.dispose();
  }
});

afterAll(async () => {
  if (root)
    await Effect.runPromise(
      removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
});
