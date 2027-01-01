import { randomUUID } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ON_FIELD, onComputerField } from "../../agent/subagents.ts";
import { CARD_META, type OpenedWindow, openedWindow } from "../../sdk/cards.ts";
import { matterFailure } from "../../sdk/coded-error.ts";
import { MATTER_REQUESTER } from "../../sdk/confirmations.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { imageContent, jsonContent, textContent } from "../../sdk/mcp-results.ts";
import { noFields } from "../../sdk/no-fields.ts";
import { viewsOf } from "../../sdk/views.ts";
import { WEB_RECORDING_LIMITS } from "../../sdk/web.ts";
import {
  type AgentWindow,
  isMatterWindow,
  type MatterWindow,
  notAllowed,
  PLACEMENTS,
  unknownQuark,
  type WindowAction,
  type WindowReply,
  type WindowRequest,
} from "../../sdk/windows.ts";
import { type WindowAnswer, windowAnswer, windowReplySchema } from "../../sdk/windows-schema.ts";
import type { JsonCheck } from "../json-check.ts";
import { MainRequests, type PortFailure, Windows } from "../ports.ts";
import { viewsInShort } from "../view-shape.ts";
import { boundedAsk, type MainSilent, refusedContent } from "./main-requests.ts";
import { type McpRequest, matterTool, publishedState, type ToolKit } from "./table.ts";
import { computerNamed, screenshotThere } from "./there.ts";

/** The shell answers a window request in milliseconds; a screenshot takes longest. */
const WINDOW_REQUEST_MS = 20_000;

const openInput = Schema.Struct({
  quark: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "A quark id from matter_windows.",
  }),
  view: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1))).annotate({
    description: "One of its views; omit to bring its window forward as it is.",
  }),
  params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)).annotate({
    description: "In its view's shape: matter_windows has it in short, a refusal in full.",
  }),
  placement: Schema.optionalKey(Schema.Literals(PLACEMENTS)).annotate({
    description:
      "Where it goes, else the layout decides; mini: the one small window above all others.",
  }),
  window: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1))).annotate({
    description: "Its window's id, to move instead of opening one.",
  }),
  [ON_FIELD]: onComputerField,
});
const closeInput = Schema.Struct({
  id: Schema.String.check(Schema.isMinCodePoints(1)).annotate({ description: "A window id." }),
});
const windowReadInput = Schema.Struct({
  id: Schema.String.check(Schema.isMinCodePoints(1)).annotate({ description: "A window id." }),
});
const screenshotInput = Schema.Struct({
  id: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1))).annotate({
    description: "A window id; omit for all of Matter.",
  }),
  [ON_FIELD]: onComputerField,
});

const recordInput = Schema.Struct({
  id: Schema.String.check(Schema.isMinCodePoints(1)).annotate({ description: "A window id." }),
  action: Schema.Literals(["start", "stop"]).annotate({
    description: "stop answers its file, and what ended it if not your stop.",
  }),
});

/** One of Matter's own windows, which only the person opens or closes. */
class WindowNotAllowed extends matterFailure<WindowNotAllowed>()("WINDOW_NOT_ALLOWED", {
  fields: { window: Schema.String },
  unsent: ["window"],
  message: ({ window }) => notAllowed(window as MatterWindow).message,
}) {}
/** A quark on with no window: its tools are the way to it, and with none,
 * what it gives is in Settings (backgrounds, themes, settings pages). */
class NoWindow extends matterFailure<NoWindow>()("NO_WINDOW", {
  fields: { title: Schema.String, description: Schema.String, tools: Schema.Boolean },
  unsent: ["title", "description", "tools"],
  message: ({ title, tools }) =>
    tools ? `${title} has no window.` : `${title} has no window and no tools.`,
  agentGuidance: ({ tools }) => (tools ? "Use its tools instead." : "Use Settings for this quark."),
}) {}
/** No quark with a window is on under that ID: the ones that are, beside it. */
/** Its words are the window's own for it (`unknownQuark`, which the page
 * says too); `quarks`, the ones with a window. */
