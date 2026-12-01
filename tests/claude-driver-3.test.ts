import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { expect, test } from "vitest";
import { engineFailure } from "../src/agent/agent-replies.ts";
import { questionsOf } from "../src/agent/drivers/claude-requests.ts";
import { effectTest } from "./claude-effect.ts";
import { waitEvent } from "./claude-harness.ts";

/** An app's call its conversation lets go. */

import {
  asked,
  driverWith,
  fakeEngine,
  flushSdk,
  frame,
  hostFor,
  listening,
  opened,
  ownWork,
  START,
} from "./claude-harness.ts";

effectTest(
  "Claude hears a message as the person's only when it is, whether it starts a turn or joins one",
  async () => {
    const { engine, session } = await opened();
    const turn = session.prompt([{ kind: "text", text: "Go" }], "turn-1", "person");
    await flushSdk();
    await engine.say({
      type: "user",
      uuid: engine.written[0]?.uuid,
      session_id: "s",
      parent_tool_use_id: null,
      isReplay: true,
      message: { role: "user", content: "Go" },
    });
    await turn;
    void session.steer([{ kind: "text", text: "Also" }], "steer-1", "person");
    void session.steer([{ kind: "text", text: "Task done." }], "steer-2", "other");
    await flushSdk();
    expect(engine.written.map((each) => each.origin)).toEqual([
      { kind: "human" },
      { kind: "human" },
      { kind: "task-notification" },
    ]);
    const report = await opened();
    void report.session.prompt([{ kind: "text", text: "Task done." }], "turn-2", "other");
    await flushSdk();
    expect(report.engine.written[0]?.origin).toEqual({ kind: "task-notification" });
  },
);

effectTest(
  "a steer the running turn didn't take runs as a turn of its own after it: its start names it, and only then is it settled",
  async () => {
    const { engine, session, events, end } = await opened();
    const echo = async (uuid: string | undefined, text: string) =>
      await engine.say({
        type: "user",
        uuid,
        session_id: "s",
        parent_tool_use_id: null,
        isReplay: true,
        message: { role: "user", content: text },
      });
    const turn = session.prompt([{ kind: "text", text: "Tell a story" }], "turn-1", "person");
    await flushSdk();
    const prompt = engine.written[0]?.uuid;
    await echo(prompt, "Tell a story");
    await turn;
    let settled = false;
    const steer = session.steer([{ kind: "text", text: "Shorter" }], "steer-1", "person");
    void steer.then(() => {
      settled = true;
    });
    await flushSdk();
    expect(engine.written[1]).toMatchObject({ priority: "next", origin: { kind: "human" } });
    await engine.say(frame.result([prompt ?? ""]));
    await expect(end("turn-1")).resolves.toMatchObject({ outcome: "completed" });
    // The engine still holds it, for a turn of its own.
    expect(settled).toBe(false);
    await echo(engine.written[1]?.uuid, "Shorter");
    await expect(steer).resolves.toEqual({ kind: "later" });
    const own = await waitEvent(
      events,
      (event) => event.kind === "turn-started" && event.message === "steer-1",
    );
    if (own?.kind !== "turn-started") throw new Error("no turn started for the steer");
    await engine.say(frame.result([engine.written[1]?.uuid ?? ""]));
    await expect(end(own.turn)).resolves.toMatchObject({ outcome: "completed" });
  },
);

effectTest(
  "an engine that ends on its own fails the running turn, leaves its steer unknown, and says why once nothing of it runs",
  async () => {
    const { engine, session, ended, processes } = await opened();
    const claude = processes.started.at(-1);
    const turn = session.prompt([{ kind: "text", text: "Go" }], "turn-1", "person");
    const steer = session.steer([{ kind: "text", text: "And this" }], "steer-1", "person");
    await flushSdk();
    engine.fail(new Error("Claude Code process exited with code 1"));
    // Never taken in, it never started: the engine ending is all it hears.
    await expect(turn).rejects.toMatchObject({
      _tag: "ENGINE_ENDED",
      message: "Claude Code process exited with code 1",
    });
    await expect(steer).resolves.toEqual({ kind: "not-taken" });
    await flushSdk();
    expect(ended).toEqual(["Claude Code process exited with code 1"]);
    // What its tools started ends with it, though nobody closed the session.
    expect(claude?.ended).toBe(true);
  },
);

