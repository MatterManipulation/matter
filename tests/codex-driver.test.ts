import { tmpdir } from "node:os";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import { expect } from "vitest";
import { MATTER_TOOL_TIMEOUT_S } from "../src/agent/drivers/codex-config.ts";
import { TOOLS_FOLLOW_HEADER } from "../src/sdk/tool-names.ts";
import { server } from "./codex-test-server.ts";
import { opened, START } from "./codex-test-session.ts";
import { accessAsOption, setEveryChoice } from "./every-choice.ts";
import { fakeHost } from "./fake-engine.ts";
import asyncItems from "./fixtures/codex-driver/async-question-items.json" with { type: "json" };
import syncQuestion from "./fixtures/codex-driver/sync-question.json" with { type: "json" };

function available<A>(value: A | undefined): A {
  if (value === undefined) throw new Error("Codex must offer this member");
  return value;
}
it.effect(
  "starts the installed binary in the selected folder with Matter's endpoint and mode",
  () =>
    Effect.gen(function* () {
      const side = yield* opened();
      expect(yield* Queue.take(side.launches)).toEqual({
        command: "/codex",
        args: ["app-server"],
        cwd: "/work",
        env: { PATH: "/bin" },
      });
      expect((yield* side.request("initialize")).params.capabilities).toMatchObject({
        experimentalApi: true,
      });
      expect((yield* side.request("thread/start")).params).toEqual({
        cwd: "/work",
        // Nothing of the person's Codex setup is overridden: its question
        // tools are theirs, as are its developer instructions.
        config: {
          mcp_servers: {
            matter: {
              url: START.endpoint?.url,
              http_headers: {
                Authorization: "Bearer endpoint-token",
                [TOOLS_FOLLOW_HEADER.name]: TOOLS_FOLLOW_HEADER.value,
              },
              // Codex asks before each of Matter's tools not marked read-only,
              // and the mode's approval policy says who answers.
              default_tools_approval_mode: "writes",
              tool_timeout_sec: MATTER_TOOL_TIMEOUT_S,
            },
          },
          thread_unload_delay_secs: 0,
        },
        approvalPolicy: "on-request",
        approvalsReviewer: "auto_review",
        sandbox: "workspace-write",
      });
      expect(side.session.id).toBe("thread");
      expect(side.session.fresh).toBe(true);
      expect(side.session.implement).toBeUndefined();
    }),
);
it.effect.each([
  {
    mode: "agent-full-access",
    approvalPolicy: "never",
    approvalsReviewer: "user",
    sandbox: "danger-full-access",
    resume: false,
  },
  {
    mode: "agent",
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
    sandbox: "workspace-write",
    resume: true,
  },
  {
    mode: "read-only",
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: "read-only",
    resume: false,
  },
  {
    mode: "plan",
    approvalPolicy: {
      granular: {
        sandbox_approval: false,
        rules: false,
        skill_approval: false,
        request_permissions: false,
        mcp_elicitations: true,
      },
    },
    approvalsReviewer: "user",
    sandbox: "read-only",
    resume: false,
  },
])(
  "a $mode start keeps its grants and the person's question tools and instructions (resume: $resume)",
  ({ mode, approvalPolicy, approvalsReviewer, sandbox, resume }) =>
    Effect.gen(function* () {
      const side = yield* opened(
        { mode, ...(resume ? { resume: "saved" } : {}) },
        {
          "config/read": () => ({
            config: {
              model: "gpt-6-luna",
              developer_instructions: "Keep the person's instructions.",
              tools: { experimental_request_user_input: { enabled: true } },
              features: { default_mode_request_user_input: true },
            },
          }),
          "thread/resume": () => ({
            thread: { id: "saved" },
            model: "gpt-6-luna",
            reasoningEffort: "low",
            serviceTier: null,
          }),
        },
      );
      if (resume) {
        expect(side.session.id).toBe("saved");
        expect(side.session.fresh).toBe(false);
      }
      const start = yield* side.request(resume ? "thread/resume" : "thread/start");
      expect(start.params.developerInstructions).toBeUndefined();
      expect(JSON.stringify(start.params.config)).not.toContain("request_user_input");
      expect(start.params).toMatchObject({
        approvalPolicy,
        approvalsReviewer,
        sandbox,
      });
      const turn = yield* side.prompt();
      expect(turn.params).toMatchObject({ approvalPolicy, approvalsReviewer });
      expect(turn.params.sandboxPolicy).toMatchObject({
        type:
          sandbox === "danger-full-access"
            ? "dangerFullAccess"
            : sandbox === "workspace-write"
              ? "workspaceWrite"
              : "readOnly",
      });
      yield* side.completed();
    }),
);

