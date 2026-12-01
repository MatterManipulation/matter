import { describe, expect, test } from "vitest";
import { type Asked, askedOf } from "../src/agent/drivers/codex-requests.ts";
import { MATTER_SERVER } from "../src/sdk/matter-names.ts";

import { replay } from "./codex-replay.ts";

function card<K extends "approval" | "question">(asked: Asked | undefined, kind: K) {
  if (asked?.kind !== kind) throw new Error(`Expected a ${kind}, got ${asked?.kind}`);
  return asked as Extract<Asked, { kind: K }>;
}

describe("Codex's requests as Matter's cards", () => {
  test("a command approval offers the engine's own decisions and carries the chosen one back", () => {
    const { table, stopped } = replay(
      "ask",
      (line) => line.method === "item/commandExecution/requestApproval",
    );
    const asked = card(askedOf(stopped?.method ?? "", stopped?.params, "1", table), "approval");
    // Named as its step is, Codex's parse of it; whole, its shell included, as its input.
    expect(asked.card).toMatchObject({
      id: "1",
      title: "touch b.txt",
      toolKind: "execute",
      input: "/bin/zsh -lc 'touch b.txt'",
    });
    expect(asked.card.options.map((option) => option.kind)).toEqual([
      "allow_once",
      "allow_always",
      "reject_once",
    ]);
    // A button stays short: the command it allows reads in the card.
    expect(asked.card.options[1]?.name).toBe("Always allow this command");
    const [once, rule, stop] = asked.card.options;
    expect(asked.reply({ option: once?.id ?? "" })).toEqual({ decision: "accept" });
    expect(asked.reply({ option: rule?.id ?? "" })).toEqual({
      decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["touch", "b.txt"] } },
    });
    expect(asked.reply({ option: stop?.id ?? "" })).toEqual({ decision: "cancel" });
    expect(asked.reply({ cancelled: true })).toEqual({ decision: "cancel" });
    expect(() => asked.reply({ option: "9" })).toThrow();
  });

  test("a file change approval shows the change it asks to make", () => {
    const { table, stopped } = replay(
      "work",
      (line) => line.method === "item/fileChange/requestApproval",
    );
    const asked = card(askedOf(stopped?.method ?? "", stopped?.params, "0", table), "approval");
    expect(asked.card).toMatchObject({
      toolKind: "edit",
      diffs: [{ path: "/work/notes.txt", before: null, after: "one\ntwo\n" }],
    });
    const allow = asked.card.options.find((option) => option.kind === "allow_once");
    expect(asked.reply({ option: allow?.id ?? "" })).toEqual({ decision: "accept" });
  });

  test("a question's options are a choice that takes the person's own words, which go back as Codex's none-of-the-above and its note", () => {
    const { table, stopped } = replay(
      "ask",
      (line) => line.method === "item/tool/requestUserInput",
    );
    const asked = card(askedOf(stopped?.method ?? "", stopped?.params, "0", table), "question");
    expect(asked.card.kind).toBe("agent");
    // No words of the form's own: its one field carries the question.
    expect(asked.card.message).toBeUndefined();
    const [choice, ...more] = asked.card.fields;
    expect(more).toEqual([]);
    expect(choice).toMatchObject({ kind: "choice", required: true, own: true });
    expect(choice?.kind === "choice" && choice.options.map((option) => option.value)).toEqual([
      "Red",
      "Blue",
    ]);
    const key = choice?.key ?? "";
    expect(asked.reply({ action: "accept", content: { [key]: "Red" } })).toEqual({
      answers: { color: { answers: ["Red"] } },
    });
    expect(asked.reply({ action: "accept", content: { [key]: { own: "crimson" } } })).toEqual({
      answers: { color: { answers: ["None of the above", "user_note: crimson"] } },
    });
    // Who answered, when not the person, is a note beside the pick, never in it.
    const note =
      'The "Code" quark\'s agent "Fix" answered your question "Color?"; the person sees the answer. Go on with it.';
    expect(asked.reply({ action: "accept", content: { [key]: "Red" }, note })).toEqual({
      answers: { color: { answers: ["Red", `user_note: ${note}`] } },
    });
    // Declined: Codex reads only the answers, so the question's says the person's no.
    expect(asked.reply({ action: "decline" })).toEqual({
      answers: { color: { answers: ["user_note: The person declined to answer."] } },
    });
    expect(asked.reply({ action: "cancel" })).toEqual({ answers: {} });
  });

  test("a secret question's field is marked secret, and its answer goes back as typed", () => {
    const { table, root } = replay("answer", (line) => line.method === "item/started");
    const asked = card(
      askedOf(
        "item/tool/requestUserInput",
        {
          threadId: root,
          turnId: "01a17943-e7e0-7f32-bb36-ecb50c034364",
          itemId: "call_1",
          isBlocking: true,
          autoResolutionMs: null,
          questions: [
            {
              id: "token",
              header: "Token",
              question: "Your API token?",
              isOther: false,
              isSecret: true,
              options: null,
            },
          ],
        },
        "3",
        table,
      ),
      "question",
    );
    expect(asked.card.fields).toEqual([
      {
        key: "q0",
        title: "Token",
        description: "Your API token?",
        required: true,
        kind: "text",
        secret: true,
      },
    ]);
    expect(asked.reply({ action: "accept", content: { q0: "s3cret" } })).toEqual({
      answers: { token: { answers: ["s3cret"] } },
    });
  });

  test("a secret question with options keeps its secrecy, for a pick and for the person's own words", () => {
    const { table, root } = replay("answer", (line) => line.method === "item/started");
    const asked = card(
      askedOf(
        "item/tool/requestUserInput",
        {
          threadId: root,
          turnId: "01a17943-e7e0-7f32-bb36-ecb50c034364",
          itemId: "call_1",
          isBlocking: true,
          autoResolutionMs: null,
          questions: [
            {
              id: "vault",
              header: "Vault",
              question: "Which vault holds the key?",
              isOther: true,
              isSecret: true,
              options: [{ label: "Work", description: "" }],
            },
          ],
        },
        "3",
        table,
      ),
      "question",
    );
    expect(asked.card.fields).toMatchObject([{ kind: "choice", own: true, secret: true }]);
  });

  test("a permission asked in parts names each part, and an allow grants them all as asked", () => {
    const { table, root } = replay("answer", (line) => line.method === "item/started");
    const asked = card(
      askedOf(
        "item/permissions/requestApproval",
        {
          threadId: root,
          turnId: "01a17943-e7e0-7f32-bb36-ecb50c034364",
          itemId: "call_2",
          environmentId: null,
          cwd: "/work",
          reason: null,
          permissions: {
            network: { enabled: true },
            fileSystem: { read: ["/data"], write: ["/work/out", "/tmp/x"] },
          },
        },
        "4",
        table,
      ),
      "approval",
    );
    expect(asked.card.input?.split("\n")).toEqual([
      "Network access",
      "Read /data",
      "Write /work/out",
      "Write /tmp/x",
    ]);
    expect(asked.reply({ option: "turn" })).toEqual({
      permissions: {
        network: { enabled: true },
        fileSystem: { read: ["/data"], write: ["/work/out", "/tmp/x"] },
      },
      scope: "turn",
    });
    expect(asked.reply({ option: "deny" })).toEqual({ permissions: {}, scope: "turn" });
  });

  test("an MCP tool call to approve offers the rules it may be remembered under", () => {
    const { table, root } = replay("answer", (line) => line.method === "item/started");
    const asked = card(
      askedOf(
        "mcpServer/elicitation/request",
        {
          threadId: root,
          turnId: "01a17943-e7e0-7f32-bb36-ecb50c034364",
          serverName: "github",
          mode: "form",
          message: "Allow github to run create_issue?",
          requestedSchema: { type: "object", properties: {} },
          _meta: { codex_approval_kind: "mcp_tool_call", persist: ["session"] },
        },
        "5",
        table,
      ),
      "approval",
    );
    expect(asked.card.options.map((option) => option.kind)).toEqual([
      "allow_once",
      "allow_always",
      "reject_once",
    ]);
    const session = asked.card.options[1]?.id ?? "";
    expect(asked.reply({ option: session })).toEqual({
      action: "accept",
      content: null,
      _meta: { persist: "session" },
    });
    expect(asked.reply({ cancelled: true })).toEqual({
      action: "cancel",
      content: null,
      _meta: null,
    });
  });

  test("a call of one of Matter's tools is asked about by its title and input, and allowed only once: no rule in the person's Codex setup ends a way of working's asking", () => {
    const { table, root } = replay("answer", (line) => line.method === "item/started");
    const asked = card(
      askedOf(
        "mcpServer/elicitation/request",
        {
          threadId: root,
          turnId: "01a17943-e7e0-7f32-bb36-ecb50c034364",
          serverName: MATTER_SERVER,
          mode: "form",
          message: 'Allow the matter MCP server to run tool "matter_html_render"?',
          requestedSchema: { type: "object", properties: {} },
          _meta: {
            codex_approval_kind: "mcp_tool_call",
            persist: ["session", "always"],
            tool_name: "matter_html_render",
            tool_title: "Show a page",
            tool_params: { html: "<p>x</p>" },
            tool_params_display: [{ name: "html", value: "<p>x</p>", display_name: "html" }],
          },
        },
        "5",
        table,
      ),
      "approval",
    );
    expect(asked.card).toMatchObject({
      title: "Show a page",
      input: JSON.stringify({ html: "<p>x</p>" }, null, 2),
      server: MATTER_SERVER,
      mcp: { server: MATTER_SERVER, tool: "matter_html_render" },
    });
    expect(asked.card.options.map((option) => option.name)).toEqual(["Allow once", "Decline"]);
    expect(asked.reply({ option: "once" })).toEqual({
      action: "accept",
      content: null,
      _meta: null,
    });
  });

  test("an MCP server's form is a question, and a link to open is declined at once", () => {
    const { table, root } = replay("answer", (line) => line.method === "item/started");
    const request = (extra: object) =>
      askedOf(
        "mcpServer/elicitation/request",
        { threadId: root, turnId: null, serverName: "s", _meta: null, ...extra },
        "6",
        table,
      );
    const asked = card(
      request({
        mode: "form",
        message: "Which region?",
        requestedSchema: {
          type: "object",
          properties: { region: { type: "string", enum: ["eu", "us"] } },
          required: ["region"],
        },
      }),
      "question",
    );
    expect(asked.card.fields).toMatchObject([{ key: "region", kind: "choice", required: true }]);
    expect(asked.reply({ action: "accept", content: { region: "eu" } })).toEqual({
      action: "accept",
      content: { region: "eu" },
      _meta: null,
    });
    expect(
      request({ mode: "url", message: "Sign in", url: "https://example.com", elicitationId: "e" }),
    ).toMatchObject({
      kind: "answered",
      answer: { action: "decline" },
    });
  });

  test("a request names the MCP server asking, which Matter's policy reads, and a command is shown as itself", () => {
    const { table, root } = replay("answer", (line) => line.method === "item/started");
    const turnId = "01a17943-e7e0-7f32-bb36-ecb50c034364";
    const toolCall = {
      threadId: root,
      turnId,
      serverName: "github",
      mode: "form",
      message: "Allow the tool?",
      requestedSchema: { type: "object", properties: {} },
      _meta: { codex_approval_kind: "mcp_tool_call" },
    };
    expect(askedOf("mcpServer/elicitation/request", toolCall, "7", table)).toMatchObject({
      kind: "approval",
      card: { server: "github" },
    });
    const form = {
      ...toolCall,
      _meta: null,
      requestedSchema: { type: "object", properties: { name: { type: "string" } } },
    };
    expect(askedOf("mcpServer/elicitation/request", form, "8", table)).toMatchObject({
      kind: "question",
      card: { server: "github" },
    });
    // What the person allows is the command, whatever reason Codex gives.
    const command = {
      threadId: root,
      turnId,
      itemId: "exec-2",
      command: "touch b.txt",
      commandActions: [],
      reason: "Tidy the workspace",
    };
    expect(askedOf("item/commandExecution/requestApproval", command, "9", table)).toMatchObject({
      kind: "approval",
      card: { title: "touch b.txt" },
    });
  });

  test("a request for a turn that has ended is answered at once", () => {
    const { table, stopped } = replay(
      "ask",
      (line) => line.method === "item/tool/requestUserInput",
    );
    const params = stopped?.params;
    table.take("turn/completed", {
      threadId: params?.threadId,
      turn: { id: params?.turnId, status: "completed", error: null },
    });
    expect(askedOf("item/tool/requestUserInput", params, "0", table)).toMatchObject({
      kind: "answered",
      answer: { answers: {} },
    });
  });
});