effectTest(
  "Matter hears of a turn the engine began itself before its work, and how it ends",
  async () => {
    const { engine, events: seen, end } = await opened();
    await engine.say(ownWork("Done."));
    await flushSdk();
    const turns = seen.flatMap((event) => (event.kind === "turn-started" ? [event] : []));
    expect(turns).toEqual([{ kind: "turn-started", turn: expect.any(String) }]);
    const [started] = turns;
    expect(
      seen.filter((event) => event.kind === "turn-started" || event.kind === "text"),
    ).toMatchObject([
      { kind: "turn-started" },
      { kind: "text", turn: started?.turn, delta: "Done." },
    ]);
    await engine.say(frame.result([]));
    await expect(end(started?.turn ?? "")).resolves.toMatchObject({ outcome: "completed" });
  },
);

effectTest(
  "a conversation Claude no longer keeps is a session gone, and nothing starts for it",
  async () => {
    const engine = fakeEngine({ sessions: [] });
    const { driver } = driverWith(engine);
    await expect(
      driver.open(
        { ...START, mode: "default", from: { kind: "resume", session: "s-1" } },
        hostFor().host,
      ),
    ).rejects.toMatchObject({ _tag: "ENGINE_SESSION_GONE" });
    expect(engine.state.started).toBe(false);
  },
);

effectTest(
  "a fork starts a new session from the other's, cut after its message, written nowhere for a side question, and one Claude no longer keeps is gone",
  async () => {
    const engine = fakeEngine({ sessions: ["s-1"] });
    const { driver } = driverWith(engine);
    const fork = { kind: "fork", session: "s-1", at: "m-9", ephemeral: true } as const;
    const session = await driver.open({ ...START, mode: "default", from: fork }, hostFor().host);
    expect(session.fresh).toBe(false);
    expect(session.id).not.toBe("s-1");
    expect(engine.options).toMatchObject({
      resume: "s-1",
      forkSession: true,
      resumeSessionAt: "m-9",
      sessionId: session.id,
      persistSession: false,
    });
    await session.close("done");
    const gone = fakeEngine({ sessions: [] });
    await expect(
      driverWith(gone).driver.open(
        { ...START, mode: "default", from: { kind: "fork", session: "s-1", at: "m-9" } },
        hostFor().host,
      ),
    ).rejects.toMatchObject({ _tag: "ENGINE_SESSION_GONE" });
    expect(gone.state.started).toBe(false);
  },
);

effectTest(
  "a session with no Matter endpoint, as a side question's, has no Matter server and refuses one of the person's under its name, whatever their allow rules",
  async () => {
    const engine = fakeEngine();
    const { driver } = driverWith(engine);
    const { endpoint: _none, ...side } = START;
    const session = await driver.open({ ...side, mode: "plan" }, hostFor().host);
    expect(engine.options?.mcpServers).toBeUndefined();
    expect(engine.options).toMatchObject({
      settingSources: ["user", "project", "local"],
      disallowedTools: ["mcp__matter"],
    });
    await session.close("done");
    // With Matter's endpoint, Matter's server is its own.
    const main = fakeEngine();
    const opened = await driverWith(main).driver.open({ ...START, mode: "plan" }, hostFor().host);
    expect(main.options?.disallowedTools).toBeUndefined();
    await opened.close("done");
  },
);

effectTest(
  "Claude loads the package of each quark's skills folder as a plugin beside the person's own",
  async () => {
    const skills = [
      join("/home", "packages", "r1", "skills"),
      join("/home", "packages", "r2", "skills"),
    ];
    const engine = fakeEngine();
    const session = await driverWith(engine).driver.open(
      { ...START, mode: "default", skills },
      hostFor().host,
    );
    expect(engine.options).toMatchObject({
      settingSources: ["user", "project", "local"],
      plugins: [
        { type: "local", path: join("/home", "packages", "r1") },
        { type: "local", path: join("/home", "packages", "r2") },
      ],
    });
    await session.close("done");
    const none = fakeEngine();
    const plain = await driverWith(none).driver.open({ ...START, mode: "default" }, hostFor().host);
    expect(none.options?.plugins).toBeUndefined();
    await plain.close("done");
  },
);