// Recorded from the pinned Codex in Plan on gpt-6-luna (`fixtures/codex-driver`).
it.effect("Codex's question that waits is a card whose answer goes back as Codex's", () =>
  Effect.gen(function* () {
    const questions = yield* Queue.unbounded<unknown>();
    const side = yield* opened(
      {},
      {},
      fakeHost({
        ask: (question) =>
          Queue.offer(questions, question).pipe(
            Effect.as({
              action: "accept" as const,
              content: { q0: "Blue (Recommended)" },
            }),
          ),
      }),
    );
    yield* side.prompt();
    yield* side.say({ id: "sync-question", ...syncQuestion.request });
    expect(yield* Queue.take(side.replies)).toMatchObject({
      id: "sync-question",
      result: syncQuestion.answer,
    });
    expect(yield* Queue.take(questions)).toMatchObject({
      kind: "agent",
      fields: [
        {
          key: "q0",
          title: "Button colour",
          description: "Which colour should the button use?",
          kind: "choice",
          own: true,
        },
      ],
    });
    yield* side.completed();
  }),
);
// Recorded from the pinned Codex in Default on gpt-6-luna: `item/started` and
// `item/completed` of the question, then an empty final message.
it.effect("Codex's question asked without waiting is one card, and its words aren't a reply", () =>
  Effect.gen(function* () {
    const asked = yield* Queue.unbounded<unknown>();
    const side = yield* opened(
      {},
      {},
      fakeHost({ askAsync: (question) => Queue.offer(asked, question).pipe(Effect.asVoid) }),
    );
    yield* side.prompt();
    for (const line of asyncItems) yield* side.say(line);
    yield* side.completed();
    expect(yield* saidUntilEnd(side)).toBe("");
    expect(yield* Queue.clear(asked)).toEqual([
      {
        kind: "agent",
        id: "call_1798ae1293114c79933319a2b5937302",
        fields: [
          {
            key: "q0",
            title: "Button colour",
            required: true,
            kind: "choice",
            options: [
              { value: "Blue", title: "Blue" },
              { value: "Green", title: "Green" },
            ],
            own: true,
          },
        ],
      },
    ]);
  }),
);
// As the ninth look met it on gpt-6-luna: the question's item, then a final
// message streaming the question again; another turn's final message says
// more than the question, and all of it shows.
it.effect.each([
  { says: "the question again", deltas: ["Button ", "colour"], shown: "" },
  {
    says: "more than the question",
    deltas: ["Button ", "colour: I'll wait."],
    shown: "Button colour: I'll wait.",
  },
])("a message after the question saying $says shows only what it adds", ({ deltas, shown }) =>
  Effect.gen(function* () {
    const side = yield* opened({}, {}, fakeHost({ askAsync: () => Effect.void }));
    yield* side.prompt();
    const [question, done] = asyncItems;
    yield* side.say(question);
    yield* side.say(done);
    const item = (method: string, text: string) => ({
      method,
      params: {
        threadId: "thread",
        turnId: "native-turn",
        item: { type: "agentMessage", id: "final", text, phase: "final_answer" },
      },
    });
    yield* side.say(item("item/started", ""));
    for (const delta of deltas)
      yield* side.say({
        method: "item/agentMessage/delta",
        params: { threadId: "thread", turnId: "native-turn", itemId: "final", delta },
      });
    yield* side.say(item("item/completed", deltas.join("")));
    yield* side.completed();
    expect(yield* saidUntilEnd(side)).toBe(shown);
  }),
);
/** What the agent said in its turn, until the turn's end. */
const saidUntilEnd = Effect.fn(function* (side: Effect.Success<ReturnType<typeof opened>>) {
  const said: string[] = [];
  for (;;) {
    const next = yield* Queue.take(side.events);
    if (next.kind === "text") said.push(next.delta);
    if (next.kind === "turn-ended") {
      expect(next.end).toMatchObject({ outcome: "completed" });
      return said.join("");
    }
  }
});
it.effect("a prompt completes when its turn starts and its events end with the checkpoint", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    const request = yield* side.prompt();
    expect(request.params).toMatchObject({
      clientUserMessageId: "turn-1",
      model: "gpt-6-luna",
      effort: "low",
      input: [{ type: "text", text: "Hi", text_elements: [] }],
    });
    expect(yield* side.event("turn-started")).toEqual({ kind: "turn-started", turn: "turn-1" });
    yield* side.completed();
    expect(yield* side.event("turn-ended")).toMatchObject({
      turn: "turn-1",
      end: { outcome: "completed", checkpoint: "native-turn" },
    });
  }),
);
it.effect(
  "steering names the active Codex turn and preserves joined, refused and unknown outcomes",
  () =>
    Effect.gen(function* () {
      const side = yield* opened();
      yield* side.prompt();
      for (const [reply, expected] of [
        [{ result: { turnId: "native-turn" } }, "joined"],
        [{ error: { code: 1, message: "Already ended" } }, "not-taken"],
        [{ result: {} }, "unknown"],
      ] as const) {
        const steer = yield* available(side.session.steer)({
          input: [],
          message: "steer-1",
          speaker: "person",
        }).pipe(Effect.forkScoped);
        const request = yield* side.request("turn/steer");
        expect(request.params).toMatchObject({
          expectedTurnId: "native-turn",
          clientUserMessageId: "steer-1",
        });
        yield* side.say({ id: request.id, ...reply });
        expect(yield* Fiber.join(steer)).toEqual({ kind: expected });
      }
    }),
);
it.effect("Stop before the native turn is known interrupts it once it starts", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    const prompt = yield* side.session
      .prompt({ input: [], turn: "turn-1", speaker: "person" })
      .pipe(Effect.forkScoped);
    const request = yield* side.request("turn/start");
    yield* side.session.interrupt;
    yield* side.answer(request.id, { turn: { id: "native-turn" } });
    yield* Fiber.join(prompt);
    expect((yield* side.request("turn/interrupt")).params).toEqual({
      threadId: "thread",
      turnId: "native-turn",
    });
  }),
);
it.effect(
  "unexpected engine exit fails its active turn before failing the stream and releases the process",
  () =>
    Effect.gen(function* () {
      const side = yield* opened();
      yield* side.prompt();
      yield* side.event("turn-started");
      yield* side.exit("it was ended by SIGSEGV");
      expect(yield* side.event("turn-ended")).toMatchObject({
        turn: "turn-1",
        end: { outcome: "failed" },
      });
      expect(yield* Queue.take(side.events).pipe(Effect.flip)).toMatchObject({
        _tag: "ENGINE_ENDED",
        detail: { report: "it was ended by SIGSEGV" },
      });
      yield* Deferred.await(side.released);
    }),
);
it.effect(
  "unreadable resumed threads fail without replacing the chosen thread and release their process",
  () =>
    Effect.gen(function* () {
      const side = yield* server({ "thread/resume": () => ({ wrong: true }) });
      expect(
        yield* side.driver.open({ ...START, resume: "saved" }, fakeHost()).pipe(Effect.flip),
      ).toMatchObject({ _tag: "ENGINE_UNREADABLE" });
      yield* Deferred.await(side.released);
      expect(side.written.some((line) => line.method === "thread/start")).toBe(false);
    }),
);
it.effect("a refused resume is session gone and ends the acquired process", () =>
  Effect.gen(function* () {
    const side = yield* server({
      "thread/resume": () => {
        throw new Error("No thread");
      },
    });
    expect(
      yield* side.driver.open({ ...START, resume: "saved" }, fakeHost()).pipe(Effect.flip),
    ).toMatchObject({ _tag: "ENGINE_SESSION_GONE" });
    yield* Deferred.await(side.released);
  }),
);
it.effect(
  "a saved thread forks at the exact turn in the requested folder and can be ephemeral",
  () =>
    Effect.gen(function* () {
      const side = yield* server({
        "thread/fork": () => ({
          thread: { id: "forked" },
          model: "gpt-6-luna",
          reasoningEffort: "low",
          serviceTier: null,
        }),
      });
      const session = yield* available(side.driver.fork)(
        {
          ...START,
          folder: "/other",
          from: { session: "saved", at: "checkpoint", folder: "/original" },
          ephemeral: true,
        },
        fakeHost(),
      );
      expect((yield* side.request("thread/fork")).params).toMatchObject({
        cwd: "/other",
        threadId: "saved",
        lastTurnId: "checkpoint",
        ephemeral: true,
        excludeTurns: true,
      });
      expect(session.id).toBe("forked");
      expect(session.fresh).toBe(false);
    }),
);
it.effect("a signed out account fails visibly and releases the process", () =>
  Effect.gen(function* () {
    const side = yield* server({
      "account/read": () => ({ account: null, requiresOpenaiAuth: true }),
    });
    expect(yield* side.driver.open(START, fakeHost()).pipe(Effect.flip)).toMatchObject({
      _tag: "ENGINE_SIGNED_OUT",
    });
    yield* Deferred.await(side.released);
  }),
);
it.effect(
  "installed connectors load without the directory and only their own IDs get details",
  () =>
    Effect.gen(function* () {
      const icon = "https://chatgpt.com/images/ecosystem/apps/files/icon.png";
      const side = yield* server({
        "app/installed": () => ({
          apps: [
            { id: "files", enabled: true, callable: true, runtimeName: "files" },
            { id: "private", enabled: true, callable: false, runtimeName: "My notes" },
          ],
        }),
        "app/read": () => ({
          apps: [
            {
              id: "files",
              name: "Team files",
              description: "Find files.",
              iconUrl: icon,
              pluginDisplayNames: ["Drive"],
            },
            { id: "extra", name: "Not installed", iconUrl: "file:///private" },
          ],
        }),
      });
      const result = yield* Effect.scoped(available(side.driver.integrations)(tmpdir()));
      yield* Deferred.await(side.released);
      expect(result.items).toEqual([
        {
          id: "files",
          name: "Team files",
          description: "Find files.",
          state: "ready",
          switchable: true,
          icon,
          plugins: ["Drive"],
        },
        { id: "private", name: "My notes", state: "enabled", switchable: true },
      ]);
      expect(side.written.find((line) => line.method === "app/read")?.params).toEqual({
        appIds: ["files", "private"],
        includeTools: false,
      });
      expect(side.written.some((line) => line.method === "app/list")).toBe(false);
    }),
);
it.effect("a failed artwork lookup keeps the installed connectors usable", () =>
  Effect.gen(function* () {
    const side = yield* server({
      "app/installed": () => ({
        apps: [{ id: "files", enabled: true, callable: true, runtimeName: "Work files" }],
      }),
      "app/read": () => {
        throw new Error("unavailable");
      },
    });
    const result = yield* Effect.scoped(available(side.driver.integrations)(tmpdir()));
    expect(result.items).toEqual([
      { id: "files", name: "Work files", state: "ready", switchable: true },
    ]);
  }),
);

