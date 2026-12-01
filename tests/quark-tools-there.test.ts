// The quark tools with `on`: asked of another computer this one added,
// through main's ask of its door (`MainRequests.computerTool`), played here
// by the test; and a call there that goes on as that computer's task, which
// is a task of this computer's that names it.
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import type { ComputerToolCall } from "../src/agent/protocol.ts";
import type { ComputerToolAnswer } from "../src/contract/computer-agents.ts";
import { type Caller, MATTER_AGENT } from "../src/quark-host/callers.ts";
import type { PortFailure } from "../src/quark-host/ports.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { tempFolder } from "./temp-folder.ts";

const MAC = {
  id: "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f",
  name: "Mac",
  device: "7c1f2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b",
};
const THERE = "t-0a0b0c0d";
const said = (text: string): ComputerToolAnswer => ({ content: [{ type: "text", text }] });
const text = (result: CallToolResult) =>
  result.content.map((part) => (part.type === "text" ? part.text : "")).join("");

/** Matter's tools with the Mac added, whose door answers as `answer` does;
 * each call asked there, in order. */
async function withMac(
  answer: (
    call: ComputerToolCall,
  ) => ComputerToolAnswer | Effect.Effect<ComputerToolAnswer, PortFailure>,
) {
  const asked: { computer: string; call: ComputerToolCall; at: number }[] = [];
  const tools = testTools(await tempFolder("quark-tools-there"), {
    state: { hostStatus: "ready", quarks: [] } as never,
    main: {
      elsewhere: {
        on: (on) => Effect.succeed(on === "Mac" ? MAC : undefined),
        tool: (computer, call) => {
          asked.push({ computer, call, at: Date.now() });
          return answer(call);
        },
      },
    },
  });
  onTestFinished(() => tools.dispose());
  const request = agentRequest(MATTER_AGENT);
  return {
    asked,
    tasks: tools.tasks,
    call: (name: string, input: unknown) => tools.call(name, input, request),
    callAs: (name: string, input: unknown, caller: Caller) =>
      tools.call(name, input, agentRequest(caller)),
  };
}

test("the quark tools with on are asked of that computer with their own input, and answer what it answers", async () => {
  const mac = await withMac((call) => said(`Mac ran ${call.tool}`));
  expect(text(await mac.call(MATTER_TOOLS.quarks, { on: "Mac" }))).toBe("Mac ran matter_quarks");
  expect(text(await mac.call(MATTER_TOOLS.quarks, { on: "Mac", quark: "code" }))).toBe(
    "Mac ran matter_quarks",
  );
  expect(text(await mac.call(MATTER_TOOLS.quarkOperations, { on: "Mac", quark: "code" }))).toBe(
    "Mac ran matter_quark_operations",
  );
  const called = await mac.call(MATTER_TOOLS.quarkCall, {
    on: "Mac",
    quark: "code",
    operation: "status",
    input: { verbose: true },
  });
  expect(text(called)).toBe("Mac ran matter_quark_call");
  expect(mac.asked.map(({ computer, call }) => [computer, call])).toEqual([
    [MAC.id, { tool: MATTER_TOOLS.quarks, input: {} }],
    [MAC.id, { tool: MATTER_TOOLS.quarks, input: { quark: "code" } }],
    [MAC.id, { tool: MATTER_TOOLS.quarkOperations, input: { quark: "code" } }],
    [
      MAC.id,
      {
        tool: MATTER_TOOLS.quarkCall,
        input: { quark: "code", operation: "status", input: { verbose: true } },
      },
    ],
  ]);
});

test("a quark call that goes on there as a task is a task here, waiting while it waits there; its end there is its end here", async () => {
  const end = Effect.runSync(Deferred.make<ComputerToolAnswer>());
  const mac = await withMac((call) =>
    call.tool === MATTER_TOOLS.quarkCall
      ? { ...said("waiting there"), task: { id: THERE, status: "waiting" } }
      : Deferred.await(end),
  );
  const answered = JSON.parse(
    text(await mac.call(MATTER_TOOLS.quarkCall, { on: "Mac", quark: "asks", operation: "get" })),
  );
  expect(answered).toMatchObject({ ok: true, status: "waiting" });
  expect(answered.task).not.toBe(THERE);
  // Read here as any task of this agent's.
  expect(JSON.parse(text(mac.tasks.status(answered.task, MATTER_AGENT)))).toMatchObject({
    status: "waiting",
  });
  // Its task there is read held, as the door bounds it.
  await Effect.runPromise(Effect.yieldNow);
  expect(mac.asked.at(-1)?.call).toEqual({
    tool: MATTER_TOOLS.task,
    input: { task: THERE },
    waitMs: 50_000,
  });
  Effect.runSync(Deferred.succeed(end, said('{"shipped":true}')));
  await mac.tasks.ended(answered.task);
  expect(text(mac.tasks.status(answered.task, MATTER_AGENT))).toBe('{"shipped":true}');
});