effectTest(
  "a resume that fails for another reason stays a failure, and nothing of it keeps running",
  async () => {
    const engine = fakeEngine({
      sessions: ["s-1"],
      init: () => Promise.reject(new Error("The settings don't parse")),
    });
    const { driver, processes } = driverWith(engine);
    const opening = driver.open(
      { ...START, mode: "default", from: { kind: "resume", session: "s-1" } },
      hostFor().host,
    );
    await expect(opening).rejects.toMatchObject({
      _tag: "ENGINE_UNREADABLE",
      cause: { request: "initialize", cause: { message: "The settings don't parse" } },
    });
    await expect(opening).rejects.not.toMatchObject({ _tag: "ENGINE_SESSION_GONE" });
    expect(processes.started.at(-1)?.ended).toBe(true);
  },
);

effectTest(
  "who is signed in shows as a session starts, and with nobody signed in nothing starts",
  async () => {
    const { events: seen } = await opened();
    expect(seen[0]).toEqual({ kind: "identity", signedIn: true, label: "person@example.com" });

    const engine = fakeEngine();
    const { driver } = driverWith(engine, { loggedIn: false });
    const { host, events: told } = hostFor();
    await expect(driver.open({ ...START, mode: "default" }, host)).rejects.toMatchObject({
      _tag: "ENGINE_SIGNED_OUT",
    });
    expect(told).toEqual([]);
    expect(engine.state.started).toBe(false);
  },
);

effectTest("an API key or a cloud provider's credentials count as signed in", async () => {
  const identity = (status: object) => driverWith(fakeEngine(), status).driver.identity();
  await expect(identity({ loggedIn: false, apiKeySource: "ANTHROPIC_API_KEY" })).resolves.toEqual({
    signedIn: true,
    label: "API key",
  });
  await expect(identity({ loggedIn: false, apiProvider: "bedrock" })).resolves.toEqual({
    signedIn: true,
    label: "bedrock",
  });
  await expect(identity({ loggedIn: false, apiProvider: "firstParty" })).resolves.toEqual({
    signedIn: false,
  });
});

effectTest(
  "a start let go of ends the engine with what it started, and says it ended",
  async () => {
    const starting = Promise.withResolvers<void>();
    const engine = fakeEngine({
      init: () => {
        starting.resolve();
        return new Promise<never>(() => {});
      },
    });
    const { driver, processes } = driverWith(engine);
    const letGo = new AbortController();
    const opening = driver.open(
      { ...START, mode: "default", signal: letGo.signal },
      hostFor().host,
    );
    await starting.promise;
    expect(engine.state.started).toBe(true);
    letGo.abort();
    await expect(opening).rejects.toMatchObject({ _tag: "ENGINE_ENDED" });
    expect(engine.state.closed).toBe(true);
    expect(processes.started.at(-1)?.ended).toBe(true);
  },
);

effectTest("a start let go of before it begins starts nothing", async () => {
  const { driver, processes } = driverWith(fakeEngine());
  const letGo = new AbortController();
  letGo.abort();
  await expect(
    driver.open({ ...START, mode: "default", signal: letGo.signal }, hostFor().host),
  ).rejects.toMatchObject({ _tag: "ENGINE_ENDED" });
  expect(processes.started).toEqual([]);
});

effectTest(
  "a start let go of while the sign-in check runs ends that check before it says so",
  async () => {
    const engine = fakeEngine();
    const { driver, processes } = driverWith(engine, "silent");
    const letGo = new AbortController();
    const opening = driver.open(
      { ...START, mode: "default", signal: letGo.signal },
      hostFor().host,
    );
    await flushSdk();
    const check = processes.started[0];
    letGo.abort();
    await expect(opening).rejects.toMatchObject({ _tag: "ENGINE_ENDED" });
    expect(check?.ended).toBe(true);
    expect(engine.state.started).toBe(false);
  },
);

effectTest(
  "a session looks for its engine's processes through the launcher that started it",
  async () => {
    const { processes, engine } = await opened();
    await engine.say(frame.call("look", "Bash"));
    await flushSdk();
    // The sign-in check's process, then the engine's own.
    expect(processes.started.map((child) => child.looks)).toEqual([0, 1]);
  },
);

