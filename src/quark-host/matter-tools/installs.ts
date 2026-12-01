import { isAbsolute } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ON_FIELD, onComputerField } from "../../agent/subagents.ts";
import { DISK_PATH } from "../../sdk/disk.ts";
import { QUARK_LIMITS } from "../../sdk/limits.ts";
import {
  MARKETPLACE_ADD_MS,
  MARKETPLACE_READ_MS,
  MARKETPLACE_REMOVE_MS,
  type MarketplaceReply,
} from "../../sdk/marketplace-requests.ts";
import {
  marketplaceAddInputSchema,
  marketplaceRemoveInputSchema,
  marketplaceReplySchema,
  marketplacesInputSchema,
} from "../../sdk/marketplace-requests-schema.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { jsonContent } from "../../sdk/mcp-results.ts";
import {
  QUARK_INSTALL_MS,
  QUARK_REMOVE_MS,
  type QuarkInstallRequest,
  quarkInstallFolderInputSchema,
  quarkInstallInputSchema,
  quarkInstallReplySchema,
  quarkRemoveInputSchema,
  quarkRemoveReplySchema,
  quarkRestartInputSchema,
  quarkRestartReplySchema,
  quarkSwitchInputSchema,
  quarkSwitchReplySchema,
} from "../../sdk/quark-installs.ts";
import type { Caller } from "../callers.ts";
import { MainRequests, type PortFailure } from "../ports.ts";
import {
  answeredMain,
  answeredOtherwise,
  askMain,
  asTask,
  type MainSilent,
  refusedContent,
} from "./main-requests.ts";
import { type McpRequest, matterTool, type ToolKit } from "./table.ts";
import { computerNamed, installThere } from "./there.ts";

const quarkInstallInput = Schema.Struct({
  ...quarkInstallInputSchema.fields,
  [ON_FIELD]: onComputerField,
});

/** Local installs check the path on this system; with `on`, the path is on
 * that computer (either POSIX or Windows), checked again there. */
const quarkInstallFolderInput = Schema.Struct({
  folder: Schema.String.check(Schema.isMinCodePoints(1))
    .check(
      Schema.makeFilter((value) => isAbsolute(value) || DISK_PATH.test(value), {
        message: "must be an absolute path",
      }),
    )
    .annotate({
      description: "Absolute source folder path.",
    }),
  replace: quarkInstallFolderInputSchema.fields.replace,
  upstream: quarkInstallFolderInputSchema.fields.upstream,
  [ON_FIELD]: onComputerField,
}).check(
  Schema.makeFilter(({ folder, on }) => on !== undefined || isAbsolute(folder), {
    message: "folder: must be an absolute path",
  }),
  Schema.makeFilter(({ upstream, replace }) => upstream === undefined || !replace, {
    message: "upstream goes with a changed quark's own folder, without replace",
  }),
);

/** How long writing a quark's source may take: a download at most. */
const QUARK_SOURCE_MS = 180_000;
const quarkInput = Schema.Struct({
  quark: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "The quark's id.",
  }),
});

/** How an agent reaches a quark it just installed or updated, by whether
 * its engine lists Matter's tools again once they move, or on another computer. */
export const reachNew = (follows: boolean, on?: string) =>
  on !== undefined
    ? `Call them with ${MATTER_TOOLS.quarkCall} and on ${JSON.stringify(on)}.`
    : follows
      ? `Your tools list them from your next turn; until then, call them with ${MATTER_TOOLS.quarkCall}.`
      : `Call them with ${MATTER_TOOLS.quarkCall} until your tools list them.`;

/** How long starting a failed quark again may take: its start's own deadline, twice. */
const QUARK_RESTART_MS = 60_000;

/** The installation whose agent calls, for a card that names it: an agent
 * of a quark's, or a helper one of them started. */
const agentOf = (caller: Caller): { agentOf?: string } => {
  if (caller.kind !== "agent") return {};
  const { conversation } = caller;
  const asking = conversation.kind === "helper" ? conversation.parent : conversation;
  return asking.kind === "quark" ? { agentOf: asking.installation } : {};
};

/** Both sources install through main's one owner and return the tools' reach. */
const installQuark = (
  tool: string,
  input: QuarkInstallRequest,
  request: McpRequest,
  kit: ToolKit,
) =>
  asTask(tool, QUARK_INSTALL_MS, quarkInstallReplySchema)(
    request,
    kit,
    (main, context) => main.install(input, context),
    ({ quark }) =>
      jsonContent(
        quark.running && quark.tools.length && quark.guidance === undefined
          ? {
              ...quark,
              reach:
                request.caller.kind === "computer"
                  ? `Call them with ${MATTER_TOOLS.quarkCall} and on naming this computer.`
                  : reachNew(request.follows === true),
            }
          : quark,
      ),
  );

/** A request of main's that never waits for the person: its reply, as the agent reads it. */
const marketplaceRead = (
  kit: ToolKit,
  request: Parameters<MainRequests["Service"]["marketplace"]>[0],
) =>
  askMain(kit, MARKETPLACE_ADD_MS, marketplaceReplySchema, (main, context) =>
    main.marketplace(request, context),
  );