class NoQuarkWindow extends matterFailure<NoQuarkWindow>()("UNKNOWN_QUARK", {
  fields: { quark: Schema.String, quarks: Schema.Array(Schema.String) },
  unsent: ["quark"],
  message: "That quark has no window available.",
  agentGuidance: ({ quark }) => `${unknownQuark(quark).guidance}\n${unknownQuark(quark).message}`,
}) {}
/** Params given with no view named, for a quark with several: `views`, its views. */
class ViewNotNamed extends matterFailure<ViewNotNamed>()("UNKNOWN_VIEW", {
  fields: { title: Schema.String, views: Schema.Array(Schema.String) },
  unsent: ["title"],
  message: "The window needs to know which part to open.",
  agentGuidance: ({ title }) =>
    `Give view as well, one of views.\nName the ${title} view these params are for.`,
}) {}
class UnknownView extends matterFailure<UnknownView>()("UNKNOWN_VIEW", {
  fields: { title: Schema.String, view: Schema.String, views: Schema.Array(Schema.String) },
  unsent: ["title", "view"],
  message: ({ title }) => `${title} can't open that part of its window.`,
  agentGuidance: ({ title, view }) => `Use one of its views.\n${title} has no view ${view}.`,
}) {}
/** `params`: the view's parameter shape. */
class InvalidParams extends matterFailure<InvalidParams>()("INVALID_PARAMS", {
  fields: { view: Schema.String, problem: Schema.String, params: Schema.Json },
  unsent: ["view", "problem"],
  message: "The window couldn't open with those details.",
  guidance: "Ask your agent to check the request.",
  agentGuidance: ({ view, problem }) =>
    `Give the params in the view's shape, params here.\nThese params don't fit ${view}: ${problem}.`,
}) {}
type OpenRefused =
  | WindowNotAllowed
  | NoWindow
  | NoQuarkWindow
  | ViewNotNamed
  | UnknownView
  | InvalidParams;
/** How a request of the window's failed: main's failure, its silence, or a
 * reply of another shape. */
type WindowFailure = PortFailure | MainSilent | Schema.SchemaError;

/** The window's reply to `request`. */
const replyTo = (kit: ToolKit, request: WindowRequest) =>
  Effect.flatMap(Windows, (windows) =>
    boundedAsk({
      wheel: kit.wheel,
      ms: WINDOW_REQUEST_MS,
      silent: "Matter's window did not answer",
      reply: windowReplySchema,
    })(() => windows.request(request), {}),
  );

/** The window's answer to `request`: its reply, or the refusal it answered,
 * as the agent reads it. */
const asked = <Action extends WindowAction>(
  kit: ToolKit,
  action: Action,
  request: WindowRequest,
  answered: (answer: WindowAnswer<Action>) => CallToolResult,
) =>
  Effect.map(replyTo(kit, request), (reply: WindowReply) =>
    // A reply of another kind than the action's is a bug of Matter's: a defect.
    reply.ok ? answered(windowAnswer(action, reply)) : refusedContent(reply),
  );

/** Shows the window an agent of Matter's opened under its call, in the turn
 * `turn` the call was made in: none where no conversation of Matter's shows it. */
const showOpened = (request: McpRequest, turn: string | null, opened: OpenedWindow) =>
  Effect.gen(function* () {
    const { underCall } = yield* MainRequests;
    const { caller, engineCall } = request;
    if (!underCall || caller.kind !== "agent") return undefined;
    const id = randomUUID();
    yield* underCall.show(caller.conversation, {
      id,
      ...(engineCall ? { call: engineCall } : {}),
      owner: { id: MATTER_REQUESTER.id, title: MATTER_REQUESTER.title },
      tool: MATTER_TOOLS.open,
      turn,
      shows: { opened },
    });
    return id;
  });

/** The turn the conversation of an agent of Matter's runs as its call starts. */
const turnOf = ({ caller }: McpRequest) =>
  Effect.flatMap(MainRequests, ({ underCall }) =>
    underCall && caller.kind === "agent"
      ? underCall.turnNow(caller.conversation)
      : Effect.succeed(null),
  );

const withoutMeta = ({ $schema: _schema, ...params }: Record<string, unknown>) => params;

/** The quarks agents can open windows of: on, and with a window. */
const windowed = (quarks: readonly QuarkDescriptor[]) =>
  quarks.filter((quark) => quark.enabled && quark.manifest.window);