effectTest(
  "Claude trying a request again is the turn's state: whether it couldn't reach its service, which a retry with no HTTP status says",
  async () => {
    const engine = fakeEngine();
    const { events: seen } = await opened("default", undefined, engine);
    const retry = (error_status: number | null) =>
      engine.say({
        type: "system",
        subtype: "api_retry",
        attempt: 1,
        max_retries: 10,
        retry_delay_ms: 1_000,
        error_status,
        error: error_status === null ? "unknown" : "overloaded",
        uuid: randomUUID(),
        session_id: "s",
      });
    await retry(null);
    await retry(529);
    await flushSdk();
    expect(seen.filter((event) => event.kind === "retrying")).toEqual([
      { kind: "retrying", unreachable: true },
      { kind: "retrying", unreachable: false },
    ]);
  },
);

effectTest(
  "the catalogue says the mode the session is in, that it steers, and each command's hint",
  async () => {
    const engine = fakeEngine({
      commands: [{ name: "review", description: "Review a change", argumentHint: "<pr>" }],
    });
    const { session, events: seen } = await opened("plan", undefined, engine);
    expect(session.catalogue()).toMatchObject({
      mode: "plan",
      commands: [{ name: "review", description: "Review a change", hint: "<pr>" }],
    });
    await engine.say({
      type: "system",
      subtype: "status",
      status: null,
      permissionMode: "default",
      uuid: randomUUID(),
      session_id: "s",
    });
    await flushSdk();
    expect(session.catalogue().mode).toBe("default");
    expect(seen).toContainEqual({ kind: "mode", mode: "default" });
  },
);

effectTest(
  "the commands the session's start names as skills read as skills, which Claude runs as a message's leading command",
  async () => {
    const engine = fakeEngine({
      commands: [
        { name: "review", description: "Review a change", argumentHint: "" },
        { name: "pdf", description: "Read PDFs", argumentHint: "" },
      ],
    });
    const { session } = await opened("default", undefined, engine);
    await engine.say({
      type: "system",
      subtype: "init",
      skills: ["pdf"],
      permissionMode: "default",
      uuid: randomUUID(),
      session_id: "s",
    } as never);
    await flushSdk();
    expect(session.catalogue().commands).toEqual([
      { name: "review", description: "Review a change" },
      { name: "pdf", description: "Read PDFs", skill: "leading" },
    ]);
  },
);

effectTest(
  "Claude starting another session of its own, as /clear does, is said from its init's session ID, never a command's words",
  async () => {
    const engine = fakeEngine();
    const { session, events: seen } = await opened("default", undefined, engine);
    const init = (session_id: string) =>
      engine.say({
        type: "system",
        subtype: "init",
        skills: [],
        permissionMode: "default",
        uuid: randomUUID(),
        session_id,
      } as never);
    // Its own session, as it began: nothing to say.
    await init(session.id);
    await flushSdk();
    expect(seen.filter((event) => event.kind === "session")).toEqual([]);
    await init("cleared-1");
    await init("cleared-1");
    await flushSdk();
    expect(seen.filter((event) => event.kind === "session")).toEqual([
      { kind: "session", id: "cleared-1" },
    ]);
  },
);

test("Claude's own questions are choices that take the person's own words, each under its header", () => {
  const input = {
    questions: [
      {
        question: "Which database?",
        header: "Database",
        options: [
          { label: "SQLite", description: "A file" },
          { label: "Postgres", description: "A server" },
        ],
      },
      {
        question: "Which platforms?",
        header: "",
        multiSelect: true,
        options: [
          { label: "macOS", description: "" },
          { label: "Linux", description: "" },
        ],
      },
    ],
  };
  const questions = questionsOf("r1", "toolu_1", input);
  if (!questions) throw new Error("not shown");
  // No words of the form's own: each field carries its question.
  expect(questions.request).toEqual({
    kind: "agent",
    id: "r1",
    call: "toolu_1",
    fields: [
      {
        key: "q0",
        title: "Database",
        description: "Which database?",
        required: true,
        kind: "choice",
        options: [
          { value: "SQLite", title: "SQLite", description: "A file" },
          { value: "Postgres", title: "Postgres", description: "A server" },
        ],
        own: true,
      },
      {
        key: "q1",
        title: "Which platforms?",
        required: true,
        kind: "choices",
        options: [
          { value: "macOS", title: "macOS" },
          { value: "Linux", title: "Linux" },
        ],
        own: true,
      },
    ],
  });
  expect(
    questions.answer({
      action: "accept",
      content: { q0: "SQLite", q1: { picked: ["macOS"], own: "Windows" } },
    }),
  ).toEqual({
    behavior: "allow",
    updatedInput: {
      ...input,
      answers: { "Which database?": "SQLite", "Which platforms?": "macOS, Windows" },
    },
  });
  expect(
    questions.answer({ action: "accept", content: { q0: { own: "DuckDB" }, q1: ["Linux"] } }),
  ).toMatchObject({
    updatedInput: { answers: { "Which database?": "DuckDB", "Which platforms?": "Linux" } },
  });
  expect(questions.answer({ action: "cancel" }).behavior).toBe("deny");
  // Declined: Claude reads only the answers, so each says the person's no.
  expect(questions.answer({ action: "decline" })).toMatchObject({
    behavior: "allow",
    updatedInput: {
      answers: {
        "Which database?": "The person declined to answer.",
        "Which platforms?": "The person declined to answer.",
      },
    },
  });
});

