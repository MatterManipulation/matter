import { expect } from "vitest";
import { REFUSAL_DIALOG } from "../src/agent/drivers/claude-requests.ts";
import { TOKEN_VARIABLE } from "../src/agent/drivers/claude-sdk.ts";
import { MATTER_TOOL_TIMEOUT_S } from "../src/agent/drivers/codex-config.ts";
import { TOOLS_FOLLOW_HEADER } from "../src/sdk/tool-names.ts";
import { effectTest } from "./claude-effect.ts";
import { driverWith, fakeEngine, hostFor, START } from "./claude-harness.ts";

/** Everything Claude starts with for a new session in `/work` with Matter's
 * endpoint, in plan mode, but where its settings come from: the whole start,
 * so whatever a change adds to it shows here. */
const started = (settingSources: string[]) => ({
  cwd: "/work",
  settingSources,
  mcpServers: {
    matter: {
      type: "http",
      url: "http://matter",
      timeout: MATTER_TOOL_TIMEOUT_S * 1_000,
      headers: {
        Authorization: `Bearer \${${TOKEN_VARIABLE}}`,
        [TOOLS_FOLLOW_HEADER.name]: TOOLS_FOLLOW_HEADER.value,
      },
    },
  },
  mcpServersDelivery: "argv",
  sessionId: expect.any(String),
  permissionMode: "plan",
  allowDangerouslySkipPermissions: true,
  thinking: { type: "adaptive", display: "summarized" },
  includePartialMessages: true,
  forwardSubagentText: true,
  agentProgressSummaries: true,
  canUseTool: expect.any(Function),
  onElicitation: expect.any(Function),
  onUserDialog: expect.any(Function),
  supportedDialogKinds: [REFUSAL_DIALOG],
  pathToClaudeCodeExecutable: "/claude",
  spawnClaudeCodeProcess: expect.any(Function),
  extraArgs: { "replay-user-messages": null },
  disallowedTools: ["CronCreate", "CronDelete", "CronList", "ScheduleWakeup"],
  env: {
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
    CLAUDE_CODE_MCP_APPS_HOST: "1",
    CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1",
    [TOKEN_VARIABLE]: "t",
  },
});

effectTest(
  "a session that runs nothing its folder brings loads the person's own settings alone, and every other session all three",
  async () => {
    const opened = async (untrusted: boolean) => {
      const engine = fakeEngine();
      const session = await driverWith(engine).driver.open(
        { ...START, mode: "plan", ...(untrusted ? { untrustedFolder: true as const } : {}) },
        hostFor().host,
      );
      const options = engine.options;
      await session.close("done");
      return options;
    };
    // Not `project` or `local`: the folder's hooks, `.mcp.json` servers,
    // plugins, skills, commands and agents come from those.
    expect(await opened(true)).toEqual(started(["user"]));
    expect(await opened(false)).toEqual(started(["user", "project", "local"]));
  },
);

effectTest(
  "a fork that runs nothing its folder brings loads the person's own settings alone",
  async () => {
    const engine = fakeEngine({ sessions: ["s-1"] });
    const session = await driverWith(engine).driver.open(
      {
        ...START,
        mode: "plan",
        untrustedFolder: true,
        from: { kind: "fork", session: "s-1", at: "m-9" },
      },
      hostFor().host,
    );
    expect(engine.options).toMatchObject({ resume: "s-1", forkSession: true });
    expect(engine.options?.settingSources).toEqual(["user"]);
    await session.close("done");
  },
);

effectTest(
  "a read-only agent's commands that change something are refused by Claude Code for as long as it is in plan mode, and no other session's are",
  async () => {
    const callsOf = async (strictReadOnly: boolean, mode: string) => {
      const engine = fakeEngine();
      const session = await driverWith(engine).driver.open(
        { ...START, mode, ...(strictReadOnly ? { strictReadOnly: true as const } : {}) },
        hostFor().host,
      );
      // Not at the start: Claude Code keeps what it starts with, whatever the mode later.
      expect(engine.options).not.toHaveProperty("settings");
      await session.setMode("auto");
      await session.setMode("plan");
      await session.close("done");
      return engine.calls;
    };
    const held = [
      "applyFlagSettings",
      {
        autoMode: {
          classifyAllShell: true,
          hard_deny: ["$defaults", expect.stringContaining("read-only")],
        },
      },
    ];
    const free = ["applyFlagSettings", { autoMode: null }];
    const [auto, plan] = ["auto", "plan"].map((mode) => ["setPermissionMode", mode]);
    // On before plan mode is, off only after: never in plan mode without it.
    expect(await callsOf(true, "plan")).toEqual([held, auto, free, held, plan]);
    expect(await callsOf(true, "auto")).toEqual([free, auto, free, held, plan]);
    expect(await callsOf(false, "plan")).toEqual([auto, plan]);
  },
);

effectTest(
  "a read-only agent starts, and changes mode, on a Claude Code that refuses the rule for its commands",
  async () => {
    const engine = fakeEngine();
    const { query } = engine.sdk;
    engine.sdk.query = (input) => ({
      ...query(input),
      applyFlagSettings: async () => {
        throw new Error("nothing in this request was applied: autoMode");
      },
    });
    const session = await driverWith(engine).driver.open(
      { ...START, mode: "plan", strictReadOnly: true },
      hostFor().host,
    );
    await session.setMode("auto");
    await session.setMode("plan");
    expect(engine.calls).toEqual([
      ["setPermissionMode", "auto"],
      ["setPermissionMode", "plan"],
    ]);
    await session.close("done");
  },
);

effectTest(
  "a read-only agent with Matter's tools is told to give its result, not a plan; a side question and a person's conversation hear Claude's own plan workflow",
  async () => {
    const opened = async (given: { strictReadOnly?: true; endpoint?: undefined }) => {
      const engine = fakeEngine();
      const session = await driverWith(engine).driver.open(
        { ...START, mode: "plan", ...given },
        hostFor().host,
      );
      const options = engine.options;
      await session.close("done");
      return options;
    };
    const plain = started(["user", "project", "local"]);
    expect(await opened({})).toEqual(plain);
    expect(await opened({ strictReadOnly: true })).toEqual({
      ...plain,
      planModeInstructions: expect.stringContaining("not a plan"),
    });
    expect(await opened({ strictReadOnly: true, endpoint: undefined })).not.toHaveProperty(
      "planModeInstructions",
    );
  },
);