test("a task here cancelled cancels its task there", async () => {
  const cancelled = Effect.runSync(Deferred.make<ComputerToolCall>());
  const mac = await withMac((call) => {
    if (call.tool === MATTER_TOOLS.quarkCall)
      return { ...said("waiting there"), task: { id: THERE, status: "waiting" } };
    if (call.tool === MATTER_TOOLS.taskCancel) {
      Effect.runSync(Deferred.succeed(cancelled, call));
      return said('{"ok":true,"status":"cancelled"}');
    }
    return Effect.never;
  });
  const { task } = JSON.parse(
    text(await mac.call(MATTER_TOOLS.quarkCall, { on: "Mac", quark: "asks", operation: "get" })),
  );
  mac.tasks.cancel(task, MATTER_AGENT);
  expect(await Effect.runPromise(Deferred.await(cancelled))).toEqual({
    tool: MATTER_TOOLS.taskCancel,
    input: { task: THERE },
  });
});

test("a cancel here that Mac can't be told of says it stopped following here and to check the call on Mac, and its read says the same; one Mac confirms says cancelled", async () => {
  let away = true;
  const mac = await withMac((call) => {
    if (call.tool === MATTER_TOOLS.quarkCall)
      return { ...said("waiting there"), task: { id: THERE, status: "waiting" } };
    if (call.tool === MATTER_TOOLS.taskCancel)
      return away
        ? Effect.fail(
            matterFailureOf({
              code: "COMPUTER_UNREACHABLE",
              message: "Matter couldn't reach Mac.",
            }),
          )
        : said('{"ok":true,"task":"t-0a0b0c0d","status":"cancelled"}');
    return Effect.never;
  });
  const started = async () =>
    JSON.parse(
      text(await mac.call(MATTER_TOOLS.quarkCall, { on: "Mac", quark: "asks", operation: "get" })),
    ).task as string;
  const lost = await started();
  const cancel = JSON.parse(text(await mac.call(MATTER_TOOLS.taskCancel, { task: lost })));
  expect(cancel).toMatchObject({ ok: true, task: lost, status: "cancelled" });
  expect(JSON.stringify(cancel)).toContain("Stopped following here. Check the call on Mac.");
  const read = text(await mac.call(MATTER_TOOLS.task, { task: lost }));
  expect(JSON.parse(read)).toMatchObject({ ok: false, code: "TASK_CANCELLED" });
  expect(read).toContain("Stopped following here. Check the call on Mac.");
  away = false;
  const told = await started();
  expect(JSON.parse(text(await mac.call(MATTER_TOOLS.taskCancel, { task: told })))).toEqual({
    ok: true,
    task: told,
    status: "cancelled",
  });
  expect(text(await mac.call(MATTER_TOOLS.task, { task: told }))).not.toContain("Check the call");
});

test("a read there that nothing answered is asked again after a pause; one that says it is unpaired there ends the task here with that", async () => {
  let reads = 0;
  const mac = await withMac((call) => {
    if (call.tool === MATTER_TOOLS.quarkCall)
      return { ...said("waiting there"), task: { id: THERE, status: "waiting" } };
    reads += 1;
    return Effect.fail(
      matterFailureOf(
        reads === 1
          ? { code: "COMPUTER_UNREACHABLE", message: "Matter couldn't reach Mac." }
          : { code: "COMPUTER_UNPAIRED", message: "Mac no longer lets this computer in." },
      ),
    );
  });
  const { task } = JSON.parse(
    text(await mac.call(MATTER_TOOLS.quarkCall, { on: "Mac", quark: "asks", operation: "get" })),
  );
  await mac.tasks.ended(task);
  expect(JSON.parse(text(mac.tasks.status(task, MATTER_AGENT)))).toMatchObject({
    ok: false,
    code: "COMPUTER_UNPAIRED",
  });
  const [first, second] = mac.asked.filter(({ call }) => call.tool === MATTER_TOOLS.task);
  expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(900);
}, 15_000);

