import { useCallback, useRef, useState } from "react";
import { type Problem, problemOf } from "../../sdk/errors.ts";

/** What a page last read of main: being read, read, or why not. `again`: a
 * newer answer is on its way, so what this one lacks may be in it. */
export type Reading<A> =
  | { readonly state: "reading" }
  | { readonly state: "read"; readonly value: A; readonly again: boolean }
  | { readonly state: "failed"; readonly problem: Problem };

/** Reads `read` again on each call, showing only the latest answer. */
export function useReading<A>(read: () => Promise<A>) {
  const [reading, setReading] = useState<Reading<A>>({ state: "reading" });
  const reads = useRef(0);
  const again = useCallback(() => {
    reads.current += 1;
    const at = reads.current;
    setReading((last) => (last.state === "read" ? { ...last, again: true } : last));
    read().then(
      (value) => at === reads.current && setReading({ state: "read", value, again: false }),
      (cause) => at === reads.current && setReading({ state: "failed", problem: problemOf(cause) }),
    );
  }, [read]);
  return [reading, again] as const;
}
