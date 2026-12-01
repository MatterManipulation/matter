// Matter waiting, said: its stepping dots and the one line a wait is said in,
// wherever it is said. No state and no context of its own, so the shell may
// import it by path (biome.json).
import type { HTMLAttributes, ReactNode } from "react";
import { useShownWait, WAIT_SHOWN_AFTER_MS } from "./shown-wait.ts";

/** Matter's three dots that step while something runs: `label` names what
 * runs, for a screen reader; without one they stand beside words that do. */
export function WorkingDots({ label }: { label?: string | undefined }) {
  return (
    <span
      className="matter-working"
      {...(label === undefined ? { "aria-hidden": true } : { role: "status", "aria-label": label })}
    >
      <i />
      <i />
      <i />
    </span>
  );
}

/** A wait's phrase ends in "…" wherever it is said (an agent's answer, a
 * row that isn't drawn); where Matter draws it, the dots take the ellipsis'
 * place: in its waiting line, or inline, as a row's words (`WaitingWords`). */
const withoutEllipsis = (words: ReactNode): ReactNode =>
  typeof words === "string" && words.endsWith("…") ? words.slice(0, -1) : words;

/** A wait's words inline, the stepping dots in their ellipsis' place. */
export function WaitingWords({ children }: { children: ReactNode }) {
  return (
    <>
      {withoutEllipsis(children)}
      <WorkingDots />
    </>
  );
}

/**
 * Matter waiting, said: its words and the stepping dots after them, quiet,
 * where what it waits for will appear. It shows by the one timing rule
 * (`useShownWait`): through the delay its room is kept, empty, so nothing
 * moves as it shows, and what it waited for takes its place. `atOnce` for a
 * line that goes on from one already on screen.
 */
export function WaitingLine({
  children,
  atOnce = false,
  className,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { children: ReactNode; atOnce?: boolean }) {
  const shown = useShownWait(true, atOnce ? 0 : WAIT_SHOWN_AFTER_MS) !== null;
  return (
    <div
      role="status"
      {...rest}
      className={["matter-list-state", className].filter(Boolean).join(" ")}
      data-tone="loading"
      data-waiting={shown ? undefined : ""}
      // Unsaid until it shows, as it is unseen.
      {...(shown ? {} : { "aria-hidden": true })}
    >
      <WaitingWords>{children}</WaitingWords>
    </div>
  );
}