/** How much of a README a quark's page shows an agent: room in its context
 * for the rest of the conversation. */
const README_SHOWN_BYTES = 32_768;

/** A quark's page as an agent reads it: its README as the text, then each
 * screenshot as an image, from the data URLs Matter's own read made, within
 * the bound every answer meets: a README past `README_SHOWN_BYTES` is cut,
 * and screenshots stop where they would pass the call's whole bound, each
 * cut said at the text's end. */
export const pageContent = ({ readme, screenshots }: { readme?: string; screenshots: string[] }) =>
  Effect.gen(function* () {
    const notes: string[] = [];
    let text = readme ?? "This quark has no README.";
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > README_SHOWN_BYTES) {
      // Cut at a character's start, never inside one.
      text = Buffer.from(text, "utf8")
        .subarray(0, README_SHOWN_BYTES)
        .toString("utf8")
        .replace(/\uFFFD$/, "");
      notes.push(
        `The README goes on for ${Math.ceil((bytes - Buffer.byteLength(text, "utf8")) / 1024)} KB more.`,
      );
    }
    const images = [];
    let room = QUARK_LIMITS.resultBytes - README_SHOWN_BYTES - 4_096;
    for (const url of screenshots) {
      const [, mimeType, data] = /^data:([^;,]+);base64,(.*)$/s.exec(url) ?? [];
      if (!mimeType || data === undefined)
        return yield* answeredOtherwise("A screenshot isn't a base64 data URL");
      if (images.length === QUARK_LIMITS.images || data.length > room) break;
      room -= data.length;
      images.push({ type: "image" as const, mimeType, data });
    }
    if (images.length < screenshots.length)
      notes.push(
        `${screenshots.length - images.length} of its ${screenshots.length} screenshots aren't attached: they would pass what one answer holds.`,
      );
    return {
      content: [
        { type: "text" as const, text: notes.length ? `${text}\n\n(${notes.join(" ")})` : text },
        ...images,
      ],
    };
  });

/** What an agent's read of the marketplaces fails with. */
type ReadFailure = PortFailure | MainSilent | Schema.SchemaError;

/** Matter's tools that install, update and remove quarks, write their
 * sources, and read and change the marketplaces. */
