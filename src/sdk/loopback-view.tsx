import { Button, ListState, ProblemNotice } from "@matter/ui";
import { LoopbackContext, QuarkPeersContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { matterFailure } from "./coded-error.ts";
import { loopbackLabel, loopbackUrl } from "./loopback.ts";
import { problemOf } from "./problems.ts";
import type { Computer } from "./window/everywhere.tsx";

/** What Chromium says of a load the view's page didn't finish. */
type FailedLoad = Event & {
  isMainFrame?: boolean;
  errorCode?: number;
  errorDescription?: string;
  validatedURL?: string;
};
/** A load given up for another (a link pressed as the page loads): no failure. */
const ABORTED = -3;

/** That computer answers at the address, and its page still didn't load
 * here (its certificate refused, say): Chromium's own word for why. */
class LoopbackPageFailed extends matterFailure<LoopbackPageFailed>()("LOOPBACK_PAGE_FAILED", {
  fields: { page: Schema.String, reason: Schema.String },
  message: ({ page, reason }) => `${page} answers, but its page didn't load here (${reason}).`,
}) {}

/** Where the view stands: its session and the page on the way, the page in
 * it, or why not. */
type Shown =
  | { readonly kind: "opening" }
  | { readonly kind: "open"; readonly partition: string }
  | { readonly kind: "failed"; readonly problem: ReturnType<typeof problemOf> };

/**
 * The person's own view, in Matter's window, of `url` on another computer's
 * loopback (`http://localhost:5173`, `127.0.0.1`, `::1`): the page that
 * computer serves there, drawn here, its scripts and WebSockets reaching that
 * computer's loopback alone. It is a second document at that address, never
 * the tab an agent drives there, and says so; no agent drives or reads it.
 * Where it can't be drawn, `fallback` is: on the window's own computer, for
 * an address not written as loopback, and in a browser on another device.
 */
export function LoopbackView({
  computer,
  url,
  fallback,
}: {
  /** The computer whose loopback `url` names, as `useComputer` gives it. */
  computer: Computer;
  url: string;
  fallback?: ReactNode;
}) {
  const host = useContext(LoopbackContext);
  // The computer's ID, by the window's run there: `on` names the run, not the computer.
  const id = useContext(QuarkPeersContext)?.all.find((peer) => peer.on === computer.on)?.computer;
  const address = loopbackUrl(url);
  const away = !computer.here && address !== undefined && host !== null && id !== undefined;
  const href = address?.href;
  const [shown, setShown] = useState<Shown>({ kind: "opening" });
  const [refused, setRefused] = useState(false);
  /** Each Try again opens the view anew. */
  const [attempt, setAttempt] = useState(0);
  const view = useRef<HTMLElement | null>(null);
  // The session first, then whether the page loads now: drawn only once it can.
  useEffect(() => {
    if (!away || !host || id === undefined || href === undefined) return;
    let gone = false;
    setShown({ kind: "opening" });
    host
      .show(id)
      .then(async (partition) => {
        await host.check(id, href);
        return partition;
      })
      .then(
        (partition) => !gone && setShown({ kind: "open", partition }),
        (error: unknown) => !gone && setShown({ kind: "failed", problem: problemOf(error) }),
      );
    return () => {
      gone = true;
      host.hide(id);
    };
  }, [away, host, id, href, attempt]);
  // A link out of loopback: main keeps the page where it is, and the person reads why.
  useEffect(() => {
    const element = view.current;
    if (!element) return;
    const leaving = (event: Event) =>
      setRefused(!loopbackUrl((event as Event & { url?: string }).url ?? ""));
    // A page that stops loading later (its dev server stopped) says why in
    // its place; what a page's own request meets is the page's business.
    let gone = false;
    const failed = (event: Event) => {
      const { isMainFrame, errorCode, errorDescription, validatedURL } = event as FailedLoad;
      if (!isMainFrame || errorCode === ABORTED || !host || id === undefined) return;
      const at = loopbackUrl(validatedURL ?? "") ?? loopbackUrl(href ?? "");
      if (!at) return;
      // Why, as that computer answers a carrier now; where it answers, as
      // Chromium said the load failed.
      host
        .check(id, at.href)
        .then(() => {
          throw new LoopbackPageFailed({
            page: loopbackLabel(computer.name, at),
            reason: errorDescription || `error ${errorCode}`,
          });
        })
        .catch(
          (error: unknown) => !gone && setShown({ kind: "failed", problem: problemOf(error) }),
        );
    };
    element.addEventListener("will-navigate", leaving);
    element.addEventListener("did-fail-load", failed);
    return () => {
      gone = true;
      element.removeEventListener("will-navigate", leaving);
      element.removeEventListener("did-fail-load", failed);
    };
  }, [shown, host, id, href, computer.name]);
  if (!away || !address) return <>{fallback}</>;
  const label = loopbackLabel(computer.name, address);
  return (
    <div className="matter-loopback">
      <p className="matter-loopback-caption">
        {refused ? `Only ${computer.name}'s localhost opens here.` : `Your view of ${label}`}
      </p>
      {shown.kind === "opening" && <ListState tone="loading">Opening {label}</ListState>}
      {shown.kind === "failed" && (
        <div className="matter-loopback-failed">
          <ProblemNotice problem={shown.problem} />
          <Button size="sm" onClick={() => setAttempt((count) => count + 1)}>
            Try again
          </Button>
        </div>
      )}
      {shown.kind === "open" && (
        <webview
          key={attempt}
          ref={view}
          className="matter-loopback-page"
          partition={shown.partition}
          src={address.href}
          title={label}
        />
      )}
    </div>
  );
}
