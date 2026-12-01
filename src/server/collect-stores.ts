import * as Effect from "effect/Effect";
import { Permissions } from "../home/permissions.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { QuarkSecrets } from "../home/secrets.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { Agent } from "./agent.ts";
import { AgentSecrets } from "./agent-secrets.ts";
import { Confirmations } from "./confirmations.ts";
import { QuarkNotices } from "./quark-notifications.ts";
import { Scheduler } from "./scheduler.ts";

class CleanupHeld extends matterFailure<CleanupHeld>()("INSTALLATION_CLEANUP_FAILED", {
  message: "A removed quark is still running, so its data isn't cleared yet.",
  guidance: "Restart Matter to finish removing it.",
}) {}

/**
 * Lets go of what every store keeps for a quark no longer installed: its
 * waiting confirmations, the secrets asked for it, its secrets, allowed
 * actions, agents, schedules and notifications, in that order. Only once
 * none of its processes runs (`held`, the installations whose host still
 * holds a process): before, a store it still writes would be collected
 * under it, so nothing is collected at all.
 */
export const collectStores = Effect.fn("collectStores")(function* (
  installed: readonly InstalledQuark[],
  held: readonly string[],
) {
  const has = (installation: string) =>
    installed.some((quark) => quark.installation === installation);
  if (held.some((installation) => !has(installation))) return yield* Effect.fail(new CleanupHeld());
  const confirmations = yield* Confirmations;
  for (const request of yield* confirmations.snapshot)
    if (request.requester.installation && !has(request.requester.installation))
      yield* confirmations.closeInstallation(request.requester.installation);
  yield* AgentSecrets.use((secrets) => secrets.changed(installed));
  yield* QuarkSecrets.use((secrets) => secrets.collect(has));
  yield* Permissions.use((switches) => switches.collect(has));
  yield* Agent.use((agent) =>
    agent.quarksInstalled(installed.map(({ installation }) => installation)),
  );
  yield* Scheduler.use((scheduler) => scheduler.collect);
  yield* QuarkNotices.use((notices) => notices.collect(has));
  yield* Permissions.use((switches) => switches.keepDeclared(installed));
});
