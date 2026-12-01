import { Icon, Tooltip } from "@matter/ui";
import { Fragment, useEffect, useState } from "react";
import { toast } from "sonner";
import { copyText } from "../../../ui/copy.ts";

/** How long "Copied" shows before the button reads as it did. */
const COPIED_MS = 1500;

/** Copies `text` to the clipboard, and says so for a moment. */
export function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const back = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(back);
  }, [copied]);
  return {
    copied,
    copy: () =>
      void copyText(text).then(
        () => setCopied(true),
        () => toast.error("Matter couldn't copy it."),
      ),
  };
}

/** A text to copy whole, an address or a command, as it reads in its line
 * (or as `shown`, an address without its scheme), with a small copy button
 * right after it. It breaks only where the line can't hold it: between
 * words, and inside one, after a dot, only when that word alone is wider
 * than the line; the button stays with its last part. */
export function Copyable({
  text,
  shown = text,
  label,
}: {
  text: string;
  shown?: string;
  label: string;
}) {
  const words = shown.split(" ");
  return (
    <span className="devices-copyable">
      {words.map((word, at) => {
        const pieces = word.split(/(?<=\.)/u);
        const end = at === words.length - 1 ? pieces.pop() : undefined;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a text's words, fixed while it shows.
          <Fragment key={at}>
            {at > 0 && " "}
            <span className="devices-copyable-word">
              {pieces.map((piece, of) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a word's pieces, fixed while it shows.
                <Fragment key={of}>
                  {piece}
                  <wbr />
                </Fragment>
              ))}
              {end !== undefined && (
                <span className="devices-copyable-end">
                  {end}
                  <CopyButton text={text} label={label} />
                </span>
              )}
            </span>
          </Fragment>
        );
      })}
    </span>
  );
}

/** The small button that copies `text`: its face a tick for a moment once
 * copied. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const { copied, copy } = useCopy(text);
  return (
    <Tooltip label={copied ? "Copied" : label}>
      <button
        type="button"
        className="devices-copy-button"
        aria-label={copied ? "Copied" : label}
        data-copied={copied ? "" : undefined}
        onClick={copy}
      >
        <Icon name={copied ? "check" : "copy"} />
      </button>
    </Tooltip>
  );
}
