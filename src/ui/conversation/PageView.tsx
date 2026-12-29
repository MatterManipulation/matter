// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/HtmlRenderFrame.tsx, HtmlRenderDialog.tsx
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { problemOf } from "../../sdk/errors.ts";
import { PAGE_THEME_NAMES, PAGES_PARTITION, type PageTheme } from "../../sdk/pages.ts";
import { useMatterVariables } from "../../sdk/use-matter-variables.ts";
import { onAskArriving } from "../asks-arriving.ts";
import DialogBackdrop from "../DialogBackdrop.tsx";
import { useEscapeToClose } from "../escape-stack.ts";
import { focusInto } from "../focus-into.ts";
import { Icon } from "../icons.tsx";
import { useSeen } from "../on-screen.ts";
import { Button } from "../primitives.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { useComputerAway } from "./away.ts";
import { ConversationHostContext } from "./host.ts";
import { Working } from "./marks.tsx";
import { fitFrom, fitPage, frameHeight, type PageFit } from "./page-fit.ts";
import { holdKeys } from "./page-keys.ts";
import { PAGE_ZOOM, zoomStep } from "./page-zoom.ts";

type PageEntry = Extract<AgentEntry, { kind: "page" }>;

/** Told as a wheel goes to a page's frame in the conversation, which hears it
 * no other way. */
export const FrameWheel = createContext<() => void>(() => {});

/** What Matter draws over its windows for the person: its own cards and the
 * palette (`data-matter-overlay`) and every dialog's scrim, as Modal.tsx and
 * glass.css know them. */
const ASKS = "[data-matter-overlay], .matter-modal-backdrop";

/** How long an opened page takes to fade before it is put back in the reply:
 * conversation.css's `.conversation-page-frame[data-closing]`. */
const CLOSE_MS = 120;

/** How long a page's `<iframe>` has to say its height once it has loaded: one
 * that says nothing loaded something else, such as the answer that the page
 * is gone, which a frame's `load` doesn't tell apart. */
export const FRAME_SILENT_MS = 1_000;

/** A page starts within one more view of the conversation's own, so it has its
 * height before a fast scroll brings it in. */
const NEAR_MARGIN = "100% 0px";

/** A page the agent showed, standing alone in the reply. Opened full size,
 * the same frame is lifted over all of Matter's page, so what the person did
 * in it stays. Outside Matter's page, which serves it, only its name shows;
 * in a page that serves none, away from the computer, where it shows. */
export function PageView({ page }: { page: PageEntry }) {
  const host = useContext(ConversationHostContext);
  const name = page.title ?? "Page";
  return (
    <figure className="matter-conversation conversation-page" aria-label={name}>
      {host?.pages ? (
        <PageFrame html={page.html} height={page.height} name={name} />
      ) : host?.away ? (
        <figcaption className="conversation-page-away">{host.away.pages}</figcaption>
      ) : (
        <figcaption className="conversation-page-name">{name}</figcaption>
      )}
    </figure>
  );
}

/** Where the page's frame stands: its URL on the way, the page loading or
 * loaded in it, or why it isn't there. */
type Frame =
  | { kind: "serving" }
  | { kind: "loading" | "loaded"; url: string }
  | { kind: "failed"; problem: string };

/** What a frame's guest says as a load fails, as the `<webview>` fires it. */
type FailedLoad = Event & { isMainFrame?: boolean; validatedURL?: string };

/** The `<webview>`'s own zoom, which Electron gives it once it has loaded. */
type Zoomable = HTMLElement & { setZoomFactor(factor: number): void };

/** Whether an opened page is shown, fading back, or in the reply. */
type Opened = "open" | "closing" | "closed";

/**
 * The page in a `<webview>` of the pages' session, or in a sandboxed
 * `<iframe>` on a paired device (`framed`), in the theme Matter paints
 * with now: as tall as it was when shown, then as it lays out here
 * (`fitPage`, `frameHeight`). A new theme serves it anew, and the frame loads
 * it again.
 *
 * Its frame's parent is a `<dialog>`, shown inline until it is opened. Opened,
 * `showModal` lifts that same element into the top layer, over all of Matter's
 * page whatever transformed or glass window it sits in, dims everything else
 * and keeps it out of reach: the `<webview>` never moves in the document,
 * which would load it again. Its place keeps the reply's height meanwhile.
 */
