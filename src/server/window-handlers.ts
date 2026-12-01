import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { WINDOW_REQUEST } from "../contract/start.ts";
import { ClientGone } from "../door/connection.ts";
import { Connections } from "../door/connections.ts";
import type { DeskGone } from "../door/desk.ts";
import { DeskEvents } from "../door/desk-events.ts";
import { Devices } from "../door/devices.ts";
import type { Answers } from "../door/dispatch.ts";
import { Permissions } from "../home/permissions.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import {
  SEE_WINDOWS,
  type ShellRequest,
  type WindowReply,
  type WindowRequest,
  windowFailure,
} from "../sdk/windows.ts";
import { windowAnswer, windowReplySchema } from "../sdk/windows-schema.ts";
import { Confirmations } from "./confirmations.ts";
import { WindowDesk } from "./desks.ts";
import { windowRecordings } from "./window-recording.ts";

/** How long Matter's window has to answer one window request. */
const SHELL_REPLY_MS = 10_000;
/** What an agent that can't see Matter's window may not do instead: another
 * tool that finds a Matter window may find another Matter, the person's own. */
const NOT_ELSEWHERE =
  "Never look for Matter's window with another tool: the one it finds may be another Matter's.";
const hidden = () =>
  windowFailure(
    "MATTER_NOT_VISIBLE",
    "Matter is hidden or minimized, so nothing was captured.",
    `Ask the person to bring Matter back on screen, then try again; meanwhile, ${MATTER_TOOLS.windowRead} reads what a window offers. ${NOT_ELSEWHERE}`,
  );
// A page that draws no frame (covered, or minimized as it was asked) never
// answers what waits for one: a refusal the agent can act on.
const unanswered = () =>
  windowFailure(
    "MATTER_NOT_VISIBLE",
    "Matter's window didn't answer in time: it may be covered by other apps or busy.",
    `Ask the person to bring Matter to the front, then try again. ${NOT_ELSEWHERE}`,
  );

/** No page is there to ask: the window is closed, or its page has stopped. */
class WindowNotOpen extends matterFailure<WindowNotOpen>()("MATTER_WINDOW_NOT_OPEN", {
  message: "Matter's window isn't open",
}) {}
/** The page that was asked went before it answered (`CLIENT_GONE`). */
class WindowGone extends matterFailure<WindowGone>()("MATTER_WINDOW_GONE", {
  message: "Matter's window went away",
}) {}
class WindowUnreadable extends matterFailure<WindowUnreadable>()("MATTER_WINDOW_UNREADABLE", {
  message: "Matter's window gave an unreadable answer",
}) {}
/** A secret request asks the person for a secret that must never reach an
 * agent: while one waits, no picture or words of Matter's windows leave. */
export class SecretRequestShown extends matterFailure<SecretRequestShown>()(
  "SECRET_REQUEST_SHOWN",
  {
    message: "Matter's windows can't be seen while Matter is asking the person for a secret.",
    guidance: "Try again once the person has answered.",
  },
) {}

/** What asking Matter's page can fail with, beside the refusals it answers. */
export type WindowFailed =
  | WindowNotOpen
  | WindowGone
  | WindowUnreadable
  | SecretRequestShown
  | DeskGone;

/** What the window tools ask of main. */
type WindowsNeed = DeskEvents | WindowDesk | Connections | Permissions | Devices | Confirmations;

/**
 * The server's side of Matter's window tools. The quark host's requests are
 * calls of Matter's window's connection (`WINDOW_REQUEST`), which fail at
 * once when it ends. The server owns the screenshot: it checks the allowed
 * action and that Matter is on screen, as the desktop last said, asks the
 * window where it is, has the desk capture it, and then asks the window to
 * flash it. It owns a window's recording too (`window-recording.ts`).
 */
export class Windows extends Context.Service<
  Windows,
  { readonly handle: (request: WindowRequest) => Effect.Effect<WindowReply, WindowFailed> }
