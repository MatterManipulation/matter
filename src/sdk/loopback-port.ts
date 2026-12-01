import { useWindowInSight } from "@matter/ui";
import { LoopbackContext, type QuarkOwner, QuarkWindowContext } from "@matter/ui/host";
import { useContext, useEffect, useMemo, useState } from "react";
import { problemOf } from "./problems.ts";
import { useComputer, useSaid } from "./window/everywhere.tsx";

/** How a window reaches a port of its quark's computer (`useLoopbackPort`). */
export type LoopbackPort =
  /** No port was given, or the window isn't in sight. */
  | { readonly kind: "none" }
  /** This device carries none: a phone, or a browser away from the computer. */
  | { readonly kind: "unavailable" }
  /** On its way, or its computer isn't reached now. */
  | { readonly kind: "opening" }
  /** Reached at `url`: `http://127.0.0.1:` and a port here. */
  | { readonly kind: "open"; readonly url: string }
  /** It couldn't open, or ended by itself: why, in the person's words, and
   * the press that tries again. */
  | {
      readonly kind: "failed";
      readonly problem: ReturnType<typeof problemOf>;
      readonly again: () => void;
    };

/** What the part's scope says of its run's computer. */
type Said = Pick<QuarkOwner, "on" | "computer" | "installation">;
const NONE = { kind: "none" } as const;
const UNAVAILABLE = { kind: "unavailable" } as const;
const OPENING = { kind: "opening" } as const;
const at = (port: number) => ({ kind: "open", url: `http://127.0.0.1:${port}` }) as const;

/**
 * `port` of 127.0.0.1 on the computer this part's quark runs on
 * (`useComputer`), reached from where the person sits: the port itself at
 * that computer, and elsewhere one of 127.0.0.1 here, which Matter's server
 * listens at and carries to `port` there, through that computer's door, while
 * this part draws in a window in sight and its run is reached. `port` is one
 * the quark's own backend offers in this run (`Loopback.offer`): no other is
 * carried.
 *
 * Any program on the person's computer reaches the port here, as any on the
 * quark's reaches `port`: the server there authenticates each connection
 * itself, by a token of its own, never by where a connection comes from.
 */
export function useLoopbackPort(port: number | undefined): LoopbackPort {
  const host = useContext(LoopbackContext);
  const run = useContext(QuarkWindowContext);
  const computer = useComputer();
  const said = useSaid();
  // Its computer and the quark's installation there, by ID: neither on a
  // test's port alone, which says no computer.
  const { computer: id, installation }: Partial<Said> = said ?? {};
  const inSight = useWindowInSight();
  const away = computer !== undefined && !computer.here;
  const reached = computer?.reached !== false;
  /** Each Try again asks anew. */
  const [attempt, setAttempt] = useState(0);
  // One ask, and one forward of it: anything it rests on changing is another's.
  const ask = useMemo(
    () =>
      away &&
      host &&
      id !== undefined &&
      installation !== undefined &&
      port !== undefined &&
      inSight &&
      reached
        ? { host, id, installation, port, run, attempt }
        : undefined,
    [away, host, id, installation, port, inSight, reached, run, attempt],
  );
  const [answered, setAnswered] = useState<{ ask: object; now: LoopbackPort }>();
  useEffect(() => {
    if (!ask) return;
    let gone = false;
    let end: (() => void) | undefined;
    const now = (now: LoopbackPort) => !gone && setAnswered({ ask, now });
    const failed = (why: unknown) =>
      now({
        kind: "failed",
        problem: problemOf(why),
        again: () => setAttempt((count) => count + 1),
      });
    ask.host.forward(ask.id, ask.installation, ask.port, failed).then((forward) => {
      if (gone) return forward.end();
      end = forward.end;
      now(at(forward.port));
    }, failed);
    return () => {
      gone = true;
      end?.();
    };
  }, [ask]);
  if (port === undefined) return NONE;
  if (!away) return at(port);
  if (!host || id === undefined) return UNAVAILABLE;
  if (!inSight) return NONE;
  return ask && answered?.ask === ask ? answered.now : OPENING;
}