test("a call from another computer, through its door or from a tree it started here, can't name a computer on the quark tools, and nothing is asked there", async () => {
  const mac = await withMac((call) => said(`Mac ran ${call.tool}`));
  const device = "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60";
  const tree = "a".repeat(32);
  const callers: Caller[] = [
    { kind: "computer", device, name: "Matter on studio" },
    {
      kind: "agent",
      conversation: { kind: "helper", parent: { kind: "computer", device, tree }, helper: tree },
      from: "Matter on studio",
    },
  ];
  for (const caller of callers)
    for (const [name, input] of [
      [MATTER_TOOLS.quarks, { on: "Mac" }],
      [MATTER_TOOLS.quarkOperations, { on: "Mac", quark: "code" }],
      [MATTER_TOOLS.quarkCall, { on: "Mac", quark: "code", operation: "status" }],
      [MATTER_TOOLS.quarkInstall, { on: "Mac", url: "https://example.com/q.git" }],
      [MATTER_TOOLS.quarkInstallFolder, { on: "Mac", folder: "/tmp/q" }],
      [MATTER_TOOLS.screenshot, { on: "Mac" }],
    ] as const)
      expect(JSON.parse(text(await mac.callAs(name, input, caller))), name).toMatchObject({
        ok: false,
        code: "COMPUTER_ONE_HOP",
      });
  expect(mac.asked).toEqual([]);
});

test("matter_quark_install, matter_quark_install_folder and matter_screenshot with on reach that computer, follow install tasks, and name the computer when seeing windows is off there", async () => {
  const end = Effect.runSync(Deferred.make<ComputerToolAnswer>());
  const png = Buffer.from("png-bytes").toString("base64");
  let screenshotOff = false;
  const mac = await withMac((call) => {
    if (call.tool === MATTER_TOOLS.quarkInstall || call.tool === MATTER_TOOLS.quarkInstallFolder)
      return { ...said("waiting on card"), task: { id: THERE, status: "waiting" } };
    if (call.tool === MATTER_TOOLS.task) return Deferred.await(end);
    if (call.tool === MATTER_TOOLS.screenshot)
      return screenshotOff
        ? {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  ok: false,
                  code: "SCREENSHOT_DISABLED",
                  message: "The person turned off seeing Matter's windows.",
                  guidance: "Ask them to turn it back on.",
                }),
              },
            ],
          }
        : { content: [{ type: "image", mimeType: "image/png", data: png }] };
    return said("ok");
  });
  // Screenshot on Mac returns the PNG image content.
  const shot = await mac.call(MATTER_TOOLS.screenshot, { on: "Mac", id: "win-1" });
  expect(shot.content).toEqual([{ type: "image", mimeType: "image/png", data: png }]);
  expect(mac.asked.at(-1)?.call).toEqual({
    tool: MATTER_TOOLS.screenshot,
    input: { id: "win-1" },
  });
  // Seeing windows off on Mac returns SCREENSHOT_DISABLED naming Mac.
  screenshotOff = true;
  const refused = JSON.parse(text(await mac.call(MATTER_TOOLS.screenshot, { on: "Mac" })));
  expect(refused).toMatchObject({
    ok: false,
    code: "SCREENSHOT_DISABLED",
    message: expect.stringContaining("Mac"),
    guidance: expect.stringContaining("Mac"),
  });
  // Folder install with on forwards only its remote path (nothing copied) and becomes a task here.
  const folder = JSON.parse(
    text(await mac.call(MATTER_TOOLS.quarkInstallFolder, { on: "Mac", folder: "/src/q" })),
  );
  expect(folder).toMatchObject({ ok: true, status: "waiting" });
  expect(mac.asked.find(({ call }) => call.tool === MATTER_TOOLS.quarkInstallFolder)?.call).toEqual(
    { tool: MATTER_TOOLS.quarkInstallFolder, input: { folder: "/src/q" } },
  );
  Effect.runSync(Deferred.succeed(end, said('{"id":"q","running":true}')));
  await mac.tasks.ended(folder.task);
  expect(JSON.parse(text(mac.tasks.status(folder.task, MATTER_AGENT)))).toEqual({
    id: "q",
    running: true,
  });
});