effectTest(
  "closing a session ends Claude Code's process with every process it started",
  async () => {
    const { session, processes } = await opened();
    const claude = processes.started.at(-1);
    expect(claude?.ended).toBe(false);
    await session.close("Done");
    expect(claude?.ended).toBe(true);
  },
);

effectTest(
  "a request withdrawn before it shows is refused unseen, and one withdrawn while it waits isn't allowed",
  async () => {
    const withdrawn = new AbortController();
    const {
      engine,
      session,
      approvals,
      events: seen,
    } = await opened("plan", () => {
      // The person answers as the engine withdraws it.
      withdrawn.abort();
      return { option: "allow" };
    });
    const gone = new AbortController();
    gone.abort();
    const early = { ...asked("toolu_w1"), signal: gone.signal };
    await expect(engine.canUseTool("Bash", { command: "ls" }, early)).resolves.toMatchObject({
      behavior: "deny",
    });
    await expect(
      engine.canUseTool("ExitPlanMode", { plan: "Do it" }, { ...early, toolUseID: "toolu_w2" }),
    ).resolves.toMatchObject({ behavior: "deny" });
    expect(approvals).toEqual([]);
    expect(seen.filter((event) => event.kind === "tool" || event.kind === "proposal")).toEqual([]);
    // A later Implement finds no plan waiting.
    await expect(session.implement("toolu_w2", "default")).resolves.toEqual({ carriesOn: false });
    expect(engine.calls).toEqual([["setPermissionMode", "default"]]);

    const late = { ...asked("toolu_w3"), signal: withdrawn.signal };
    await expect(engine.canUseTool("Bash", { command: "ls" }, late)).resolves.toMatchObject({
      behavior: "deny",
    });
    expect(approvals).toHaveLength(1);
  },
);

effectTest("a permission from a subagent that isn't running is refused unseen", async () => {
  const { engine, approvals, events: seen } = await opened();
  await expect(
    engine.canUseTool("Bash", { command: "ls" }, { ...asked("toolu_s1"), agentID: "a-gone" }),
  ).resolves.toMatchObject({ behavior: "deny" });
  expect(approvals).toEqual([]);
  expect(seen.filter((event) => event.kind === "tool")).toEqual([]);
});

effectTest("an approval the engine wants no stray key to allow says so to Matter", async () => {
  const { engine, approvals } = await opened();
  await engine.canUseTool(
    "Bash",
    { command: "rm -r out" },
    {
      ...asked("toolu_d1"),
      defaultToNo: true,
    },
  );
  expect(approvals[0]?.defaultToNo).toBe(true);
});

effectTest("an older context reading never replaces a newer one", async () => {
  const readings: ((value: { totalTokens: number; maxTokens: number }) => void)[] = [];
  const engine = fakeEngine({ usage: () => new Promise((resolve) => readings.push(resolve)) });
  const { events: seen } = await opened("default", undefined, engine);
  await engine.say({
    type: "result",
    subtype: "success",
    uuid: randomUUID(),
    session_id: "s",
    is_error: false,
    stop_reason: "end_turn",
    result: "",
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  });
  await flushSdk();
  expect(readings).toHaveLength(2);
  readings[1]?.({ totalTokens: 2000, maxTokens: 200000 });
  await flushSdk();
  readings[0]?.({ totalTokens: 1000, maxTokens: 200000 });
  await flushSdk();
  expect(seen.filter((event) => event.kind === "usage")).toEqual([
    { kind: "usage", used: 2000, size: 200000 },
  ]);
});

