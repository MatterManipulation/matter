import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type * as Schema from "effect/Schema";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { viewsOf } from "../sdk/views.ts";
import { windowOutline } from "../sdk/window-outline.ts";
import {
  type AgentWindow,
  isMatterWindow,
  notAllowed,
  type Placement,
  type ShellRequest,
  unknownQuark,
  type WindowReply,
  windowFailure,
} from "../sdk/windows.ts";
import { focusBack } from "../ui/focus-back.ts";
import type { FramedQuark } from "./connections.ts";
import { arriveNow } from "./pour.ts";
import type { Runtime } from "./quark-runtime.tsx";
import { runtimeAtom } from "./shell/runtimes.ts";
import { windowAreaAtom } from "./use-window-area.ts";
import { focusWindow, windowFrame, windowRect } from "./WindowFrame.tsx";
import type { WindowId } from "./window-area.ts";
import { placementsFor, type WindowLayout } from "./window-layout.ts";
import { keepFocus } from "./window-places.ts";
import type { WindowRecordingShown } from "./window-recording.ts";
import type { OpenRequest, planOpen } from "./window-requests.ts";

/** How long an agent's open waits for the quark's UI to load before answering. */
const UI_LOAD_WAIT_MS = 5_000;

/** The window as its last render showed it, and the changes an agent's request makes in it. */
export interface WindowsShown {
  /** Every open window as agents read it, on screen or not. */
  windows: AgentWindow[];
  open: readonly WindowId[];
  /** The open windows not minimized. */
  visible: readonly WindowId[];
  layout: WindowLayout;
  /** False while the first open has the screen to itself. */
  workspaceShows: boolean;
  title(id: WindowId): string;
  close(id: WindowId): void;
  openQuarkWindow(request: OpenRequest): ReturnType<typeof planOpen>;
  /** Takes a window where an agent asked, the way this layout reads the name. */
  place(id: WindowId, where: Placement | undefined): void;
  flash(flash: { ids: string[]; at: number } | null): void;
  /** Brings a window to the front: shown, its tab chosen, raised. */
  raise(id: WindowId): void;
  /** The window an agent records. */
  recording: Pick<WindowRecordingShown, "mark" | "unmark" | "follow">;
  /** Matter pours into a window an agent opened, once its frame is in the
   * page; settled once the window has formed. */
  pour(id: WindowId): Promise<void>;
  /** A window an agent closes pours back into the galaxy: read before it leaves the page. */
  pourHome(id: WindowId): void;
  /** Where the UI of a quark's installation stands. */
  phaseOf(installation: string): Runtime["phase"] | undefined;
  /** The quark `quark` of the computer `computer` as this page holds it, if it does. */
  quarkOn(quark: string, computer: string): FramedQuark | undefined;
}

interface Replies {
  now(reply: WindowReply): void;
  /** Once the change has rendered and `ready` says so, the focus goes back
   * where the person was and the agent hears what is shown. */
  afterRender(
    reply: (windows: AgentWindow[]) => WindowReply,
    ready?: () => boolean,
    dispose?: () => void,
  ): void;
  /** Once a frame without the earlier change has painted. */
  afterPaint(reply: () => WindowReply): void;
  redraw(): void;
}

/**
 * Agents' window requests, and a quark's own `open` of its window, which only
 * the server asks, through the bridge (`answerWindows`): no quark's code has a
 * route to them. Each is answered from the window as rendered, once the
 * change it made has rendered, so the answer reports what the person sees. `placedStage` sets `shown` at each render; until the first, Matter is
 * still starting.
 */