it.effect(
  "only callable connectors are ready, and the directory's setup links stay with the named ChatGPT app",
  () =>
    Effect.gen(function* () {
      const app = { name: "Example", description: null, installUrl: null };
      const url = "https://chatgpt.com/apps/example/public";
      const icon = "https://files.openai.com/content?id=public&sig=example";
      const installed = yield* server({
        "app/read": () => ({ apps: [] }),
        "app/installed": () => ({
          apps: [
            { id: "private", enabled: true, callable: true, runtimeName: "Private" },
            { id: "blocked", enabled: true, callable: false, runtimeName: null },
            { id: "off", enabled: false, callable: false, runtimeName: null },
          ],
        }),
      });
      const side = yield* server({
        "app/list": ({ cursor }) =>
          cursor === "next"
            ? {
                data: [
                  {
                    ...app,
                    id: "blocked",
                    iconAssets: { "256_square": "https://files.openai.com.example.org/content" },
                    installUrl: "https://chatgpt.com.example.org/apps/example/blocked",
                  },
                  { ...app, id: "off", installUrl: url, logoUrl: "file:///private/anything" },
                ],
                nextCursor: null,
              }
            : {
                data: [
                  { ...app, id: "public", installUrl: url, iconAssets: { "256_square": icon } },
                ],
                nextCursor: "next",
              },
      });
      const quick = yield* Effect.scoped(available(installed.driver.integrations)(tmpdir()));
      expect(quick.accountEmail).toBe("person@example.com");
      expect(quick.items).toEqual([
        { id: "private", name: "Private", state: "ready", switchable: true },
        { id: "blocked", name: "blocked", state: "enabled", switchable: true },
        { id: "off", name: "off", state: "disabled", switchable: true },
      ]);
      const directory = yield* Effect.scoped(available(side.driver.integrations)(tmpdir(), true));
      yield* Deferred.await(side.released);
      expect(directory.account).toBe(quick.account);
      expect(directory.items).toEqual([
        { id: "public", name: "Example", state: "available", url, icon },
        { id: "blocked", name: "Example", state: "available" },
        { id: "off", name: "Example", state: "available" },
      ]);
      expect(side.written.some((line) => line.method === "thread/start")).toBe(false);
    }),
);
const localPlugin = {
  id: "notes@team",
  name: "notes",
  source: { type: "git", url: "https://private.example" },
  installed: true,
  enabled: true,
  installPolicy: "AVAILABLE",
  availability: "AVAILABLE",
  interface: {
    displayName: "Team Notes",
    shortDescription: "  Summarize notes.  ",
    logoUrl: "file:///private",
  },
};
const remotePlugin = {
  ...localPlugin,
  name: "tasks",
  id: "tasks@cloud",
  installed: false,
  source: { type: "remote" },
  interface: {
    displayName: "Tasks",
    logoUrl: "https://chatgpt.com/images/ecosystem/apps/tasks/icon.png",
  },
};
const installedMarket = { name: "team", path: "/market/marketplace.json", plugins: [localPlugin] };
const cloudMarket = { name: "cloud", path: null, plugins: [remotePlugin] };