export const installTools = {
  [MATTER_TOOLS.marketplaces]: matterTool<ReadFailure>()({
    description: `Find a quark to install: marketplaces and quarks a page at a time, or one quark's README, screenshots and allowed actions. Refresh reads its marketplace again, as after publishing.`,
    input: marketplacesInputSchema,
    annotations: { readOnlyHint: true, openWorldHint: true },
    deadlineMs: MARKETPLACE_READ_MS,
    run: ({ quark, ...input }, _request, kit) =>
      Effect.gen(function* () {
        if (quark) {
          const reply: MarketplaceReply = yield* marketplaceRead(kit, {
            action: "page",
            source: quark,
            ...(input.refresh ? { refresh: true } : {}),
          });
          if (!reply.ok) return refusedContent(reply);
          if (!("screenshots" in reply))
            return yield* answeredOtherwise("Matter answered a page with something else");
          return yield* pageContent(reply);
        }
        return answeredMain(yield* marketplaceRead(kit, { action: "list", ...input }));
      }),
  }),
  // It waits for the person, so it answers with a task once it does.
  [MATTER_TOOLS.marketplaceAdd]: matterTool<never>()({
    description:
      "Ask the person to add a marketplace, a Git repository of quarks, by its URL and optional branch; it is listed and read once they accept in Matter. Answers with a task while they decide; its result is `{ added }` with the URL.",
    input: marketplaceAddInputSchema,
    // Checked: `AgentMarketplaces.add` (src/server/agent-marketplaces.ts)
    // adds only after `personDecides` returns no refusal.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    deadlineMs: MARKETPLACE_ADD_MS,
    run: (input, request, kit) =>
      asTask(MATTER_TOOLS.marketplaceAdd, MARKETPLACE_ADD_MS, marketplaceReplySchema)(
        request,
        kit,
        (main, context) => main.marketplace({ action: "add", ...input }, context),
      ),
  }),
  // It waits for the person, so it answers with a task once it does.
  [MATTER_TOOLS.marketplaceRemove]: matterTool<never>()({
    description:
      "Ask the person to remove a marketplace they added; Matter's own stays, and its quarks stay installed. Answers with a task while they decide; its result is `{ removed }` with the URL.",
    input: marketplaceRemoveInputSchema,
    // Checked: `AgentMarketplaces.remove` refuses Matter's own or an unknown
    // marketplace unasked, and removes only after `personDecides`.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    deadlineMs: MARKETPLACE_REMOVE_MS,
    run: (input, request, kit) =>
      asTask(MATTER_TOOLS.marketplaceRemove, MARKETPLACE_REMOVE_MS, marketplaceReplySchema)(
        request,
        kit,
        (main, context) => main.marketplace({ action: "remove", ...input }, context),
      ),
  }),
  [MATTER_TOOLS.quarkInstall]: matterTool<PortFailure>()({
    description:
      "Install a Git source after the person's review. Its task names files to read; installing packages runs code.",
    input: quarkInstallInput,
    // `AgentInstalls.readied` always puts a Git source's review to the person.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    deadlineMs: QUARK_INSTALL_MS,
    run: ({ on, replace, ...git }, request, kit) =>
      Effect.gen(function* () {
        const computer = yield* computerNamed(on);
        if (computer)
          return yield* installThere(
            computer,
            MATTER_TOOLS.quarkInstall,
            { ...git, ...(replace === undefined ? {} : { replace }) },
            request.caller,
          );
        return yield* installQuark(
          MATTER_TOOLS.quarkInstall,
          { git, replace: replace === true },
          request,
          kit,
        );
      }),
  }),
  [MATTER_TOOLS.quarkInstallFolder]: matterTool<PortFailure>()({
    description:
      "Build and install a quark folder (a path on that computer; nothing copied). Answers with a task.",
    input: quarkInstallFolderInput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    deadlineMs: QUARK_INSTALL_MS,
    run: ({ on, replace, ...input }, request, kit) =>
      Effect.gen(function* () {
        const computer = yield* computerNamed(on);
        if (computer)
          return yield* installThere(
            computer,
            MATTER_TOOLS.quarkInstallFolder,
            { ...input, ...(replace === undefined ? {} : { replace }) },
            request.caller,
          );
        return yield* installQuark(
          MATTER_TOOLS.quarkInstallFolder,
          { ...input, replace: replace === true },
          request,
          kit,
        );
      }),
  }),
  // It waits for the person, so it answers with a task once it does.
  [MATTER_TOOLS.quarkRemove]: matterTool<never>()({
    description:
      "Remove an installed quark once the person confirms, including its secrets, allowed actions and agents. Its data folder stays.",
    input: quarkRemoveInputSchema,
    // Checked: `src/server/agent-removals.ts` refuses an unknown quark or
    // one Matter ships unasked, and removes only after `personDecides`.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    deadlineMs: QUARK_REMOVE_MS,
    run: (input, request, kit) =>
      asTask(MATTER_TOOLS.quarkRemove, QUARK_REMOVE_MS, quarkRemoveReplySchema)(
        request,
        kit,
        (main, context) => main.remove(input, context),
      ),
  }),
  // It waits for the person, so it answers with a task once it does.
  [MATTER_TOOLS.quarkSwitch]: matterTool<never>()({
    description:
      "Turn an installed quark on or off once the person confirms. Off stops it, its agents and its tools.",
    input: quarkSwitchInputSchema,
    // Checked: `src/server/agent-quarks.ts` `agentQuarkSwitch` refuses an
    // unknown quark unasked, and turns it only after `personDecides`.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    deadlineMs: QUARK_REMOVE_MS,
    run: (input, request, kit) =>
      asTask(MATTER_TOOLS.quarkSwitch, QUARK_REMOVE_MS, quarkSwitchReplySchema)(
        request,
        kit,
        // Whose agent asks is the caller's, never the input's: its card says it stops too.
        (main, context) => main.switchQuark({ ...input, ...agentOf(request.caller) }, context),
      ),
  }),
  [MATTER_TOOLS.quarkRestart]: matterTool<PortFailure | MainSilent | Schema.SchemaError>()({
    description: `Start a failed quark again, as the person's Start again does; ${MATTER_TOOLS.quarks} says which failed and ${MATTER_TOOLS.quarks}({ quark }) why.`,
    input: quarkRestartInputSchema,
    // No card: it starts again what the person turned on and changes nothing they chose.
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    deadlineMs: QUARK_RESTART_MS,
    run: (input, _request, kit) =>
      Effect.map(
        askMain(kit, QUARK_RESTART_MS, quarkRestartReplySchema, (main) => main.restartQuark(input)),
        answeredMain,
      ),
  }),
  [MATTER_TOOLS.quarkSource]: matterTool<PortFailure>()({
    description: `Write an installed quark's exact source into the workshop's empty <id>/ folder, to change it. Install the changed folder using ${MATTER_TOOLS.quarkInstallFolder} with replace, which the person accepts (guide topic changing).`,
    input: quarkInput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    deadlineMs: QUARK_SOURCE_MS,
    run: ({ quark }) =>
      Effect.flatMap(MainRequests, (main) => Effect.map(main.source(quark), jsonContent)),
  }),
  [MATTER_TOOLS.quarkUpstream]: matterTool<PortFailure>()({
    description: `For a changed quark whose original has an update: writes the original as it was changed from and as updated, and which files each side changed. Bring the update in, then install with upstream (guide topic upstream).`,
    input: quarkInput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    deadlineMs: QUARK_SOURCE_MS,
    run: ({ quark }) =>
      Effect.flatMap(MainRequests, (main) => Effect.map(main.upstream(quark), jsonContent)),
  }),
};
