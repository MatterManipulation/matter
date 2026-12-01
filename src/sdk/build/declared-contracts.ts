import type { QuarkDefinition } from "../backend/quark.ts";
import type { QuarkManifest } from "../contracts.ts";
import { contractOf } from "../public-interface.ts";
import { memberFingerprints } from "./wire.ts";

/** The contract versions a quark serves (`exports`) and uses
 * (`optionalDependencies`), each member by its fingerprint, which provider
 * and consumer take from one function (`memberFingerprints`). */
export function contractsOf(
  quarkId: string,
  definition: Pick<QuarkDefinition, "services" | "uses">,
) {
  const exports: NonNullable<QuarkManifest["exports"]> = {};
  const optionalDependencies: NonNullable<QuarkManifest["optionalDependencies"]> = {};
  for (const service of definition.services) {
    const contract = contractOf(service);
    if (!contract) continue;
    if (contract.provider !== quarkId)
      throw new Error(`${quarkId} cannot serve ${contract.provider}'s contract`);
    const address = `${contract.provider}.${contract.name}`;
    exports[address] = { ...exports[address], [contract.version]: memberFingerprints(service) };
  }
  for (const service of definition.uses) {
    const contract = contractOf(service);
    if (!contract) throw new Error(`${quarkId} uses something that is no contract version`);
    const address = `${contract.provider}.${contract.name}`;
    const used = optionalDependencies[contract.provider] ?? {};
    if (used[address] && used[address].version !== contract.version)
      throw new Error(`${quarkId} uses two versions of ${address}`);
    used[address] = { version: contract.version, members: memberFingerprints(service) };
    optionalDependencies[contract.provider] = used;
  }
  return {
    ...(Object.keys(exports).length ? { exports } : {}),
    ...(Object.keys(optionalDependencies).length ? { optionalDependencies } : {}),
  };
}