it.effect(
  "Codex asks only for installed plugins first, then reads safe, distinct directory entries",
  () =>
    Effect.gen(function* () {
      const installed = yield* server({
        "plugin/installed": () => ({ marketplaces: [installedMarket], marketplaceLoadErrors: [] }),
      });
      const quick = yield* Effect.scoped(
        available(installed.driver.integrations)(tmpdir(), false, true),
      );
      expect(quick.items).toEqual([
        {
          id: "notes",
          name: "Team Notes",
          description: "Summarize notes.",
          marketplace: "team",
          state: "enabled",
          switchable: true,
          removable: true,
        },
      ]);
      expect(installed.written.some((line) => line.method === "plugin/list")).toBe(false);
      const repeated = { ...remotePlugin, id: "twice@cloud", name: "twice" };
      const all = yield* server({
        "plugin/list": () => ({
          marketplaces: [
            installedMarket,
            {
              ...cloudMarket,
              plugins: [
                remotePlugin,
                repeated,
                repeated,
                {
                  ...remotePlugin,
                  name: "hidden",
                  id: "hidden@cloud",
                  installPolicy: "NOT_AVAILABLE",
                },
                {
                  ...remotePlugin,
                  name: "blocked",
                  id: "blocked@cloud",
                  availability: "DISABLED_BY_ADMIN",
                },
                { ...remotePlugin, name: "wrong", id: "other@cloud" },
              ],
            },
          ],
          marketplaceLoadErrors: [{ reason: "private" }],
        }),
      });
      const directory = yield* Effect.scoped(
        available(all.driver.integrations)(tmpdir(), true, true),
      );
      expect(directory).toEqual({
        directoryUnavailable: true,
        items: [
          ...quick.items,
          {
            id: "tasks",
            name: "Tasks",
            marketplace: "cloud",
            state: "available",
            icon: remotePlugin.interface.logoUrl,
            accountInstall: true,
          },
        ],
      });
      expect(all.written.some((line) => line.method === "thread/start")).toBe(false);
    }),
);
it.effect(
  "Codex installations recheck location and scope, and use only the engine's marketplace path",
  () =>
    Effect.gen(function* () {
      const local = { ...installedMarket, plugins: [{ ...localPlugin, installed: false }] };
      for (const [market, plugin, expected] of [
        [local, localPlugin, { marketplacePath: installedMarket.path, pluginName: "notes" }],
        [cloudMarket, remotePlugin, { remoteMarketplaceName: "cloud", pluginName: "tasks" }],
      ] as const) {
        const side = yield* server({
          "plugin/list": () => ({ marketplaces: [market], marketplaceLoadErrors: [] }),
          "plugin/install": () => ({}),
        });
        yield* Effect.scoped(
          available(side.driver.setIntegration)(tmpdir(), {
            kind: "install",
            engine: "codex",
            name: plugin.name,
            marketplace: market.name,
            ...(market.path === null ? { accountInstall: true as const } : {}),
          }),
        );
        expect(side.written.find((line) => line.method === "plugin/install")?.params).toEqual(
          expected,
        );
      }
      const blocked = {
        ...local,
        plugins: [{ ...localPlugin, installed: false, installPolicy: "NOT_AVAILABLE" }],
      };
      for (const marketplaces of [
        [local, local],
        [installedMarket],
        [blocked],
        [
          {
            ...cloudMarket,
            name: "team",
            plugins: [{ ...remotePlugin, name: "notes", id: "notes@team" }],
          },
        ],
      ]) {
        const side = yield* server({
          "plugin/list": () => ({ marketplaces, marketplaceLoadErrors: [] }),
        });
        const result = yield* Effect.scoped(
          available(side.driver.setIntegration)(tmpdir(), {
            kind: "install",
            engine: "codex",
            name: "notes",
            marketplace: "team",
          }),
        ).pipe(Effect.result);
        expect(result._tag).toBe("Failure");
        expect(side.written.some((line) => line.method === "plugin/install")).toBe(false);
      }
    }),
);
it.effect(
  "Codex rechecks plugin switches and never removes a built-in, remote or ambiguous install",
  () =>
    Effect.gen(function* () {
      const remote = { ...cloudMarket, plugins: [{ ...remotePlugin, installed: true }] };
      const builtIn = {
        name: "openai-bundled",
        path: "/built-in",
        plugins: [{ ...localPlugin, id: "notes@openai-bundled" }],
      };
      for (const [marketplaces, kind, success] of [
        [[installedMarket], "disable", true],
        [[installedMarket], "enable", false],
        [[installedMarket], "uninstall", true],
        [[installedMarket, installedMarket], "uninstall", false],
        [[builtIn], "uninstall", false],
        [[remote], "uninstall", false],
        [
          [
            {
              ...installedMarket,
              plugins: [{ ...localPlugin, installPolicy: "INSTALLED_BY_DEFAULT" }],
            },
          ],
          "disable",
          false,
        ],
        [
          [{ ...installedMarket, plugins: [{ ...localPlugin, source: { type: "unknown" } }] }],
          "uninstall",
          false,
        ],
      ] as const) {
        const side = yield* server({
          "plugin/installed": () => ({ marketplaces, marketplaceLoadErrors: [] }),
          "plugin/uninstall": () => ({}),
          "config/value/write": () => ({ status: "ok" }),
        });
        const market = marketplaces[0];
        const result = yield* Effect.scoped(
          available(side.driver.setIntegration)(tmpdir(), {
            kind,
            engine: "codex",
            name: market.name === "cloud" ? "tasks" : "notes",
            marketplace: market.name,
          }),
        ).pipe(Effect.result);
        expect(result._tag).toBe(success ? "Success" : "Failure");
        const writes = side.written.filter(
          (line) => line.method === "plugin/uninstall" || line.method === "config/value/write",
        );
        expect(writes.map((x) => x.params)).toEqual(
          !success
            ? []
            : kind === "uninstall"
              ? [{ pluginId: "notes@team" }]
              : [
                  {
                    keyPath: 'plugins."notes@team".enabled',
                    value: false,
                    mergeStrategy: "upsert",
                  },
                ],
        );
      }
    }),
);
it.effect("a Codex switch requires the same installed connector on the same account", () =>
  Effect.gen(function* () {
    const action = {
      engine: "codex",
      kind: "disable-app",
      accountEmail: "person@example.com",
      name: "files",
    } as const;
    for (const email of ["person@example.com", "another@example.com"]) {
      const side = yield* server({
        "app/installed": () => ({
          apps: [{ id: "files", runtimeName: "Files", enabled: true, callable: true }],
        }),
        "config/value/write": () => ({ status: "ok" }),
      });
      const result = yield* Effect.scoped(
        available(side.driver.setIntegration)(tmpdir(), { ...action, accountEmail: email }),
      ).pipe(Effect.result);
      const writes = side.written.filter((line) => line.method === "config/value/write");
      if (email === action.accountEmail) {
        expect(result._tag).toBe("Success");
        expect(writes.map((line) => line.params)).toEqual([
          { keyPath: 'apps."files".enabled', value: false, mergeStrategy: "upsert" },
        ]);
      } else {
        expect(result._tag).toBe("Failure");
        expect(writes).toEqual([]);
      }
    }
  }),
);

