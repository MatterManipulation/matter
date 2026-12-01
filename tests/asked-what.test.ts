import { expect, test } from "vitest";
import { approvalOf as claudeApproval } from "../src/agent/drivers/claude-requests.ts";
import { askedOf as codexAsked } from "../src/agent/drivers/codex-requests.ts";
import type { ApprovalRequest } from "../src/agent/drivers/engine.ts";
import { approvalOf as opencodeApproval } from "../src/agent/drivers/opencode-requests.ts";
import { MATTER_SERVER, MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { operationTool } from "../src/sdk/tool-names.ts";
import { askedWhat, optionRoles } from "../src/ui/conversation/asked-what.ts";
import type {
  ConversationApproval,
  ConversationTool as ToolEntry,
} from "../src/ui/conversation/types.ts";
import { replay } from "./codex-replay.ts";

/** A driver's request as the window holds it. */
const held = ({ server: _server, options, ...request }: ApprovalRequest): ConversationApproval => ({
  ...request,
  askedAt: 1,
  options: options.map(({ mode: _mode, ...option }) => option),
});
const step = (more: Partial<ToolEntry>): ToolEntry => ({
  kind: "tool",
  id: "c",
  at: 1,
  turn: "t",
  title: "a call",
  status: "pending",
  ...more,
});
/** The panel's buttons and its menu, by the options' names. */
const drawn = (request: ApprovalRequest) => {
  const { allow, decline, more } = optionRoles(request.options);
  return { allow: allow?.name, decline: decline?.name, more: more.map((option) => option.name) };
};

test("a command is asked as one, the command itself in the code face", () => {
  const request = claudeApproval(
    { requestId: "r", toolUseID: "t" },
    "Bash",
    { command: "pnpm test", description: "Run the tests" },
    "/work",
  );
  expect(askedWhat(held(request), undefined)).toEqual({
    title: "Run a command",
    exact: "pnpm test",
  });
});

test("a read and an edit name their files, from the step or the diffs", () => {
  const read: ConversationApproval = {
    id: "a",
    askedAt: 1,
    title: "Read notes.txt",
    toolKind: "read",
    options: [],
  };
  expect(
    askedWhat(read, step({ toolKind: "read", locations: [{ path: "/work/notes.txt" }] })),
  ).toEqual({ title: "Read a file", exact: "/work/notes.txt" });
  const edit: ConversationApproval = {
    id: "e",
    askedAt: 1,
    title: "Tidy the notes",
    toolKind: "edit",
    diffs: [
      { path: "/work/a.txt", before: "a", after: "b" },
      { path: "/work/b.txt", before: null, after: "c" },
    ],
    options: [],
  };
  expect(askedWhat(edit, undefined)).toEqual({
    title: "Edit 2 files",
    exact: "/work/a.txt\n/work/b.txt",
  });
});

test("an edit carried as a unified patch names the same target in the panel and mark card", () => {
  const request = held(
    opencodeApproval(
      {
        sessionID: "ses",
        id: "per",
        action: "edit",
        resources: ["/work/planets.md"],
        metadata: {
          files: [
            {
              patch:
                "Index: /work/planets.md\n===\n--- /work/planets.md\n+++ /work/planets.md\n@@ -0,0 +1,1 @@\n+Mercury\n",
            },
          ],
        },
      },
      undefined,
      [],
      "/work",
    ),
  );
  expect(askedWhat(request, undefined)).toEqual({
    title: "Edit a file",
    exact: "/work/planets.md",
  });
  const incomplete = {
    ...request,
    input: "--- planets.md\n+++ planets.md\n@@ -0,0 +1,2 @@\n+Mercury",
  };
  expect(askedWhat(incomplete, undefined).title).toBe("Edit a file");
});

test.each([
  {
    folder: "/work",
    diff: "/work/planets.md",
    location: "./planets.md",
    patch: "planets.md",
    exact: "/work/planets.md",
  },
  {
    folder: "/work",
    diff: "planets.md",
    location: "/work/notes/../planets.md",
    patch: "./planets.md",
    exact: "/work/planets.md",
  },
  {
    folder: undefined,
    diff: "planets.md",
    location: "./planets.md",
    patch: "planets.md",
    exact: "planets.md",
  },
  {
    folder: "C:\\Work",
    diff: "C:\\Work\\planets.md",
    location: "c:/work/PLANETS.md",
    patch: "planets.md",
    exact: "C:\\Work\\planets.md",
  },
])(
  "one new file reported by all three sources counts once ($folder, $diff)",
  ({ folder, diff, location, patch, exact }) => {
    const approval: ConversationApproval = {
      id: "edit",
      askedAt: 1,
      title: "Write planets.md",
      toolKind: "edit",
      options: [],
      diffs: [{ path: diff, before: null, after: "Mercury\n" }],
      input: `--- ${patch}\n+++ ${patch}\n@@ -0,0 +1,1 @@\n+Mercury\n`,
    };
    expect(
      askedWhat(
        approval,
        step({ toolKind: "edit", locations: [{ path: location }] }),
        undefined,
        folder,
      ),
    ).toEqual({ title: "Edit a file", exact });
  },
);

test.each(["/work", undefined])("two files with the same name stay distinct (%s)", (folder) => {
  const approval: ConversationApproval = {
    id: "edit",
    askedAt: 1,
    title: "Write notes",
    toolKind: "edit",
    options: [],
    diffs: [
      { path: "/work/earth/planets.md", before: null, after: "Earth" },
      { path: "/work/mars/planets.md", before: null, after: "Mars" },
    ],
  };
  expect(askedWhat(approval, undefined, undefined, folder)).toEqual({
    title: "Edit 2 files",
    exact: "/work/earth/planets.md\n/work/mars/planets.md",
  });
});

test("reaching outside the folder names the folder and where, as the step it is for does it", () => {
  const request = opencodeApproval(
    {
      sessionID: "ses",
      id: "per",
      action: "external_directory",
      resources: ["/tmp/lookdemo/src/*"],
    },
    "c",
    [],
    "/home/sam/lookdemo",
  );
  const what = askedWhat(held(request), step({ toolKind: "read" }));
  expect(what).toEqual({
    title: "Read outside",
    outside: { name: "lookdemo", path: "/home/sam/lookdemo" },
    exact: "/tmp/lookdemo/src/*",
  });
  expect(askedWhat(held(request), step({ toolKind: "execute" })).title).toBe(
    "Run a command outside",
  );
});

test("a quark's operation is asked by its quark's and its own titles, through Matter's quark call as directly", () => {
  const tool = operationTool("terminal", "propose");
  const quarkTools = (name: string) =>
    name === tool ? { title: "Propose a command", quark: "Terminal", icon: undefined } : undefined;
  // OpenCode's request names only Matter's quark call; its step has the input.
  const viaCall = opencodeApproval(
    {
      sessionID: "ses",
      id: "per",
      action: `${MATTER_SERVER}_${MATTER_TOOLS.quarkCall}`,
      resources: [],
    },
    "c",
    [MATTER_SERVER],
    "/work",
  );
  const called = step({
    mcp: { server: MATTER_SERVER, tool: MATTER_TOOLS.quarkCall },
    input: JSON.stringify({ quark: "terminal", operation: "propose" }),
  });
  const expected = { title: "Use Terminal", named: "Propose a command", tool };
  expect(askedWhat(held(viaCall), called, quarkTools)).toEqual(expected);
  const direct: ConversationApproval = {
    id: "d",
    askedAt: 1,
    title: tool,
    mcp: { server: MATTER_SERVER, tool },
    options: [],
  };
  expect(askedWhat(direct, undefined, quarkTools)).toEqual(expected);
  // Another server's tool, by the server's name.
  expect(
    askedWhat(
      {
        id: "s",
        askedAt: 1,
        title: "x",
        mcp: { server: "github", tool: "create_issue" },
        options: [],
      },
      undefined,
    ).title,
  ).toBe("Use github");
});

test("each engine's choices: allowing once and its first decline as the buttons, the rest in the menu", () => {
  // Claude offers what it would remember for the session: this conversation.
  expect(
    drawn(
      claudeApproval(
        {
          requestId: "r",
          toolUseID: "t",
          suggestions: [
            {
              type: "addRules",
              rules: [{ toolName: "Bash", ruleContent: "pnpm test" }],
              behavior: "allow",
              destination: "session",
            },
          ],
        },
        "Bash",
        { command: "pnpm test" },
        "/work",
      ),
    ),
  ).toEqual({ allow: "Allow once", decline: "Decline", more: ["Allow for this conversation"] });
  // Codex lists its decisions: here its only decline also stops the turn, and says so.
  const { table, stopped } = replay(
    "ask",
    (line) => line.method === "item/commandExecution/requestApproval",
  );
  const asked = codexAsked(stopped?.method ?? "", stopped?.params, "1", table);
  if (asked?.kind !== "approval") throw new Error("Codex asked no approval");
  expect(drawn(asked.card)).toEqual({
    allow: "Allow once",
    decline: "Decline and stop",
    more: ["Always allow this command"],
  });
  const change = replay("work", (line) => line.method === "item/fileChange/requestApproval");
  const changed = codexAsked(
    change.stopped?.method ?? "",
    change.stopped?.params,
    "0",
    change.table,
  );
  if (changed?.kind !== "approval") throw new Error("Codex asked no approval");
  expect(drawn(changed.card)).toEqual({
    allow: "Allow once",
    decline: "Decline",
    more: ["Allow for this conversation", "Decline and stop"],
  });
  // OpenCode's "always" outlives the conversation: it offers once alone.
  expect(
    drawn(
      opencodeApproval(
        { sessionID: "ses", id: "per", action: "shell", resources: ["ls"] },
        undefined,
        [],
        "/work",
      ),
    ),
  ).toEqual({ allow: "Allow", decline: "Decline", more: [] });
});

test("a quark's call its quark described is asked as that line, whose tool and which beside it", () => {
  const tool = operationTool("terminal", "propose");
  const quarkTools = (name: string) =>
    name === tool ? { title: "Propose a command", quark: "Terminal", icon: undefined } : undefined;
  const direct: ConversationApproval = {
    id: "d",
    askedAt: 1,
    title: tool,
    mcp: { server: MATTER_SERVER, tool },
    options: [],
    described: "Run npm test in api",
  };
  expect(askedWhat(direct, undefined, quarkTools)).toEqual({
    title: "Run npm test in api",
    aside: "Terminal · Propose a command",
    tool,
  });
});
