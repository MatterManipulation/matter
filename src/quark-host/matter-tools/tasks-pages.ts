import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { matterFailure } from "../../sdk/coded-error.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { imageContent, jsonContent } from "../../sdk/mcp-results.ts";
import { PAGE_HEIGHT_SEEN, PAGE_WIDTH } from "../../sdk/pages.ts";
import { pageInputSchema } from "../../sdk/pages-schema.ts";
import { MainRequests, type PortFailure } from "../ports.ts";
import {
  type TaskCancelled,
  type TaskEnded,
  type TaskInterrupted,
  Tasks,
  type UnknownTask,
} from "../tasks.ts";
import { matterTool } from "./table.ts";

const taskInput = Schema.Struct({
  task: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "Its ID, from the call that answered with it.",
  }),
});

/** An agent outside Matter has no conversation of Matter's to show a page in. */
class PageNoConversation extends matterFailure<PageNoConversation>()("PAGE_NO_CONVERSATION", {
  message: "Only an agent in Matter has a conversation to show a page in.",
  guidance: "Open this conversation in Matter to show a page.",
  agentGuidance: `Check it with ${MATTER_TOOLS.htmlPreview} instead.`,
}) {}
class PageEmpty extends matterFailure<PageEmpty>()("PAGE_EMPTY", {
  message: "The page draws nothing: its height is 0.",
  guidance: "Ask your agent to fix the empty page.",
  agentGuidance: `Put its content in the page's flow, not only in fixed or absolute boxes, and check it with ${MATTER_TOOLS.htmlPreview}.`,
}) {}

/** Matter's tools for an agent's own tasks, and for the pages it draws. */
export const taskAndPageTools = {
  [MATTER_TOOLS.task]: matterTool<UnknownTask | TaskCancelled | TaskInterrupted>()({
    description:
      "How a task of yours stands: `running`, or `waiting` for the person; once ended, its call's own result or failure, exactly.",
    input: taskInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ task }, { caller }) => Effect.flatMap(Tasks, (tasks) => tasks.status(task, caller)),
  }),
  [MATTER_TOOLS.taskCancel]: matterTool<UnknownTask | TaskEnded>()({
    description:
      "Cancel a task of yours that hasn't ended; one waiting for the person leaves what they're asked.",
    input: taskInput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    run: ({ task }, { caller }) => Effect.flatMap(Tasks, (tasks) => tasks.cancel(task, caller)),
  }),
  [MATTER_TOOLS.htmlPreview]: matterTool<PortFailure>()({
    description: `Draw a page as ${MATTER_TOOLS.htmlRender} would show it, without showing it: answers its \`height\` in CSS pixels, its first \`console\` lines, errors included (\`more\` counts the rest), and a PNG of its first ${PAGE_HEIGHT_SEEN} px at ${PAGE_WIDTH} px wide.`,
    input: Schema.Struct({
      html: pageInputSchema.fields.html.annotate({
        description: `The page, as ${MATTER_TOOLS.htmlRender} takes it.`,
      }),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ html }) =>
      Effect.gen(function* () {
        const { png, ...drawn } = yield* (yield* MainRequests).drawPage(html, true);
        return {
          content: [
            ...jsonContent(drawn).content,
            ...(png ? imageContent(png, "image/png").content : []),
          ],
        };
      }),
  }),
  [MATTER_TOOLS.htmlRender]: matterTool<PageNoConversation | PageEmpty | PortFailure>()({
    description: `Show a page you wrote in your reply, for what reads better drawn than written: a chart, a table to sort, a small tool. Check it first with ${MATTER_TOOLS.htmlPreview}; don't announce or restate it.`,
    input: pageInputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    run: ({ html, title }, { caller }) =>
      Effect.gen(function* () {
        // Never another's: an agent outside Matter has no conversation of Matter's.
        if (caller.kind !== "agent") return yield* Effect.fail(new PageNoConversation());
        const main = yield* MainRequests;
        // The life that called: one made again under its key while the page draws doesn't get it.
        const { conversation } = caller;
        const { height } = yield* main.drawPage(html, false);
        if (height === 0) return yield* Effect.fail(new PageEmpty());
        yield* main.showPage(conversation, { html, height, ...(title ? { title } : {}) });
        return jsonContent({ shown: true, height });
      }),
  }),
};