>()("@matter/Windows") {
  static readonly layer: Layer.Layer<Windows, never, WindowsNeed> = Layer.effect(
    Windows,
    Effect.gen(function* () {
      const events = yield* DeskEvents;
      const desk = yield* WindowDesk;
      const connections = yield* Connections;
      const switches = yield* Permissions;
      const devices = yield* Devices;
      const confirmations = yield* Confirmations;
      const ask = asking(connections, true);
      // Asked at each step: it can be turned off, a pairing sheet opened, or a
      // secret request shown while the window answers or the capture runs, and
      // no pixels or words leave once it is.
      const off: Effect.Effect<WindowReply | undefined, SecretRequestShown> = Effect.gen(
        function* () {
          if (!(yield* switches.current).seeWindows) return seeingOff();
          if (yield* devices.linkShown) return pairingShown();
          if ((yield* confirmations.snapshot).some((card) => card.input?.secret === true))
            return yield* Effect.fail(new SecretRequestShown());
          return undefined;
        },
      );
      const screenshot = shooting(events, desk, connections, ask, off);
      const recordings = yield* windowRecordings({
        desk,
        connections,
        switches,
        devices,
        confirmations,
        ask,
        follow: asking(connections, false),
        off,
        onScreen: () => events.presence().visible,
        hidden,
      });
      return Windows.of({
        handle: Effect.fn("Windows.handle")(function* (request: WindowRequest) {
          if (request.action === "record") return yield* recordings.start(request.id);
          if (request.action === "stopRecording") return yield* recordings.stop(request.id);
          if (request.action !== "screenshot" && request.action !== "read")
            return yield* ask(request);
          const refused = yield* off;
          if (refused) return refused;
          if (request.action === "screenshot") return yield* screenshot(request.id);
          const read = yield* ask(request);
          return (yield* off) ?? read;
        }),
      });
    }),
  );
}

const seeingOff = () =>
  windowFailure(
    "SCREENSHOT_DISABLED",
    "The person turned off seeing Matter's windows.",
    `Ask them to turn “${SEE_WINDOWS.title}” back on in Settings → Allowed actions, then look again: only Matter draws a quark's window as the person sees it.`,
  );

/** A pairing link lets a device in as the person: while a sheet that holds
 * one is open, its link working or over, no picture or words of Matter's
 * windows reach an agent. */
const pairingShown = () =>
  windowFailure(
    "PAIRING_LINK_SHOWN",
    "Matter's windows can't be seen while a pairing sheet is open.",
    "Try again once the person has closed it.",
  );

const readReply = Schema.decodeUnknownEffect(windowReplySchema, { onExcessProperty: "error" });

/** Asks Matter's window's connection, which answers within `SHELL_REPLY_MS`
 * on the Clock or is refused, unless `timed` is false: a recording's follow
 * of its window waits as long as the window stays where it was. The
 * connection's end fails it at once, and an answer that isn't a reply, or a
 * failure, is unreadable. */
const asking = (connections: Connections["Service"], timed: boolean) => (request: ShellRequest) =>
  Effect.suspend((): Effect.Effect<WindowReply, WindowFailed> => {
    const asked = connections.window();
    if (!asked) return Effect.fail(new WindowNotOpen());
    const answer = asked.ask(WINDOW_REQUEST, [request]).pipe(
      Effect.catch((failure) =>
        Effect.fail(failure instanceof ClientGone ? new WindowGone() : new WindowUnreadable()),
      ),
      Effect.flatMap((raw) => Effect.mapError(readReply(raw), () => new WindowUnreadable())),
    );
    return timed
      ? answer.pipe(
          Effect.timeoutOrElse({
            duration: SHELL_REPLY_MS,
            orElse: () => Effect.succeed(unanswered()),
          }),
        )
      : answer;
  });

/** A screenshot: Matter on screen, the window located, captured, and then
 * flashed, the switch checked again around the capture. */
const shooting =
  (
    events: DeskEvents["Service"],
    desk: WindowDesk["Service"],
    connections: Connections["Service"],
    ask: ReturnType<typeof asking>,
    off: Effect.Effect<WindowReply | undefined, SecretRequestShown>,
  ) =>
  (id: string | undefined) =>
    Effect.gen(function* () {
      const onScreen = () => events.presence().visible;
      if (!onScreen()) return hidden();
      const which = id ? { id } : {};
      const located = yield* ask({ action: "locate", ...which });
      if (!located.ok) return located;
      // It may have gone out of sight while it was located.
      if (!onScreen()) return hidden();
      const before = yield* off;
      if (before) return before;
      // None while Matter isn't on screen, as the desktop sees it now.
      const png = yield* desk.capture(windowAnswer("locate", located).rect);
      if (png === undefined) return hidden();
      const after = yield* off;
      if (after) return after;
      // After the capture, so the flash is never in the picture; the
      // window's connection keeps it, and whether it flashed changes nothing.
      const shown = connections.window();
      if (shown)
        yield* Effect.forkIn(Effect.ignore(ask({ action: "flash", ...which })), shown.scope);
      return { ok: true as const, png } satisfies WindowReply;
    });

/** The switch that lets agents see Matter's windows, which changes only from
 * Matter's page. */
export function registerWindowIpc(answer: Answers<Permissions>["answer"]) {
  answer("matter.windows.setSeeWindows", (allowed) =>
    Permissions.use((switches) => switches.setSeeWindows(allowed)),
  );
}
