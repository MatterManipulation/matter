import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { failureOf } from "../src/sdk/errors.ts";
import { PermissionOff } from "../src/sdk/failures.ts";
import { codedResult } from "../src/sdk/mcp-results.ts";
import { defineService, wireOf } from "../src/sdk/service.ts";
import { runQuark } from "../src/testing/index.ts";
import { tempFolder } from "./temp-folder.ts";

const Tools = defineService("tools", {
  greet: {
    input: { name: Schema.String },
    output: Schema.String,
    tool: { title: "Greet", description: "Greets.", read: true },
  },
  finish: { tool: { title: "Finish", description: "Finishes.", read: true } },
  empty: {
    output: Schema.Null,
    tool: { title: "Empty", description: "Answers nothing.", read: true },
  },
  send: {
    output: Schema.String,
    permission: "send",
    tool: { title: "Send", description: "Sends.", outside: true },
  },
});
it.live(
  "an agent calls a service tool through MCP, with permission enforced before its handler",
  () =>
    Effect.gen(function* () {
      const folder = yield* Effect.promise(async () => {
        const folder = join(await tempFolder("quark-tools"), "tooled");
        await mkdir(join(folder, "src"), { recursive: true });
        await writeFile(
          join(folder, "quark.json"),
          JSON.stringify({
            id: "tooled",
            title: "Tooled",
            version: "1",
            kit: "2026.11.30.05",
            description: "Tools.",
            permissions: [{ id: "send", title: "Send" }],
          }),
        );
        await writeFile(
          join(folder, "src/index.ts"),
          `import { defineService } from "@matter/sdk";
import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
const Tools = defineService("tools", {
 greet: {input: {name: Schema.String}, output: Schema.String, tool: {title: "Greet", description: "Greets.", read: true}},
 finish: {tool: {title: "Finish", description: "Finishes.", read: true}},
 empty: {output: Schema.Null, tool: {title: "Empty", description: "Answers nothing.", read: true}},
 send: {output: Schema.String, permission: "send", tool: {title: "Send", description: "Sends.", outside: true}},
});
export default defineQuark({services: [Tools], start: Effect.succeed([implement(Tools, {
 finish: () => Effect.void, empty: () => Effect.succeed(null),
 greet: ({name}) => Effect.succeed("Hello " + name), send: () => Effect.succeed("sent"),
})])});`,
        );
        return folder;
      });
      const quark = yield* runQuark({ folder });
      expect(yield* quark.agent.call(Tools.greet, { name: "Ada" })).toBe("Hello Ada");
      expect(yield* Effect.flip(quark.agent.call(Tools.send))).toMatchObject({
        _tag: "PERMISSION_OFF",
      });
      // Void becomes null on the JSON wire, as an explicit null does.
      expect(yield* wireOf(Tools.finish).output.encode(undefined)).toBeNull();
      expect((yield* quark.agent.mcp("matter_tooled_finish")).content).toEqual([
        { type: "text", text: "Done." },
      ]);
      expect((yield* quark.agent.mcp("matter_tooled_empty")).content).toEqual([
        { type: "text", text: "Done." },
      ]);
      expect(yield* quark.agent.call(Tools.finish)).toBeUndefined();
      expect(yield* quark.agent.call(Tools.empty)).toBeNull();
      yield* quark.permit("send", true);
      expect(yield* quark.agent.call(Tools.send)).toBe("sent");
    }),
);

/** The quark below's gated method, as its window calls it. */
const MailSend = defineService("mail", {
  send: {
    output: Schema.String,
    permission: "deliver-mail",
    tool: { title: "Send", description: "Sends.", outside: true },
  },
});