it.effect("identity and catalogue readings release their process and run no thread", () =>
  Effect.gen(function* () {
    const identity = yield* server();
    expect(yield* identity.driver.identity).toEqual({
      signedIn: true,
      label: "person@example.com",
    });
    yield* Deferred.await(identity.released);
    const side = yield* server();
    const catalogue = yield* side.driver.catalogue({
      folder: "/work",
      mode: "agent",
    });
    yield* Deferred.await(side.released);
    expect(catalogue.options.find((each) => each.id === "model")?.current).toBe("gpt-6-luna");
    // What Codex runs unchosen: its configuration's model and effort.
    expect(catalogue.options.map(({ id, default: own }) => [id, own])).toEqual([
      ["model", "gpt-6-luna"],
      ["reasoning_effort", "xhigh"],
      ["fast-mode", undefined],
    ]);
    expect(side.written.some((line) => line.method === "thread/start")).toBe(false);
  }),
);
it.effect("an interrupted open releases its acquired process before interruption returns", () =>
  Effect.gen(function* () {
    const side = yield* server({ initialize: null });
    const fiber = yield* side.driver.open(START, fakeHost()).pipe(Effect.forkScoped);
    yield* side.request("initialize");
    yield* Fiber.interrupt(fiber);
    yield* Deferred.await(side.released);
  }),
);
it.effect("ending a session scope interrupts a blocked prompt and releases its process", () =>
  Effect.gen(function* () {
    const side = yield* server();
    const scope = yield* Scope.fork(yield* Effect.scope);
    const session = yield* side.driver.open(START, fakeHost()).pipe(Scope.provide(scope));
    yield* side.stall;
    const prompt = yield* session
      .prompt({ input: [], turn: "t", speaker: "person" })
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Scope.close(scope, Exit.void);
    expect(yield* Fiber.join(prompt)).toMatchObject({ _tag: "ENGINE_ENDED" });
    yield* Deferred.await(side.released);
  }),
);
it.effect(
  "option refusals use OPTION_REFUSED, model selection updates its efforts and images, and each option names Codex's own",
  () =>
    Effect.gen(function* () {
      const side = yield* opened();
      expect(
        yield* side.session.setOption({ id: "model", value: "missing" }).pipe(Effect.flip),
      ).toMatchObject({ _tag: "OPTION_REFUSED" });
      yield* side.session.setOption({ id: "model", value: "gpt-5.6-luna" });
      const catalogue = yield* side.session.catalogue;
      expect(catalogue.images).toBe(false);
      expect(catalogue.options.find((each) => each.id === "model")?.current).toBe("gpt-5.6-luna");
      // The default model stays Codex's own; the effort's is the chosen model's own.
      expect(catalogue.options.map(({ id, default: own }) => [id, own])).toEqual([
        ["model", "gpt-6-luna"],
        ["reasoning_effort", "low"],
      ]);
      // The engine's own, asked for, is that model again.
      yield* side.session.setOption({ id: "model", value: "default" });
      expect(
        (yield* side.session.catalogue).options.find((each) => each.id === "model")?.current,
      ).toBe("gpt-6-luna");
    }),
);
it.effect("a manual compact waits for completion and refuses concurrent compactions", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    const compact = yield* available(side.session.compact).pipe(Effect.forkScoped);
    yield* side.request("thread/compact/start");
    expect(yield* available(side.session.compact).pipe(Effect.flip)).toMatchObject({
      _tag: "ENGINE_BUSY",
    });
    yield* side.say({
      method: "turn/started",
      params: { threadId: "thread", turn: { id: "compact", status: "inProgress", error: null } },
    });
    yield* side.say({
      method: "item/started",
      params: {
        threadId: "thread",
        turnId: "compact",
        item: { type: "contextCompaction", id: "compaction" },
      },
    });
    yield* side.say({
      method: "item/completed",
      params: {
        threadId: "thread",
        turnId: "compact",
        item: { type: "contextCompaction", id: "compaction" },
      },
    });
    yield* side.say({
      method: "turn/completed",
      params: { threadId: "thread", turn: { id: "compact", status: "completed", error: null } },
    });
    yield* Fiber.join(compact);
  }),
);