/** A window as the list gives it: only what isn't as most windows are. */
const listedWindow = ({ focused, minimized, onScreen, ...window }: AgentWindow) => ({
  ...window,
  ...(focused ? { focused } : {}),
  ...(minimized ? { minimized } : {}),
  ...(onScreen ? {} : { onScreen }),
});

/** The window request an agent's open makes: quark, view and params checked
 * here, against the installed manifests, before anything opens; windows,
 * locations and placement belong to the shell. */
function opening(
  quarks: readonly QuarkDescriptor[],
  check: JsonCheck,
  input: OpenInput,
): Effect.Effect<Opening, OpenRefused> {
  const open = windowed(quarks);
  const quark = open.find((entry) => entry.manifest.id === input.quark);
  if (quark)
    return placing(
      { id: quark.manifest.id, title: quark.manifest.title, views: viewsOf(quark.manifest) },
      check,
      input,
    );
  if (isMatterWindow(input.quark))
    return Effect.fail(new WindowNotAllowed({ window: input.quark }));
  const headless = quarks.find((entry) => entry.enabled && entry.manifest.id === input.quark);
  if (headless)
    return Effect.fail(
      new NoWindow({
        title: headless.manifest.title,
        description: headless.manifest.description,
        tools: headless.manifest.operations.length > 0,
      }),
    );
  return Effect.fail(
    new NoQuarkWindow({
      quark: input.quark,
      quarks: open.map((entry) => entry.manifest.id),
    }),
  );
}

/** An open's input, its computer aside. */
type OpenInput = Omit<typeof openInput.Type, typeof ON_FIELD>;
/** The window request an open makes, and its quark's title. */
interface Opening {
  readonly request: Extract<WindowRequest, { action: "open" }>;
  readonly title: string;
}

/** The open of `quark`, a quark with a window, by its views: the view
 * named, or its only one when params are given, and the params checked
 * against what that view takes, before anything opens. `computer`: another
 * computer's quark, which this page opens through its own connection to it. */
function placing(
  quark: {
    readonly id: string;
    readonly title: string;
    readonly views: Readonly<Record<string, { readonly params: unknown }>>;
  },
  check: JsonCheck,
  input: OpenInput,
  computer?: string,
): Effect.Effect<Opening, ViewNotNamed | UnknownView | InvalidParams> {
  const { views, title } = quark;
  const names = Object.keys(views);
  const view =
    input.view ?? (input.params !== undefined && names.length === 1 ? names[0] : undefined);
  const placement = {
    ...(input.placement ? { placement: input.placement } : {}),
    ...(input.window ? { window: input.window } : {}),
    ...(computer === undefined ? {} : { computer }),
  };
  if (view === undefined) {
    if (input.params !== undefined) return Effect.fail(new ViewNotNamed({ title, views: names }));
    return Effect.succeed({ request: { action: "open", quark: quark.id, ...placement }, title });
  }
  // Its own views only: a name such as "constructor" is no view of any quark.
  const definition = Object.hasOwn(views, view) ? views[view] : undefined;
  if (!definition) return Effect.fail(new UnknownView({ title, view, views: names }));
  const params = input.params ?? {};
  const shape = (definition.params ?? {}) as Record<string, unknown>;
  const problem = check.problem(shape, params, "params");
  if (problem)
    return Effect.fail(
      new InvalidParams({
        view,
        problem,
        // A view's parameter schema, from its manifest: JSON.
        params: withoutMeta(shape) as typeof Schema.Json.Type,
      }),
    );
  return Effect.succeed({
    request: { action: "open", quark: quark.id, view, params, ...placement },
    title,
  });
}

/** The open of another computer's quark, checked as a local open is,
 * against that quark as this page holds it (`views`, asked of Matter's own
 * window, whose connection to that computer holds its quarks): nothing is
 * asked of that computer, and nothing opens until it fits. */
const openingThere = (kit: ToolKit, computer: string, input: OpenInput) =>
  Effect.gen(function* () {
    const reply: WindowReply = yield* replyTo(kit, {
      action: "views",
      quark: input.quark,
      computer,
    });
    if (!reply.ok) return reply;
    const { title, views } = windowAnswer("views", reply);
    return yield* placing({ id: input.quark, title, views }, kit.params, input, computer);
  });