test("a window opened with on asks this page to open that computer's quark, never that computer's screen, checked first as a local open is, against that computer's quark as this page holds it", async () => {
  const asked: unknown[] = [];
  const thread = {
    title: "Thread",
    params: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  };
  const tools = testTools(await tempFolder("window-open-there"), {
    state: { hostStatus: "ready", quarks: [] } as never,
    main: {
      elsewhere: {
        on: (on) => Effect.succeed(on === "Mac" ? MAC : undefined),
        tool: () => {
          throw new Error("Nothing is asked of the Mac");
        },
      },
      windows: async (request) => {
        asked.push(request);
        if (request.action === "views")
          return request.quark === "code"
            ? {
                ok: true,
                title: "Code",
                views: { thread, settings: { title: "Settings", params: {} } },
              }
            : {
                ok: false,
                code: "UNKNOWN_QUARK",
                message: "That quark isn't installed.",
                guidance: "matter_windows lists the quarks with a window.",
              };
        return {
          ok: true,
          window: {
            id: "quark:code:2",
            quark: "code",
            title: "Code · Mac",
            view: "thread",
            params: { id: "t1" },
            placement: "right",
            focused: false,
            minimized: false,
            onScreen: true,
            computer: "Mac",
          },
        };
      },
    },
  });
  onTestFinished(() => tools.dispose());
  const request = agentRequest(MATTER_AGENT);
  const open = async (input: Record<string, unknown>) =>
    JSON.parse(
      text(await tools.call(MATTER_TOOLS.open, { on: "Mac", quark: "code", ...input }, request)),
    );
  const views = { action: "views", quark: "code", computer: MAC.id };
  expect(await open({ view: "thread", params: { id: "t1" }, placement: "right" })).toMatchObject({
    id: "quark:code:2",
    computer: "Mac",
  });
  expect(asked).toEqual([
    views,
    {
      action: "open",
      quark: "code",
      view: "thread",
      params: { id: "t1" },
      placement: "right",
      computer: MAC.id,
    },
  ]);
  asked.length = 0;
  // Refused as a local open is, before anything opens: the refusal names
  // that computer's views, and what the view takes, which is how an agent
  // learns them.
  expect(await open({ view: "thread", params: { id: 7 } })).toMatchObject({
    ok: false,
    code: "INVALID_PARAMS",
    params: thread.params,
  });
  expect(await open({ view: "chart" })).toMatchObject({
    ok: false,
    code: "UNKNOWN_VIEW",
    views: ["thread", "settings"],
  });
  expect(await open({ params: { id: "t1" } })).toMatchObject({
    ok: false,
    code: "UNKNOWN_VIEW",
    views: ["thread", "settings"],
  });
  expect(await open({ quark: "notes" })).toMatchObject({ ok: false, code: "UNKNOWN_QUARK" });
  expect(asked).toEqual([views, views, views, { ...views, quark: "notes" }]);
});

test("a failure answered there says which computer, keeps its code, and its next step keeps on", async () => {
  const refused = (code: string, message: string, guidance?: string): ComputerToolAnswer => ({
    content: [
      {
        type: "text",
        text: JSON.stringify({ ok: false, code, message, ...(guidance ? { guidance } : {}) }),
      },
    ],
    isError: true,
  });
  const mac = await withMac((call) =>
    call.tool === MATTER_TOOLS.quarkOperations
      ? refused(
          "UNKNOWN_QUARK",
          "That quark isn't installed.",
          "Use one of the running quarks with operations: code.",
        )
      : call.tool === MATTER_TOOLS.quarkCall
        ? refused("UNKNOWN_OPERATION", "Asks doesn't offer that action.")
        : said("[]"),
  );
  const listed = await mac.call(MATTER_TOOLS.quarkOperations, { on: "Mac", quark: "asks" });
  expect(listed.isError).toBe(true);
  expect(JSON.parse(text(listed))).toEqual({
    ok: false,
    code: "UNKNOWN_QUARK",
    message: "On Mac: That quark isn't installed.",
    guidance: `Use one of the running quarks with operations: code.\nThis is Mac's answer: keep on "Mac" in your next call.`,
  });
  const called = await mac.call(MATTER_TOOLS.quarkCall, {
    on: "Mac",
    quark: "asks",
    operation: "retired",
  });
  expect(JSON.parse(text(called))).toMatchObject({
    code: "UNKNOWN_OPERATION",
    message: "On Mac: Asks doesn't offer that action.",
    guidance: `This is Mac's answer: keep on "Mac" in your next call.`,
  });
  // What isn't a failure comes as it came.
  expect(text(await mac.call(MATTER_TOOLS.quarks, { on: "Mac" }))).toBe("[]");
});
