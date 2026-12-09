import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { QuarkIdentity } from "../contract/quark-identity.ts";
import type { ConfirmationResolution } from "../sdk/confirmations.js";

/**
 * The one capability to answer a card waiting for the person, apart from
 * `Confirmations`, which only asks. The door's handlers alone require it,
 * and only a connection of the person's own reaches them: Matter's window's,
 * by its ticket, or a paired device's, by its session. A quark process, the
 * MCP endpoint or any layer of the host can ask the person, but has no way
 * to name this, so it can never answer for them.
 */
export class ConfirmationAnswers extends Context.Service<
  ConfirmationAnswers,
  {
    /** The person's answer to a card still waiting: true when that card's own
     * rules take it (`outcomeOfAnswer`) and it was still unanswered. On
     * Matter's card turning an allowed action on, `allow` writes their
     * answer to the switch first, only while it is still undecided, true when
     * it wrote: on at a yes, off at Keep off; without it, such a card isn't
     * answered. A yes its agent no longer stands for fails (`AGENT_CHANGED`). */
    readonly resolve: (
      resolution: ConfirmationResolution,
      allow?: (
        identity: QuarkIdentity,
        permission: string,
        allowed: boolean,
      ) => Effect.Effect<boolean, Error>,
    ) => Effect.Effect<boolean, Error>;
  }
>()("@matter/ConfirmationAnswers") {}