effectTest(
  "Fast mode shows what the engine does: set live, and turned off by the engine with its reason",
  async () => {
    const engine = fakeEngine({
      models: [
        { value: "default", displayName: "Default", description: "", supportsFastMode: true },
      ],
      fast: "off",
    });
    const { session, events: seen } = await opened("default", undefined, engine);
    const fast = () => session.catalogue().options.find((option) => option.id === "fast");
    expect(fast()).toMatchObject({ name: "Fast mode", current: "off" });
    expect(fast()?.values.map((value) => value.value)).toEqual(["on", "off"]);
    await session.setOption("fast", "on");
    expect(engine.calls).toEqual([["applyFlagSettings", { fastMode: true }]]);
    expect(fast()?.current).toBe("on");
    // Paused after a rate limit, it is still on.
    await engine.say({ ...frame.result([]), fast_mode_state: "cooldown" });
    await flushSdk();
    expect(fast()?.current).toBe("on");
    await engine.say({
      ...frame.result([]),
      fast_mode_state: "off",
      fast_mode_disabled_reason: "model_not_allowed",
    });
    await flushSdk();
    expect(fast()?.current).toBe("off");
    expect(seen).toContainEqual(expect.objectContaining({ kind: "notice", severity: "warning" }));
  },
);

test("a Stop hook's failure reads in plain words; another notification as the engine wrote it", () => {
  const { said, stream } = listening();
  const notification = (key: string, text: string) =>
    ({
      type: "system",
      subtype: "notification",
      key,
      text,
      priority: "immediate",
      uuid: randomUUID(),
      session_id: "s",
    }) as unknown as SDKMessage;
  stream.read(notification("stop-hook-error", "Stop hook error occurred · ctrl+o to see"));
  stream.read(notification("other", "Something else happened"));
  const notices = said.flatMap((entry) =>
    "event" in entry && entry.event.kind === "notice" ? [entry.event.text] : [],
  );
  expect(notices[0]).not.toContain("ctrl+o");
  expect(notices[0]).toContain("Claude Code");
  expect(notices[1]).toBe("Something else happened");
});

effectTest("Fast mode isn't offered for a model without it, and can't be set there", async () => {
  const { session } = await opened();
  expect(session.catalogue().options.map((option) => option.id)).not.toContain("fast");
  await expect(session.setOption("fast", "on")).rejects.toMatchObject({ _tag: "OPTION_REFUSED" });
});

effectTest(
  "no option changes what Claude may do unasked: every model, effort and Fast mode leaves its permission mode, and a mode asked for as an option is refused",
  async () => {
    const engine = fakeEngine({
      models: [
        { value: "default", displayName: "Default", description: "" },
        { value: "haiku", displayName: "Haiku", description: "" },
        // Last, so its efforts and Fast mode are offered once it is set.
        {
          value: "opus",
          displayName: "Opus",
          description: "",
          supportsEffort: true,
          supportedEffortLevels: ["low", "high"],
          supportsFastMode: true,
        },
      ],
    });
    const { session } = await opened("default", undefined, engine);
    // Each value of each option, as `setEveryChoice` sets them (`every-choice.ts`).
    const done = new Set<string>();
    let set = 0;
    for (;;) {
      const option = session.catalogue().options.find((each) => !done.has(each.id));
      if (!option) break;
      done.add(option.id);
      for (const { value } of option.values) {
        await session.setOption(option.id, value);
        set += 1;
      }
    }
    expect(set).toBe(6);
    for (const id of ["mode", "permissionMode"])
      for (const mode of session.catalogue().modes)
        await expect(session.setOption(id, mode.id)).rejects.toMatchObject({
          _tag: "OPTION_REFUSED",
        });
    expect(session.catalogue().mode).toBe("default");
    expect(engine.calls.filter(([call]) => call === "setPermissionMode")).toEqual([]);
  },
);