it.effect(
  "no option changes what Codex may do unasked: every model, effort and Fast mode leaves the turn's approvals and sandbox, and the mode asked for as an option is refused",
  () =>
    Effect.gen(function* () {
      const side = yield* opened({ mode: "read-only" });
      expect(yield* setEveryChoice(side.session)).toBeGreaterThan(2);
      expect(yield* accessAsOption(side.session, ["mode", "approvalPolicy", "sandbox"])).toEqual(
        Array(12).fill("OPTION_REFUSED"),
      );
      expect((yield* side.session.catalogue).mode).toBe("read-only");
      expect((yield* side.prompt()).params).toMatchObject({
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "readOnly" },
      });
    }),
);

it.effect(
  "a session that does its task read-only keeps plan mode's sandbox and approvals without Codex planning, and a person's own plan still plans",
  () =>
    Effect.gen(function* () {
      const plan = (yield* (yield* opened({ mode: "plan" })).prompt()).params;
      const task = (yield* (yield* opened({ mode: "plan", strictReadOnly: true })).prompt()).params;
      expect(plan.collaborationMode).toMatchObject({ mode: "plan" });
      expect(task.collaborationMode).toMatchObject({ mode: "default" });
      expect(task.sandboxPolicy).toEqual({ type: "readOnly", networkAccess: false });
      for (const each of ["sandboxPolicy", "approvalPolicy", "approvalsReviewer"] as const)
        expect(task[each]).toEqual(plan[each]);
      // A side question has no endpoint, and hears Codex's own plan mode.
      const side = yield* opened({ mode: "plan", strictReadOnly: true, endpoint: undefined });
      expect((yield* side.prompt()).params.collaborationMode).toMatchObject({ mode: "plan" });
    }),
);

it.effect("typed review updates thread settings before starting the inline review", () =>
  Effect.gen(function* () {
    const side = yield* opened({}, { "thread/settings/update": () => ({}) });
    const prompt = yield* side.session
      .prompt({
        input: [{ kind: "text", text: "/review-branch main" }],
        turn: "review",
        speaker: "person",
      })
      .pipe(Effect.forkScoped);
    const settings = yield* side.request("thread/settings/update");
    expect(settings.params).toMatchObject({
      threadId: "thread",
      model: "gpt-6-luna",
      effort: "low",
    });
    const review = yield* side.request("review/start");
    expect(review.params).toEqual({
      threadId: "thread",
      target: { type: "baseBranch", branch: "main" },
      delivery: "inline",
    });
    yield* side.answer(review.id, { turn: { id: "native-review" } });
    yield* Fiber.join(prompt);
    expect(yield* side.event("turn-started")).toEqual({ kind: "turn-started", turn: "review" });
  }),
);