it.live(
  "PERMISSION_OFF tells an agent the allowed action's title and Settings → Allowed actions, never its ID or the quark's settings",
  () =>
    Effect.gen(function* () {
      const folder = yield* Effect.promise(async () => {
        const folder = join(await tempFolder("quark-tools-off"), "mailer");
        await mkdir(join(folder, "src"), { recursive: true });
        await writeFile(
          join(folder, "quark.json"),
          JSON.stringify({
            id: "mailer",
            title: "Mailer",
            version: "1",
            kit: "2026.11.30.05",
            description: "Sends mail.",
            permissions: [{ id: "deliver-mail", title: "Send messages" }],
          }),
        );
        await writeFile(
          join(folder, "src/index.ts"),
          `import { PermissionOff, defineService } from "@matter/sdk";
import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
const Mail = defineService("mail", {
  send: { output: Schema.String, permission: "deliver-mail", tool: { title: "Send", description: "Sends.", outside: true } },
  guarded: { output: Schema.String, tool: { title: "Guarded", description: "Checks permission in handler.", outside: true } },
  undeclared: { output: Schema.String, tool: { title: "Undeclared", description: "Raises PermissionOff with an undeclared permission.", outside: true } },
});
export default defineQuark({
  services: [Mail],
  start: Effect.succeed([implement(Mail, {
    send: () => Effect.succeed("sent"),
    guarded: () => Effect.fail(new PermissionOff({ permission: "deliver-mail" })),
    undeclared: () => Effect.fail(new PermissionOff({ permission: "never-declared" })),
  })]),
});`,
        );
        return folder;
      });
      const quark = yield* runQuark({ folder });
      const checkOff = (raw: string) => {
        const body = JSON.parse(raw) as {
          ok: boolean;
          code: string;
          message: string;
          guidance: string;
        };
        expect(body.ok).toBe(false);
        expect(body.code).toBe("PERMISSION_OFF");
        expect(body.message).toContain("Send messages");
        expect(body.guidance).toContain("allowed action");
        expect(body.guidance).toContain("Settings → Allowed actions");
        expect(raw).not.toContain("deliver-mail");
        expect(raw.toLowerCase()).not.toContain("quark's settings");
      };
      // Host gate refusal before the handler runs, where no card asks: the
      // quark's own window's call.
      const gated = codedResult(yield* Effect.flip(quark.call(MailSend.send)));
      if (!gated) throw new Error("The window's refusal is coded");
      checkOff((gated.content[0] as { text: string }).text);
      // An agent's call of the undecided action meets Matter's card first:
      // closed unanswered, it names the action by its title, never its ID.
      const asked = yield* quark.agent.mcp("matter_mailer_send");
      const askedText = (asked.content[0] as { text: string }).text;
      expect(JSON.parse(askedText)).toMatchObject({ ok: false, code: "PERMISSION_OFF" });
      expect(askedText).toContain("Send messages");
      expect(askedText).not.toContain("deliver-mail");
      // Handler raising PermissionOff({ permission }) directly.
      const raised = yield* quark.agent.mcp("matter_mailer_guarded");
      checkOff((raised.content[0] as { text: string }).text);
      // Handler raising PermissionOff with an undeclared permission keeps its own failure untouched.
      const undeclared = yield* quark.agent.mcp("matter_mailer_undeclared");
      const undeclaredBody = JSON.parse((undeclared.content[0] as { text: string }).text) as {
        ok: boolean;
        code: string;
        message: string;
        permission?: string;
      };
      expect(undeclaredBody.ok).toBe(false);
      expect(undeclaredBody.code).toBe("PERMISSION_OFF");
      expect(undeclaredBody.message).toBe("This allowed action is off for the quark.");
      expect(undeclaredBody.message).not.toContain("never-declared");
      expect(undeclaredBody.permission).toBe("never-declared");
      // Standalone PermissionOff also never names the raw ID or "the quark's settings".
      const standalone = failureOf(new PermissionOff({ permission: "deliver-mail" }));
      expect(standalone.message).toContain("allowed action");
      expect(standalone.guidance).toContain("Settings → Allowed actions");
      expect(standalone.guidance?.toLowerCase()).not.toContain("quark's settings");
      expect(standalone.agentGuidance).toContain("allowed action");
      expect(standalone.agentGuidance).toContain("Settings → Allowed actions");
      expect(standalone.agentGuidance).not.toContain("deliver-mail");
      expect(standalone.agentGuidance?.toLowerCase()).not.toContain("quark's settings");
      const coded = codedResult(new PermissionOff({ permission: "deliver-mail" }));
      expect(coded).toBeDefined();
      if (!coded) return;
      const envelope = JSON.parse((coded.content[0] as { text: string }).text) as {
        message: string;
        guidance: string;
      };
      expect(envelope.message).toContain("allowed action");
      expect(envelope.guidance).toContain("allowed action");
      expect(envelope.guidance).toContain("Settings → Allowed actions");
      expect(envelope.guidance).not.toContain("deliver-mail");
      expect(envelope.guidance.toLowerCase()).not.toContain("quark's settings");
    }),
);
