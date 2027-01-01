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
  "a session that does its task read-only stays in plan mode, told to give its result; any other hears Claude's own plan workflow",
  async () => {
    const opened = async (doesTask: boolean) => {
      const engine = fakeEngine();
      const session = await driverWith(engine).driver.open(
        { ...START, mode: "plan", ...(doesTask ? { doesTask: true as const } : {}) },
        hostFor().host,
      );
      const options = engine.options;
      await session.close("done");
      return options;
    };
    const plain = started(["user", "project", "local"]);
    expect(await opened(false)).toEqual(plain);
    expect(await opened(true)).toEqual({
      ...plain,
      planModeInstructions: expect.stringContaining("not a plan"),
    });
  },
);