export function useWindowRequests(bridge: Pick<DesktopBridge, "answerWindows">) {
  const registry = useContext(RegistryContext);
  const shown = useRef<WindowsShown | null>(null);
  /** True while Matter returns focus without raising the window it lands in. */
  const givingFocusBack = useRef(false);
  /** Runs a focus Matter gives back: while it does, the window it lands in isn't raised. */
  const givingBack = useCallback((focus: () => void) => {
    const already = givingFocusBack.current;
    givingFocusBack.current = true;
    try {
      focus();
    } finally {
      givingFocusBack.current = already;
    }
  }, []);
  // Quarks load at different times. Their mount-time focus must not replace
  // the saved front window before the person has used the page. Read the
  // current front so an explicit open/raise remains Matter's choice.
  const restoring = useRef(registry.get(windowAreaAtom).active !== null);
  const held = useRef<Element | null>(null);
  const stopRestoring = useRef<(() => void) | undefined>(undefined);
  /** The person's first input, in Matter's document or one of its guests. */
  const used = useCallback(() => {
    restoring.current = false;
    held.current = null;
    stopRestoring.current?.();
  }, []);
  useLayoutEffect(() => {
    if (!restoring.current) return;
    const remember = () => {
      const front = registry.get(windowAreaAtom).active;
      if (front && windowFrame(front)?.contains(document.activeElement))
        held.current = document.activeElement;
    };
    const stop = () => {
      document.removeEventListener("focusin", remember, true);
      document.removeEventListener("pointerdown", used, true);
      document.removeEventListener("keydown", used, true);
      stopRestoring.current = undefined;
    };
    stopRestoring.current = stop;
    remember();
    document.addEventListener("focusin", remember, true);
    document.addEventListener("pointerdown", used, true);
    document.addEventListener("keydown", used, true);
    return stop;
  }, [registry, used]);
  const keepRestoredFocus = useCallback(
    (id: WindowId) => {
      const front = registry.get(windowAreaAtom).active;
      if (!restoring.current || !front || id === front) return false;
      const frame = windowFrame(front);
      if (!frame) return false;
      givingBack(() => {
        if (held.current && frame.contains(held.current))
          focusBack(held.current, { preventScroll: true });
        if (!frame.contains(document.activeElement)) focusWindow(front);
      });
      return true;
    },
    [registry, givingBack],
  );
  const pending = useRef<{ ready(): boolean; run(): void; dispose?: () => void }[]>([]);
  const [changes, setChanges] = useState(0);
  const redraw = useCallback(() => setChanges((count) => count + 1), []);
  useEffect(
    () =>
      bridge.answerWindows(
        (request) =>
          new Promise<WindowReply>((answer) => {
            const at = shown.current;
            if (!at)
              return answer(
                request.action === "list"
                  ? { ok: true, windows: [] }
                  : windowFailure("MATTER_NOT_VISIBLE", "Matter is still starting."),
              );
            // An agent's change leaves the person where they were; a quark's own
            // open for the person takes them there.
            const restore = request.action === "open" && request.focus ? () => {} : keepFocus();
            respond(request, at, registry, {
              now: answer,
              afterRender: (reply, ready = () => true, dispose) => {
                pending.current.push({
                  ready,
                  ...(dispose ? { dispose } : {}),
                  run: () => {
                    givingBack(restore);
                    answer(reply(shown.current?.windows ?? []));
                  },
                });
                redraw();
              },
              afterPaint: (reply) => {
                pending.current.push({
                  ready: () => true,
                  run: () =>
                    requestAnimationFrame(() => requestAnimationFrame(() => answer(reply()))),
                });
                redraw();
              },
              redraw,
            });
          }),
      ),
    [bridge, registry, redraw, givingBack],
  );
  useEffect(() => {
    if (changes === 0 && pending.current.length === 0) return;
    for (const reply of pending.current.splice(0))
      if (reply.ready()) {
        reply.dispose?.();
        reply.run();
      } else pending.current.push(reply);
  }, [changes]);
  useEffect(
    () => () => {
      for (const reply of pending.current.splice(0)) reply.dispose?.();
    },
    [],
  );
  return { shown, givingFocusBack, givingBack, keepRestoredFocus, used };
}