/** Matter's tools for the person's windows. */
export const windowTools = {
  [MATTER_TOOLS.windows]: matterTool<WindowFailure>()({
    description: `What the person has open: each window's quark, place, computer if not here, if focused, minimized or off screen; layout's placements; quarks' views, params in short. Pass a window's params to its quark's tools only if it names no computer.`,
    input: noFields,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: (_input, _request, kit) =>
      Effect.gen(function* () {
        const quarks = windowed((yield* publishedState).quarks).map(({ manifest }) => ({
          id: manifest.id,
          title: manifest.title,
          views: viewsInShort(viewsOf(manifest)),
        }));
        return yield* asked(kit, "list", { action: "list" }, ({ windows, layout }) =>
          jsonContent({ windows: windows.map(listedWindow), layout, quarks }),
        );
      }),
  }),
  [MATTER_TOOLS.open]: matterTool<WindowFailure | OpenRefused | PortFailure>()({
    description: `Bring the person to a quark's view and params in Matter here, where you see it: a window comes forward, or one moves or opens there; elsewhere they open it from your call. Arrange several at placements ${MATTER_TOOLS.windows} lists.`,
    input: openInput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    run: ({ on, ...input }, request, kit) =>
      Effect.gen(function* () {
        // Another computer's quark opens in this page, never on that computer's screen.
        const computer = yield* computerNamed(on);
        const open = computer
          ? yield* openingThere(kit, computer.id, input)
          : yield* opening((yield* publishedState).quarks, kit.params, input);
        // That computer's quark isn't one this page holds with a window: its refusal.
        if ("ok" in open) return refusedContent(open);
        // The turn is the one the call was made in, asked as the window opens.
        const [reply, turn] = yield* Effect.all([replyTo(kit, open.request), turnOf(request)], {
          concurrency: 2,
        });
        if (!reply.ok) return refusedContent(reply);
        const { window } = windowAnswer("open", reply);
        const quark = { id: open.request.quark, title: open.title };
        const opened = openedWindow(quark, computer?.id, window.view, window.params);
        const id = opened ? yield* showOpened(request, turn, opened) : undefined;
        const answer = jsonContent(window);
        // A Codex that named no call joins what shows by the ID its result carries.
        return id && !request.engineCall ? { ...answer, _meta: { [CARD_META]: id } } : answer;
      }),
  }),
  [MATTER_TOOLS.close]: matterTool<WindowFailure>()({
    description: "Close one of Matter's windows by its id; it reopens where it was.",
    input: closeInput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    run: ({ id }, _request, kit) =>
      asked(kit, "close", { action: "close", id }, () => jsonContent({ ok: true })),
  }),
  [MATTER_TOOLS.screenshot]: matterTool<WindowFailure | PortFailure>()({
    description: `A PNG of one window or all of Matter on screen; the window flashes. Look at Matter's windows only with this and ${MATTER_TOOLS.windowRead}.`,
    input: screenshotInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ id, on }, _request, kit) =>
      Effect.gen(function* () {
        const computer = yield* computerNamed(on);
        if (computer) return yield* screenshotThere(computer, id);
        return yield* asked(
          kit,
          "screenshot",
          { action: "screenshot", ...(id ? { id } : {}) },
          ({ png }) => imageContent(png, "image/png"),
        );
      }),
  }),
  [MATTER_TOOLS.record]: matterTool<WindowFailure>()({
    description: `Record a window as a video, to show the person your work working; it is marked meanwhile and brought forward. One at a time, at most ${WEB_RECORDING_LIMITS.ms / 1000} s, as WebM.`,
    input: recordInput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    run: ({ id, action }, _request, kit) =>
      action === "start"
        ? asked(kit, "record", { action: "record", id }, () =>
            textContent(
              `Recording window ${id}, no sound, for at most ${WEB_RECORDING_LIMITS.ms / 1000} s; the person sees it marked. Stop it with ${MATTER_TOOLS.record} to get its file.`,
            ),
          )
        : asked(kit, "stopRecording", { action: "stopRecording", id }, ({ recording }) =>
            jsonContent(recording),
          ),
  }),
  [MATTER_TOOLS.windowRead]: matterTool<WindowFailure>()({
    description:
      "Read a window's buttons, fields, links and headings in order, with roles, names, field values and disabled or checked states. It presses nothing.",
    input: windowReadInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ id }, _request, kit) =>
      asked(kit, "read", { action: "read", id }, ({ outline }) => textContent(outline)),
  }),
};
