import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type KeyedListeners, keyedListeners, type Listeners, listeners } from "../listeners.ts";
import type { OwnAgentEvent } from "../sdk/agent-journal.ts";

/** One of a quark's agents, by its installation and key. */
export interface QuarkAgentKey {
  readonly installation: string;
  readonly key: string;
}

/**
 * What main tells each quark's run, which it must have heard before the
 * change returns: a secret set, by the run's identity (`identityKey`); its
 * agents' news, by installation; that how an agent works may have changed;
 * and that one of a quark's agents was deleted, which the quarks it called
 * hear (`CallAgents`). Each run hears its own for as long as it lasts.
 */
export class MainNews extends Context.Service<
  MainNews,
  {
    readonly secretSets: KeyedListeners<string>;
    readonly agentNews: KeyedListeners<OwnAgentEvent>;
    readonly agentsChanged: Listeners<boolean>;
    readonly agentDeleted: Listeners<QuarkAgentKey>;
  }
>()("@matter/MainNews") {
  static readonly layer = Layer.effect(
    MainNews,
    Effect.sync(() =>
      MainNews.of({
        secretSets: keyedListeners(),
        agentNews: keyedListeners(),
        agentsChanged: listeners(),
        agentDeleted: listeners(),
      }),
    ),
  );
}