/** What one request does to the window as `at` last showed it, answered through `replies`. */
function respond(
  request: ShellRequest,
  at: WindowsShown,
  registry: AtomRegistry.AtomRegistry,
  replies: Replies,
) {
  const unknownWindow = (id: string) =>
    windowFailure("UNKNOWN_WINDOW", `No window is ${id}.`, "matter_windows lists the open ones.");
  if (request.action === "list")
    return replies.afterRender((windows) => ({
      ok: true,
      windows,
      layout: { name: at.layout, placements: [...placementsFor(at.layout)] },
    }));
  if (request.action === "flash") {
    at.flash({ ids: request.id ? [request.id] : [...at.visible], at: Date.now() });
    return replies.now({ ok: true });
  }
  if (request.action === "close") {
    if (isMatterWindow(request.id)) return replies.now(notAllowed(request.id));
    // Known only as one of the windows shown now.
    const id = at.open.find((shown) => shown === request.id);
    if (id === undefined) return replies.now(unknownWindow(request.id));
    at.pourHome(id);
    at.close(id);
    return replies.afterRender(() => ({ ok: true }));
  }
  if (request.action === "read") {
    const id = at.open.find((shown) => shown === request.id);
    if (id === undefined) return replies.now(unknownWindow(request.id));
    return replies.afterRender(() => {
      const frame = windowFrame(id);
      return frame
        ? { ok: true, outline: windowOutline(frame) }
        : windowFailure(
            "MATTER_NOT_VISIBLE",
            `${at.title(id)} is minimized or behind another window's tab, so it isn't drawn.`,
            "Bring it forward with matter_window_open.",
          );
    });
  }
  if (request.action === "views") {
    // Another computer's quark with a window, as this page holds it: what an
    // open of it is checked against, before anything opens.
    const quark = at.quarkOn(request.quark, request.computer);
    const views = quark ? viewsOf(quark.manifest) : {};
    if (!quark || Object.keys(views).length === 0) return replies.now(unknownQuark(request.quark));
    return replies.now({
      ok: true,
      title: quark.manifest.title,
      views: Object.fromEntries(
        Object.entries(views).map(([name, view]) => [
          name,
          { title: view.title, params: view.params as typeof Schema.Json.Type },
        ]),
      ),
    });
  }
  if (request.action === "mark") {
    const id = at.open.find((shown) => shown === request.id);
    if (id === undefined) return replies.now(unknownWindow(request.id));
    // Brought to the front and marked, and answered once a frame shows it so.
    at.raise(id);
    at.recording.mark(id);
    at.flash(null);
    arriveNow();
    return replies.afterPaint(() => {
      const rect = windowRect(id);
      if (rect) return { ok: true, rect };
      at.recording.unmark();
      return windowFailure(
        "MATTER_NOT_VISIBLE",
        `${at.title(id)} waits under Matter's first open, so it can't be recorded.`,
        "Try again once the person has finished the first open.",
      );
    });
  }
  if (request.action === "area") {
    const id = at.open.find((shown) => shown === request.id);
    if (id === undefined) return replies.now({ ok: true, ended: "hidden" });
    void at.recording.follow(id, request.rect).then(replies.now);
    return;
  }
  if (request.action === "unmark") {
    at.recording.unmark();
    return replies.now({ ok: true });
  }
  if (request.action === "locate") {
    const id = at.open.find((shown) => shown === request.id);
    if (request.id !== undefined && id === undefined) return replies.now(unknownWindow(request.id));
    // A flash still showing from an earlier capture stays out of this one,
    // and a window still taking shape is whole in it: the answer waits for a
    // frame painted so.
    at.flash(null);
    arriveNow();
    return replies.afterPaint(() => {
      if (id === undefined) return { ok: true };
      const rect = windowRect(id);
      if (rect) return { ok: true, rect };
      return at.workspaceShows
        ? windowFailure(
            "MATTER_NOT_VISIBLE",
            `${at.title(id)} is minimized or behind another window's tab, so none of it is on screen.`,
            "Bring it forward with matter_window_open, or capture all of Matter.",
          )
        : windowFailure(
            "MATTER_NOT_VISIBLE",
            `${at.title(id)} waits under Matter's first open, so none of it is on screen.`,
            "Try again once the person has finished the first open.",
          );
    });
  }
  const plan = at.openQuarkWindow(request);
  if (!plan.ok) return replies.now(plan.failure);
  const { quark, id: targetId } = plan;
  at.place(targetId, request.placement);
  // Matter pours into a window as it opens, not each time an open asks for
  // it again, and the answer waits for the window to form, so it reports it whole.
  let formed = at.open.includes(targetId);
  if (!formed)
    void at.pour(targetId).then(() => {
      formed = true;
      replies.redraw();
    });
  const settled = uiSettled(
    () => at.phaseOf(quark.installation),
    (onChange) => registry.subscribe(runtimeAtom(quark.installation), onChange),
    replies.redraw,
  );
  replies.afterRender(
    (windows) => {
      const window = windows.find((item) => item.id === targetId);
      return window ? { ok: true, window } : unknownWindow(targetId);
    },
    () => formed && settled.ready(),
    settled.dispose,
  );
}

/** Ready once the quark's UI has loaded and drawn once more, so a UI that
 * fails at its first render says so in the answer; one still loading after
 * UI_LOAD_WAIT_MS is answered as it is. */
function uiSettled(
  phase: () => Runtime["phase"] | undefined,
  watchPhase: (onChange: () => void) => () => void,
  redraw: () => void,
) {
  const since = Date.now();
  let drawn = false;
  let disposed = false;
  const unwatch = watchPhase(redraw);
  const recheck = setTimeout(redraw, UI_LOAD_WAIT_MS);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unwatch();
    clearTimeout(recheck);
  };
  return {
    ready: () => {
      const now = phase();
      const waited = Date.now() - since >= UI_LOAD_WAIT_MS;
      if (!waited && (!now || now === "loading")) return false;
      if (!waited && !drawn) {
        drawn = true;
        redraw();
        return false;
      }
      dispose();
      return true;
    },
    dispose,
  };
}