function PageFrame({ html, height, name }: { html: string; height: number; name: string }) {
  const host = useContext(ConversationHostContext);
  // The host's pages as they are now: a host drawn again doesn't load the page again.
  const pages = useEffectEvent(() => host?.pages);
  const variables = useMatterVariables();
  const theme = JSON.stringify(PAGE_THEME_NAMES.map((role) => [role, variables[role] ?? ""]));
  // Main serves the page in the person's type and corners: a change of either
  // serves it anew, as a theme's does.
  const look = host?.pages?.look ?? "";
  const framed = host?.pages?.framed === true;
  const [frame, setFrame] = useState<Frame>({ kind: "serving" });
  const url = "url" in frame ? frame.url : undefined;
  // Its computer serves it: away, it waits, and shows once that is back. One
  // that has loaded stays.
  const waits = useComputerAway() && framed && frame.kind !== "loaded";
  const [fit, setFit] = useState<PageFit>(() => fitFrom(height));
  const [opened, setOpened] = useState<Opened>("closed");
  const [zoom, setZoom] = useState(1);
  /** Each Try again serves the page anew, at the height it last fitted to. */
  const [attempt, setAttempt] = useState(0);
  const wheeled = useContext(FrameWheel);
  const [place, setPlace] = useState<HTMLDivElement | null>(null);
  // Started once its box comes near the view, and kept, with what the person did in it.
  const near = useSeen(place, ".conversation-transcript", NEAR_MARGIN);
  const dialog = useRef<HTMLDialogElement>(null);
  const webview = useRef<Zoomable | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const closer = useRef<HTMLButtonElement>(null);
  /** The height the page laid out to while it was opened, for the reply. */
  const laidOut = useRef<number>(undefined);
  /** What of Matter's the opened page gave way to. */
  const gaveWay = useRef<HTMLElement>(undefined);
  const fading = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Ends the hold on the keys the page went back for (`holdKeys`). */
  const keysHeld = useRef<() => void>(undefined);
  useEffect(
    () => () => {
      clearTimeout(fading.current);
      keysHeld.current?.();
    },
    [],
  );
  // A page that fails while opened says so in the reply.
  const large = opened !== "closed" && frame.kind !== "failed";

  useEffect(() => {
    if (!near || waits) return;
    const serving = pages();
    if (!serving) return;
    let url: string | undefined;
    let gone = false;
    setFrame({ kind: "serving" });
    // A new document lays out afresh: no flip of the last one counts against it.
    setFit((now) => ({ height: now.height, drawn: now.drawn }));
    serving.show(html, Object.fromEntries(JSON.parse(theme)) as PageTheme).then(
      (shown) => {
        if (gone) serving.drop(shown);
        else {
          url = shown;
          setFrame({ kind: "loading", url: shown });
        }
      },
      (error: unknown) => {
        if (!gone)
          setFrame({
            kind: "failed",
            problem: `This page couldn't be shown: ${problemOf(error).message}`,
          });
      },
    );
    return () => {
      gone = true;
      if (url) serving.drop(url);
    };
  }, [near, waits, html, theme, look, attempt]);

  const loaded = frame.kind === "loaded";
  // Its height in the conversation; opened, the screen sets it.
  const inline = useEffectEvent(() => !large);
  /** Whether `reported` is the opened frame's own height, as the page lays
   * it out at its zoom or as the window does. */
  const fillsOpened = useEffectEvent((reported: number) => {
    const own = webview.current?.clientHeight ?? 0;
    return Math.abs(reported - own) <= 1 || Math.abs(reported - own / zoom) <= 1;
  });
  useEffect(
    () =>
      url
        ? pages()?.heights((at, reported) => {
            if (at !== url) return;
            // An `<iframe>` says no more of its load than this.
            if (framed)
              setFrame((now) => (now.kind === "loading" ? { kind: "loaded", url: at } : now));
            if (inline()) setFit((now) => fitPage(now, reported, performance.now()));
            // Opened, a report of the opened frame's own height is that frame talking.
            else if (!fillsOpened(reported)) laidOut.current = reported;
          })
        : undefined,
    [url, framed],
  );

  useEffect(
    () =>
      url
        ? pages()?.wheels((at) => {
            if (at === url && inline()) wheeled();
          })
        : undefined,
    [url, wheeled],
  );

  const watch = useCallback((element: HTMLElement | null) => {
    webview.current = element as Zoomable | null;
    const own = element?.getAttribute("src");
    if (!element || !own) return;
    const done = () =>
      setFrame((now) =>
        now.kind === "loading" && now.url === own ? { kind: "loaded", url: own } : now,
      );
    // A navigation the page tried, which its guard stopped, fails too: only
    // its own document failing to load counts.
    const failed = ({ isMainFrame, validatedURL }: FailedLoad) => {
      if (isMainFrame && validatedURL === own)
        setFrame({ kind: "failed", problem: "This page didn't load." });
    };
    const stopped = () => setFrame({ kind: "failed", problem: "This page stopped." });
    element.addEventListener("did-finish-load", done);
    element.addEventListener("did-fail-load", failed);
    element.addEventListener("render-process-gone", stopped);
    return () => {
      element.removeEventListener("did-finish-load", done);
      element.removeEventListener("did-fail-load", failed);
      element.removeEventListener("render-process-gone", stopped);
    };
  }, []);

  /** The `<iframe>` loaded something: the page, if it says its height soon. */
  const frameLoaded = (own: string) =>
    setTimeout(
      () =>
        setFrame((now) =>
          now.kind === "loading" && now.url === own
            ? { kind: "failed", problem: "This page didn't load." }
            : now,
        ),
      FRAME_SILENT_MS,
    );

  const open = () => {
    setZoom(1);
    setOpened("open");
  };
  /** Back into the reply now. The frame lets the person's keys go first: the
   * commit gives the focus back to what had it as the commit began, and the
   * frame's own focus runs later, in main, taking them from wherever the
   * person went. */
  const putBack = useCallback(() => {
    const frame = webview.current;
    if (frame && document.activeElement === frame) frame.blur();
    setOpened("closed");
  }, []);
  /** Back into the reply, after a fade unless motion is unwelcome. */
  const close = () => {
    if (!large || opened !== "open") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches !== false) return putBack();
    setOpened("closing");
    fading.current = setTimeout(putBack, CLOSE_MS);
  };
  useEscapeToClose(close, large && opened === "open");
  // Escape pressed in the page itself, which Matter's page hears only through main.
  const escaped = useEffectEvent(close);
  useEffect(
    () =>
      url
        ? pages()?.escapes((at) => {
            if (at === url) escaped();
          })
        : undefined,
    [url],
  );

  // Lifted over Matter's page as it opens, the focus on its close; back in
  // the reply as it closes, the focus on what opened it, and fitted to the
  // height it laid out to meanwhile, as a page drawn anew is. The close is
  // the dialog's autofocus: focused first, the frame's guest would take the
  // focus back a moment later.
  useLayoutEffect(() => {
    const lifted = dialog.current;
    if (!large || !lifted) return;
    closer.current?.setAttribute("autofocus", "");
    lifted.showModal();
    closer.current?.focus();
    return () => {
      const held = lifted.contains(document.activeElement);
      lifted.close();
      const fitted = laidOut.current;
      laidOut.current = undefined;
      if (fitted !== undefined)
        setFit((now) => (now.settled ? now : { height: fitted, drawn: now.drawn }));
      // What Matter opened over the page has the person now; else what opened
      // it. Once the commit is through, which gives the focus back to what had
      // it as the commit began, and held there while the frame's own focus
      // may still land (`holdKeys`).
      const arrived = gaveWay.current;
      gaveWay.current = undefined;
      const frame = webview.current;
      queueMicrotask(() => {
        if (!arrived && !held && document.activeElement !== document.body) return;
        keysHeld.current?.();
        keysHeld.current = holdKeys(frame, () =>
          arrived ? focusInto(arrived) : opener.current?.focus(),
        );
      });
    };
  }, [large]);

  // What asks for the person would wait under the opened page, dimmed and out
  // of reach: a card arriving in any window (`onAskArriving`), or Matter's own
  // that stand over the windows (its cards, the palette, another dialog). The
  // page goes back to the reply, where it is opened again as the person left
  // it, and they go to what asks.
  useEffect(() => {
    if (!large) return;
    const giveWay = (to: HTMLElement) => {
      gaveWay.current = to;
      putBack();
    };
    const watch = new MutationObserver((changes) => {
      for (const change of changes)
        for (const node of change.addedNodes)
          if (node instanceof HTMLElement && (node.matches(ASKS) || node.querySelector(ASKS)))
            return giveWay(
              node.matches(ASKS) ? node : (node.querySelector<HTMLElement>(ASKS) ?? node),
            );
    });
    watch.observe(document.body, { childList: true, subtree: true });
    const stop = onAskArriving(giveWay);
    return () => {
      watch.disconnect();
      stop();
    };
  }, [large, putBack]);

  // A window put away while its page is opened would leave Matter's page dimmed
  // and out of reach with nothing over it: the page goes back to the reply.
  useEffect(() => {
    if (!large || !place || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!place.checkVisibility()) putBack();
    });
    observer.observe(place);
    return () => observer.disconnect();
  }, [large, place, putBack]);

  // The frame's own zoom: text stays sharp. In the reply, always 100%.
  useEffect(() => {
    if (loaded && !framed) webview.current?.setZoomFactor(large ? zoom : 1);
  }, [loaded, framed, large, zoom]);

  const percent = Math.round(zoom * 100);
  return (
    <div ref={setPlace} className="conversation-page-place" style={{ height: frameHeight(fit) }}>
      {waits ? (
        <p className="conversation-page-problem" role="status">
          This page shows once {host?.connection.name ?? "its computer"} is back.
        </p>
      ) : frame.kind === "failed" ? (
        <p className="conversation-page-problem" role="status">
          {frame.problem}{" "}
          <Button
            size="xs"
            variant="link"
            onClick={() => {
              setOpened("closed");
              setAttempt((count) => count + 1);
            }}
          >
            Try again
          </Button>
        </p>
      ) : (
        <>
          <dialog
            ref={dialog}
            className="conversation-page-frame"
            // In the reply a frame in a figure; opened, a dialog named by the page.
            role={large ? undefined : "none"}
            aria-label={large ? name : undefined}
            data-closing={opened === "closing" ? "" : undefined}
            onCancel={(event) => {
              event.preventDefault();
              close();
            }}
          >
            <div className="conversation-page-sheet">
              {url && framed && (
                <iframe
                  key={url}
                  ref={(element) => {
                    webview.current = element as Zoomable | null;
                  }}
                  className="conversation-page-webview"
                  src={url}
                  title={name}
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  // The page's own ground is clear only under its own scheme.
                  style={{ colorScheme: variables["color-scheme"] }}
                  onLoad={() => frameLoaded(url)}
                />
              )}
              {url && !framed && (
                <webview
                  key={url}
                  ref={watch}
                  className="conversation-page-webview"
                  src={url}
                  partition={PAGES_PARTITION}
                  title={name}
                />
              )}
            </div>
            {/* After the sheet: opening puts nothing before the webview. */}
            {large && (
              <>
                <DialogBackdrop label="Close the page" onClose={close} />
                <div className="conversation-page-top">
                  <Tooltip label="Close">
                    <Button ref={closer} size="sm" icon={<Icon name="close" />} onClick={close} />
                  </Tooltip>
                </div>
                <div className="conversation-page-caption">
                  <span className="conversation-page-title">{name}</span>
                  {/* An `<iframe>` has no zoom of its own. */}
                  <span className="conversation-page-zoom" hidden={framed}>
                    <Tooltip label="Zoom out">
                      <Button
                        size="sm"
                        icon={<Icon name="minimize" />}
                        disabled={zoom <= PAGE_ZOOM.least}
                        onClick={() => setZoom((now) => zoomStep(now, -1))}
                      />
                    </Tooltip>
                    <Tooltip label="Actual size">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`${percent}%, actual size`}
                        onClick={() => setZoom(1)}
                      >
                        {percent}%
                      </Button>
                    </Tooltip>
                    <Tooltip label="Zoom in">
                      <Button
                        size="sm"
                        icon={<Icon name="add" />}
                        disabled={zoom >= PAGE_ZOOM.most}
                        onClick={() => setZoom((now) => zoomStep(now, 1))}
                      />
                    </Tooltip>
                  </span>
                </div>
              </>
            )}
          </dialog>
          {near && !loaded && <Working label="Loading the page" />}
          {loaded && (
            <Tooltip label="Open full size">
              <Button
                ref={opener}
                size="xs"
                className="conversation-page-open"
                icon={<Icon name="focus" />}
                aria-haspopup="dialog"
                onClick={open}
              />
            </Tooltip>
          )}
        </>
      )}
    </div>
  );
}
