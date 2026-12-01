import { waitingBack } from "@matter/ui/host";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { toast } from "sonner";
import { computersAtom, factsAtom } from "./computers.ts";

/** What a person reads as their waiting messages went back into their boxes:
 * how many, and why. */
const waitingBackLine = (count: number, why: string): string =>
  `${why}: ${count === 1 ? "your message waiting for it is" : `your ${count} messages waiting for it are`} back in ${count === 1 ? "its box" : "their boxes"}, not sent.`;

/**
 * Puts the person's messages waiting for a computer back into their boxes'
 * drafts, unsent, as that computer leaves the device's roster (removed here
 * by another way than Settings, which says so before it removes) or ends
 * this device's way in (`unpaired`), and says so: nothing of theirs is
 * dropped in silence. Mounted for the page's life, as the reaches are.
 */
export const waitingBackAtom = Atom.make((get) => {
  const { registry } = get;
  /** Each computer on the roster as last read, by its ID, with its name. */
  let listed = new Map<string, string>();
  get.addFinalizer(
    registry.subscribe(
      computersAtom,
      (said) => {
        if (!AsyncResult.isSuccess(said) || !said.value.ok) return;
        const now = new Map(said.value.computers.map(({ id, name }) => [id, name]));
        for (const [id, name] of listed)
          if (!now.has(id)) {
            const back = waitingBack(id);
            if (back) toast(waitingBackLine(back, `${name} was removed`));
          }
        listed = now;
      },
      { immediate: true },
    ),
  );
  const revoked = new Set<string>();
  get.addFinalizer(
    registry.subscribe(
      factsAtom,
      (facts) => {
        for (const id of revoked) if (facts[id]?.reach?.kind !== "unpaired") revoked.delete(id);
        for (const [id, { reach }] of Object.entries(facts))
          if (reach?.kind === "unpaired" && !revoked.has(id)) {
            revoked.add(id);
            const back = waitingBack(id);
            const name = listed.get(id) ?? "That computer";
            if (back) toast(waitingBackLine(back, `${name} no longer lets this device in`));
          }
      },
      { immediate: true },
    ),
  );
});

/** What Remove says first of a computer's messages waiting to send. */
export const waitingWords = (count: number): string =>
  count === 1
    ? "Its message waiting to send goes back into its box, not sent."
    : `Its ${count} messages waiting to send go back into their boxes, not sent.`;