it.effect("engine exit fails a compaction still waiting for its completion", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    const compact = yield* available(side.session.compact).pipe(Effect.flip, Effect.forkScoped);
    yield* side.request("thread/compact/start");
    yield* side.exit("it was ended by SIGKILL");
    expect(yield* Fiber.join(compact)).toMatchObject({
      _tag: "ENGINE_ENDED",
      detail: { report: "it was ended by SIGKILL" },
    });
  }),
);

/** A turn started elsewhere, at work: that proves it is one, not an unclaimed compaction. */
const remoteTurn = Effect.fnUntraced(function* (side: Effect.Success<ReturnType<typeof opened>>) {
  yield* side.say({
    method: "turn/started",
    params: { threadId: "thread", turn: { id: "remote", status: "inProgress", error: null } },
  });
  yield* side.say({
    method: "item/started",
    params: {
      threadId: "thread",
      turnId: "remote",
      item: { type: "agentMessage", id: "remote-message", text: "Working", phase: "commentary" },
    },
  });
  yield* side.event("turn-started");
});

it.effect("a prompt waits for an engine turn to end and then starts under its own ID", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    yield* remoteTurn(side);
    const prompt = yield* side.session
      .prompt({ input: [], turn: "queued", speaker: "person" })
      .pipe(Effect.forkScoped);
    yield* side.say({
      method: "turn/completed",
      params: { threadId: "thread", turn: { id: "remote", status: "completed", error: null } },
    });
    const request = yield* side.request("turn/start");
    expect(request.params.clientUserMessageId).toBe("queued");
    yield* side.answer(request.id, { turn: { id: "queued-native" } });
    yield* Fiber.join(prompt);
    yield* side.event("turn-ended");
    expect(yield* side.event("turn-started")).toEqual({ kind: "turn-started", turn: "queued" });
  }),
);

for (const withdraw of ["resolved", "turn-ended", "session-ended"] as const) {
  it.effect(`a ${withdraw} signal interrupts an unanswered approval`, () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const withdrawn = yield* Deferred.make<void>();
      const host = fakeHost({
        approve: () =>
          Deferred.succeed(asked, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.ensuring(Deferred.succeed(withdrawn, undefined)),
          ),
      });
      const side = yield* opened({}, {}, host);
      yield* side.prompt();
      yield* side.say({
        id: 900,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: "thread",
          turnId: "native-turn",
          itemId: "exec",
          command: "touch a.txt",
          reason: null,
          commandActions: [],
        },
      });

      yield* Deferred.await(asked);

      if (withdraw === "resolved")
        yield* side.say({
          method: "serverRequest/resolved",
          params: { threadId: "thread", requestId: 900 },
        });
      else if (withdraw === "turn-ended") yield* side.completed();
      else yield* side.exit("Engine crash");

      yield* Deferred.await(withdrawn);
    }),
  );
}

it.effect("a prompt held behind an engine turn is withdrawn by Stop", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    yield* remoteTurn(side);
    const prompt = yield* side.session
      .prompt({ input: [], turn: "held", speaker: "person" })
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Effect.yieldNow;
    yield* side.session.interrupt;
    expect(yield* Fiber.join(prompt)).toMatchObject({ _tag: "ENGINE_REFUSED" });
    expect(side.written.some((line) => line.method === "turn/start")).toBe(false);
  }),
);

const generateInput = {
  folder: "/empty",
  prompt: "Choose",
  model: "catalogue-model",
  schema: { type: "object" },
};

/** A generation's last message, which Codex may give no phase, then its turn's end. */
const answered = Effect.fnUntraced(function* (
  fake: Effect.Success<ReturnType<typeof server>>,
  message: { text: string; phase?: string },
) {
  yield* fake.say({
    method: "item/completed",
    params: {
      threadId: "thread",
      turnId: "t",
      item: { type: "agentMessage", id: "a", ...message },
    },
  });
  yield* fake.say({
    method: "turn/completed",
    params: { threadId: "thread", turn: { id: "t", status: "completed", error: null } },
  });
});

it.effect("Codex generates schema JSON without tools or an endpoint and releases its process", () =>
  Effect.gen(function* () {
    const fake = yield* server({
      "turn/start": () => ({ turn: { id: "t" } }),
      "config/read": () => ({
        config: {
          mcp_servers: {
            matter: {
              url: "http://private-endpoint",
              http_headers: { Authorization: "Bearer private-token" },
            },
            other: { command: "unsafe" },
          },
        },
      }),
    });
    const fiber = yield* Effect.forkScoped(fake.driver.generate(generateInput));
    const started = yield* fake.request("thread/start");
    expect(started.params).toMatchObject({
      model: generateInput.model,
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      dynamicTools: [],
    });
    expect(started.params.config).toMatchObject({
      mcp_servers: { matter: { enabled: false }, other: { enabled: false } },
      "features.shell_tool": false,
      "features.plugins": false,
      "skills.include_instructions": false,
    });
    const turn = yield* fake.request("turn/start");
    expect(turn.params).toMatchObject({
      outputSchema: generateInput.schema,
      model: generateInput.model,
      effort: "low",
    });
    expect(JSON.stringify(fake.written)).not.toContain("Bearer");
    expect(JSON.stringify(fake.written)).not.toContain("private-endpoint");
    yield* answered(fake, { phase: "final_answer", text: '{"ok":true}' });
    expect(yield* Fiber.join(fiber)).toEqual({ kind: "json", value: { ok: true } });
    yield* Deferred.await(fake.released);
  }),
);

