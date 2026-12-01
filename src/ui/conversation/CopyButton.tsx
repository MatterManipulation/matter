import { useEffect, useState } from "react";
import { copyText } from "../copy.ts";
import { byFinger, useHand } from "../hand.ts";
import { Tooltip } from "../Tooltip.tsx";
import { ActionIcon } from "./marks.tsx";

/** Where a copy stands: not asked, done a moment ago, or not done. */
type Copy = "ready" | "copied" | "failed";

/** What a copy that didn't happen says, beside the button. */
const UNCOPIED = "Couldn't copy. Select the text and copy it.";

/** Copies `text`, as a small button whose face turns to a tick for a moment
 * once it is copied, its name then "Copied". `text` may be asked for at the
 * press (a function, awaited then). Where the copy can't happen (the text
 * can't be had, the browser refuses it, or offers no clipboard, as a phone's
 * page may) the press throws nothing and a line beside the button says to
 * copy it by hand, until the next press: the caller keeps `text` selectable
 * where it shows it. `disabled` turns it off, as `Button`'s does. */
export function CopyButton({
  text,
  label,
  disabled,
}: {
  text: string | (() => string | Promise<string>);
  label: string;
  disabled?: boolean;
}) {
  const [copy, setCopy] = useState<Copy>("ready");
  const hand = useHand();
  useEffect(() => {
    if (copy !== "copied") return;
    const timer = setTimeout(() => setCopy("ready"), 1500);
    return () => clearTimeout(timer);
  }, [copy]);
  const copied = copy === "copied" && !disabled;
  return (
    <>
      <Tooltip label={copied ? "Copied" : "Copy"}>
        <button
          type="button"
          // The conversation's class on the button itself: its look holds in a quark's window too.
          className="matter-conversation conversation-icon-button"
          aria-label={copied ? "Copied" : label}
          data-copied={copied ? "" : undefined}
          disabled={disabled}
          onClick={(event) => {
            const finger = byFinger(event);
            setCopy("ready");
            Promise.resolve()
              .then(() => (typeof text === "string" ? text : text()))
              .then(copyText)
              .then(
                () => {
                  if (finger) hand.touched("tap");
                  setCopy("copied");
                },
                () => setCopy("failed"),
              );
          }}
        >
          <ActionIcon kind={copied ? "copied" : "copy"} />
        </button>
      </Tooltip>
      {copy === "failed" && (
        <span className="matter-copy-failed" role="alert">
          {UNCOPIED}
        </span>
      )}
    </>
  );
}