effectTest(
  "startup sign-in is decided by structured signals only; every other start refusal says Matter's words and guidance, Claude's kept for the log",
  async () => {
    // Structured gateway_signin_required is the one startup error result that means signed out.
    const gateway = Object.assign(
      new Error("Claude Code returned an error result: Gateway sign-in expired"),
      {
        errorClass: "error_result",
        startupFailureReason: "gateway_signin_required",
      },
    );
    {
      const engine = fakeEngine({ init: () => Promise.reject(gateway) });
      const { driver } = driverWith(engine);
      const failure = await driver
        .open({ ...START, mode: "default" }, hostFor().host)
        .catch((error: unknown) => error);
      expect(failure).toMatchObject({ _tag: "ENGINE_SIGNED_OUT" });
      expect(engineFailure(failure)).toMatchObject({ code: "ENGINE_SIGNED_OUT" });
      expect(engine.options?.env?.CLAUDE_CODE_STARTUP_FAILURE_RESULTS).toBe("1");
    }

    // org_config_refused preserves Claude's own words and offers sign-in or admin guidance.
    const orgRefused = Object.assign(
      new Error(
        "Claude Code returned an error result: Your organization does not allow Claude Code for this account.",
      ),
      {
        errorClass: "error_result",
        startupFailureReason: "org_config_refused",
      },
    );
    {
      const engine = fakeEngine({ init: () => Promise.reject(orgRefused) });
      const failure = await driverWith(engine)
        .driver.open({ ...START, mode: "default" }, hostFor().host)
        .catch((error: unknown) => error);
      expect(failure).toMatchObject({
        _tag: "ENGINE_REFUSED",
        message: "Your organization does not allow Claude Code for this account.",
        guidance: "Sign in again or ask your admin.",
      });
    }

    // cli_version_too_old maps to ENGINE_TOO_OLD with Claude's own words and update advice (no Sign in).
    const cliTooOld = Object.assign(
      new Error(
        "Claude Code returned an error result: It looks like your version of Claude Code (2.0.0) needs an update.",
      ),
      {
        errorClass: "error_result",
        startupFailureReason: "cli_version_too_old",
      },
    );
    {
      const engine = fakeEngine({ init: () => Promise.reject(cliTooOld) });
      const failure = await driverWith(engine)
        .driver.open({ ...START, mode: "default" }, hostFor().host)
        .catch((error: unknown) => error);
      expect(failure).toMatchObject({
        _tag: "ENGINE_TOO_OLD",
        message: "It looks like your version of Claude Code (2.0.0) needs an update.",
        guidance: "Update Claude Code in Settings → Agent, or the way you installed it.",
      });
      expect(engineFailure(failure)).toMatchObject({ code: "ENGINE_TOO_OLD" });
    }

    // Every other startup error result (including expired logins, API-key errors,
    // gateway auth errors, and config errors) is NOT guessed as signed out: it keeps
    // Claude's own words and gives Matter's guidance to try again or sign in.
    const otherRefusals = [
      {
        error: Object.assign(
          new Error("Claude Code returned an error result: Login expired · Please run /login"),
          { errorClass: "error_result" },
        ),
        expected: "Login expired · Please run /login",
      },
      {
        error: Object.assign(
          new Error(
            "Claude Code returned an error result: Session expired. Please run /login to sign in again.",
          ),
          { errorClass: "error_result" },
        ),
        expected: "Session expired. Please run /login to sign in again.",
      },
      {
        error: Object.assign(
          new Error("Claude Code returned an error result: Not logged in · Please run /login"),
          { errorClass: "error_result" },
        ),
        expected: "Not logged in · Please run /login",
      },
      {
        error: Object.assign(
          new Error("Claude Code returned an error result: Invalid API key · Please run /login"),
          { errorClass: "error_result" },
        ),
        expected: "Invalid API key · Please run /login",
      },
      {
        error: Object.assign(
          new Error(
            'Claude Code returned an error result: API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
          ),
          { errorClass: "error_result" },
        ),
        expected:
          'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
      },
      {
        error: Object.assign(
          new Error("Claude Code returned an error result: config invalid; please run /login"),
          { errorClass: "error_result", startupFailureReason: "config_file_invalid" },
        ),
        expected: "config invalid; please run /login",
      },
    ];
    for (const { error, expected } of otherRefusals) {
      const engine = fakeEngine({ init: () => Promise.reject(error) });
      const failure = await driverWith(engine)
        .driver.open({ ...START, mode: "default" }, hostFor().host)
        .catch((caught: unknown) => caught);
      expect(failure).toMatchObject({
        _tag: "ENGINE_REFUSED",
        message: "Claude didn't start",
        guidance: "Try again, or sign in to Claude.",
        detail: { report: expected },
      });
    }
  },
);