it.effect("Codex preserves invalid JSON as text", () =>
  Effect.gen(function* () {
    const fake = yield* server({ "turn/start": () => ({ turn: { id: "t" } }) });
    const fiber = yield* Effect.forkScoped(fake.driver.generate(generateInput));
    yield* fake.request("turn/start");
    yield* answered(fake, { text: "raw answer" });
    expect(yield* Fiber.join(fiber)).toEqual({ kind: "text", text: "raw answer" });
  }),
);

it.effect("Codex reports usage limits and interruption releases its process", () =>
  Effect.gen(function* () {
    const fake = yield* server({ "turn/start": () => ({ turn: { id: "t" } }) });
    const fiber = yield* Effect.forkScoped(fake.driver.generate(generateInput));
    yield* fake.request("turn/start");
    yield* fake.say({
      method: "turn/completed",
      params: {
        threadId: "thread",
        turn: {
          id: "t",
          status: "failed",
          error: { codexErrorInfo: "usageLimitExceeded", message: "limit" },
        },
      },
    });
    expect(yield* Fiber.join(fiber)).toEqual({ kind: "limit" });
    const another = yield* server();
    const running = yield* Effect.forkScoped(another.driver.generate(generateInput));
    yield* another.request("thread/start");
    yield* Fiber.interrupt(running);
    yield* Deferred.await(another.released);
  }),
);

const startup = (name: string, status: string, threadId: string | null = "thread") => ({
  method: "mcpServer/startupStatus/updated",
  params: { name, status, threadId, error: null, failureReason: null },
});

it.effect(
  "Codex's startup of its matter server is Matter's tools' state; another server's, another thread's and a status Matter doesn't know change nothing",
  () =>
    Effect.gen(function* () {
      const side = yield* opened();
      const tools = side.session.matterTools;
      if (!tools) throw new Error("no Matter's tools");
      expect(tools.reconnect).toBeUndefined();
      // Nothing said yet.
      expect(yield* tools.read).toBeUndefined();
      /** Says `told`, then reads Matter's tools once the session heard news of them. */
      const after = (...told: ReturnType<typeof startup>[]) =>
        Effect.gen(function* () {
          for (const each of told) yield* side.say(each);
          yield* side.event("matter-tools");
          return yield* tools.read;
        });
      expect(yield* after(startup("matter", "starting"))).toBe("connecting");
      expect(
        yield* after(
          startup("weather", "failed"),
          startup("matter", "ready", "other-thread"),
          startup("matter", "toString"),
          startup("matter", "failed"),
        ),
      ).toBe("lost");
      expect(yield* after(startup("matter", "ready", null))).toBe("connected");
    }),
);

it.effect(
  "Matter's tools moved: a thread that ran a turn is let go of, unloaded and taken up again as it was opened; one not on disk yet, or running a turn, waits",
  () =>
    Effect.gen(function* () {
      const side = yield* opened();
      const relist = side.session.relist;
      if (!relist) throw new Error("no relist");
      // Nothing of a new thread is on disk before its first turn.
      expect(yield* relist).toBe(false);
      yield* side.prompt();
      // Never under a running turn.
      expect(yield* relist).toBe(false);
      yield* side.completed();
      yield* side.event("turn-ended");
      const relisting = yield* Effect.forkScoped(relist);
      const unsubscribe = yield* side.request("thread/unsubscribe");
      expect(unsubscribe.params).toEqual({ threadId: "thread" });
      yield* side.answer(unsubscribe.id, { status: "unsubscribed" });
      yield* side.say({ method: "thread/closed", params: { threadId: "thread" } });
      const resume = yield* side.request("thread/resume");
      const start = side.written.find((line) => line.method === "thread/start");
      const { dynamicTools: _tools, ...opened_ } = start?.params ?? {};
      expect(resume.params).toEqual({ ...opened_, threadId: "thread", excludeTurns: true });
      expect(resume.params.config).toMatchObject({
        mcp_servers: { matter: { url: "http://localhost/mcp" } },
        thread_unload_delay_secs: 0,
      });
      yield* side.answer(resume.id, {
        thread: { id: "thread" },
        model: "gpt-6-luna",
        reasoningEffort: "low",
        serviceTier: null,
      });
      expect(yield* Fiber.join(relisting)).toBe(true);
    }),
);

it.effect("a thread Codex lost as it was taken up again ends its app server, saying why", () =>
  Effect.gen(function* () {
    // Taken up as it opens, which puts it on disk; lost the second time.
    let resumes = 0;
    const side = yield* opened(
      { resume: "thread" },
      {
        "thread/resume": () => {
          resumes += 1;
          if (resumes > 1) throw new Error("no rollout found");
          return {
            thread: { id: "thread" },
            model: "gpt-6-luna",
            reasoningEffort: "low",
            serviceTier: null,
          };
        },
      },
    );
    const relist = side.session.relist;
    if (!relist) throw new Error("no relist");
    const relisting = yield* Effect.forkScoped(Effect.exit(relist));
    yield* side.answer((yield* side.request("thread/unsubscribe")).id, { status: "unsubscribed" });
    yield* side.say({ method: "thread/closed", params: { threadId: "thread" } });
    expect(Exit.isFailure(yield* Fiber.join(relisting))).toBe(true);
    const ended = yield* Effect.flip(Queue.take(side.events).pipe(Effect.forever));
    expect(ended.detail?.report).toContain("no rollout found");
  }),
);
