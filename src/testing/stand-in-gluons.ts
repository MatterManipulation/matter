import { randomUUID } from "node:crypto";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { GluonAnswerInvalid } from "../quark-host/input-failures.ts";
import { type GluonRefRequest, undeclaredInterface } from "../quark-host/process-protocol.ts";
import { dependencyUnavailable } from "../sdk/dependency-unavailable.ts";
import { issuesText } from "../sdk/errors.ts";
import { GluonGone, GluonKindUnknown } from "../sdk/failures.ts";
import type { GluonRef } from "../sdk/gluons.ts";
import { gluonAnswerSchema } from "../sdk/gluons-schema.ts";
import { type AnyContractVersion, contractOf, routeOf } from "../sdk/public-interface.ts";
import type { ProviderItems } from "./api.ts";

/**
 * Main's answer to `Gluons.ref` in `startQuark`, from the providers a test
 * gives items of: what main checks, it checks (a route of a version the
 * quark uses, a kind the provider offers, an item there now) and it stamps
 * whose the item is, an installation for each provider.
 */
export function standInGluons(
  uses: readonly AnyContractVersion[],
  given: Readonly<Record<string, ProviderItems>> = {},
): (request: GluonRefRequest) => GluonRef {
  const installations = new Map<string, string>();
  return ({ provider, service, kind, id }) => {
    // Through a contract, one it uses; one an agent named needs none.
    const declared =
      service === undefined ||
      uses.some(
        (version) =>
          contractOf(version)?.provider === provider && routeOf(provider, version) === service,
      );
    if (!declared) throw undeclaredInterface(provider, service);
    const items = Object.hasOwn(given, provider) ? given[provider] : undefined;
    if (!items) throw dependencyUnavailable({ id: provider }, "unavailable", false);
    const { title, kinds } = items;
    const describe = Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;
    if (!describe)
      throw new GluonKindUnknown({ provider: title, kind, offered: Object.keys(kinds) });
    const answer = Schema.decodeUnknownResult(gluonAnswerSchema, { onExcessProperty: "error" })(
      describe(id),
    );
    if (!Result.isSuccess(answer))
      throw new GluonAnswerInvalid({ title, report: issuesText(answer.failure) });
    if ("gone" in answer.success) throw new GluonGone({ provider: title, kind, id });
    const installation = installations.get(provider) ?? randomUUID();
    installations.set(provider, installation);
    return { quark: { id: provider, installation, title }, kind, id, title: answer.success.title };
  };
}
