import { contractOf } from "../public-interface.ts";
import { type AnyService, SERVICE } from "../service.ts";

/**
 * Refuses a contract version whose declared provider isn't the quark whose
 * contract package exports it (`matterQuark` in that package.json, as
 * `contractOwners` reads it): the name in `publicInterface({ provider })` is
 * what types tell apart, and this keeps it true.
 */
export function checkProvider(version: AnyService, packageOwner: string): void {
  const contract = contractOf(version);
  if (!contract) throw new TypeError(`${version[SERVICE].name} is no contract version`);
  if (contract.provider !== packageOwner)
    throw new TypeError(
      `${contract.name} names ${contract.provider} as its provider, but it is ${packageOwner}'s contract: publicInterface({ provider: "${packageOwner}", name: "${contract.name}" }, …)`,
    );
}
