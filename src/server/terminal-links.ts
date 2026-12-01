import { createInterface } from "node:readline";
import type { PairingAsked } from "../door/devices.ts";
import type { DevicesReach } from "../sdk/devices.ts";
import { problemOf } from "../sdk/problems.ts";

/** A stream that may be a terminal, as Node's own are. */
type Maybe<S> = S & { readonly isTTY?: boolean };

/** What Enter does, before the first link. */
const PROMPT = "Press Enter for a pairing link.\n";

/** The terminal's yes for a device that opened its link, until `signal`
 * says the ask ended: two minutes passed, or the device stopped waiting. */
export type TerminalAsks = (asked: PairingAsked, signal: AbortSignal) => Promise<boolean>;

/** What the terminal asks before a device that opened its link is let in. */
const question = ({ name, code }: PairingAsked) =>
  `Pair ${name}? Only if it is your device and its screen shows the code ${code}: y and Enter to pair\n`;
/** What it says when the device is kept out, and what Enter does then. */
const REFUSED = `Not paired.\n${PROMPT}`;
const UNANSWERED = `Not paired: two minutes passed, or the device stopped waiting.\n${PROMPT}`;

/** What one try at a link prints: the link, what to do with it and what
 * Enter does, or why none could be made and that Enter tries again. */
const shown = (link: () => Promise<string>) =>
  link().then(
    (made) =>
      `Pair a device: ${made}\nOpen it on the device within five minutes: it works once. Enter makes a new one in its place.\n`,
    (error: unknown) => {
      const { message, guidance } = problemOf(error);
      return [message, guidance, "Press Enter to try again."]
        .filter(Boolean)
        .join("\n")
        .concat("\n");
    },
  );

/**
 * Pairing links for a server started from a terminal, only while a person
 * is at it: when `input` and `output` are both a terminal, it says Enter
 * makes a link, and at each Enter prints one made by `link`, which replaces
 * the last; a link that can't be made prints why in its place, and Enter
 * tries again. A device that opens one is let in only at the terminal's
 * `y`: the next line answers the question, anything else refuses. When
 * either is not a terminal (a service, a pipe, a log), or `reach`, read as
 * the server started, is a step no link can be made before or Funnel on for
 * Matter's address, it prints nothing and reads nothing: a link never
 * reaches a file. Answers what stops it.
 */
export function pairAtTerminal(
  input: Maybe<NodeJS.ReadableStream>,
  output: Maybe<NodeJS.WritableStream>,
  reach: DevicesReach,
  link: (asks: TerminalAsks) => Promise<string>,
): () => void {
  if (
    !input.isTTY ||
    !output.isTTY ||
    reach.kind === "step" ||
    reach.kind === "funnel" ||
    reach.kind === "taken" ||
    reach.kind === "unknown"
  )
    return () => {};
  let stopped = false;
  /** What the next line answers, while a device waits on the terminal. */
  let answer: ((line: string) => void) | undefined;
  const asks: TerminalAsks = (asked, signal) =>
    new Promise((settled) => {
      // One device at a time: while one waits on the terminal, another is
      // refused, so the next line can only answer the question on screen.
      if (stopped || signal.aborted || answer !== undefined) return settled(false);
      const ended = () => {
        if (answer === mine) {
          answer = undefined;
          if (!stopped) output.write(UNANSWERED);
        }
        settled(false);
      };
      const mine = (line: string) => {
        answer = undefined;
        signal.removeEventListener("abort", ended);
        const yes = line.trim().toLowerCase() === "y";
        if (!yes && !stopped) output.write(REFUSED);
        settled(yes);
      };
      answer = mine;
      signal.addEventListener("abort", ended, { once: true });
      output.write(question(asked));
    });
  // One at a time, in the order asked: each Enter's link after the last's.
  let last = Promise.resolve();
  const next = () => {
    last = last.then(async () => {
      const text = await shown(() => link(asks));
      if (!stopped) output.write(text);
    });
  };
  // Lines as the terminal gives them, Ctrl-C still its signal.
  const lines = createInterface({ input, terminal: false });
  lines.on("line", (line) => (answer ? answer(line) : next()));
  output.write(PROMPT);
  return () => {
    stopped = true;
    lines.close();
  };
}
