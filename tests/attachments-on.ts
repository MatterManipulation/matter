import * as ManagedRuntime from "effect/ManagedRuntime";
import { onTestFinished } from "vitest";
import type { Attachment } from "../src/sdk/attachments.ts";
import { Attachments } from "../src/server/attachments.ts";
import { onHome } from "./home.ts";

/** Main's attachments over `home`, as a Matter that starts there has them,
 * for a test or an owner that is still promise code: each one made is a
 * start, which clears what was attached and never sent, at its first use.
 * Rejects with the failure itself. */
export function attachmentsOn(home: string) {
  const runtime = ManagedRuntime.make(onHome(home, Attachments.layer));
  onTestFinished(() => runtime.dispose());
  return {
    /** Settles once it has started. */
    started: () => runtime.runPromise(Attachments),
    attach: (name: string, bytes: Uint8Array) =>
      runtime.runPromise(Attachments.use((each) => each.attach(name, bytes))),
    commit: (sent: readonly Attachment[]) =>
      runtime.runPromise(Attachments.use((each) => each.commit(sent))),
    copy: (id: string, name: string) =>
      runtime.runPromise(Attachments.use((each) => each.copy(id, name))),
  };
}
