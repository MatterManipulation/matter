import type { MatterState, QuarkDescriptor, QuarkManifest } from "../sdk/contracts.ts";
import { shellRoute } from "../sdk/shell-hook.ts";

/** Minimal valid JSON Schema object for an operation on the wire: the renderer
 * never reads parameter schemas (agents read the full manifest on the server). */
const EMPTY_OBJECT_SCHEMA: QuarkManifest["operations"][number]["inputSchema"] = {
  type: "object",
};

/** One operation as a window reads it: identity, display title, write-intent
 * flag, permission group, card and picture routing — without agent-only
 * `inputSchema`, `outputSchema`, `annotations`, `execution`, `icons`, `_meta`,
 * or long prompt descriptions. */
const wireOperation = (
  operation: QuarkManifest["operations"][number],
): QuarkManifest["operations"][number] => ({
  name: operation.name,
  title: operation.title,
  effect: operation.effect,
  description: operation.title,
  service: operation.service,
  member: operation.member,
  inputSchema: EMPTY_OBJECT_SCHEMA,
  ...(operation.permission !== undefined ? { permission: operation.permission } : {}),
  ...(operation.card !== undefined ? { card: operation.card } : {}),
  ...(operation.picturesFor !== undefined ? { picturesFor: operation.picturesFor } : {}),
});

/** A quark's manifest as a window reads it: strips server-only service method
 * schemas (preserving only the empty `<id>.shell` marker `shellServing` checks
 * for Run on conversation code blocks), interface fingerprints, agent skills,
 * dependency fingerprints, package file lists, secret declarations, and tool
 * JSON schemas while keeping every field the renderer, settings UI, window
 * frame, and runtime checks read. */
const wireManifest = (manifest: QuarkManifest): QuarkManifest => {
  const {
    services,
    exports: _exports,
    skills: _skills,
    optionalDependencies: _optionalDependencies,
    files: _files,
    secrets: _secrets,
    operations,
    ...rest
  } = manifest;
  const route = shellRoute(manifest.id);
  const shellMarker =
    services && Object.hasOwn(services, route) ? { services: { [route]: {} } } : {};
  return {
    ...rest,
    ...shellMarker,
    operations: operations.map(wireOperation),
  };
};

const wireQuark = (quark: QuarkDescriptor): QuarkDescriptor => ({
  ...quark,
  manifest: wireManifest(quark.manifest),
});

/** `MatterState` shaped for the door wire (`matter.state` and
 * `matter.subscribe`): omits server-only manifest bulk so every window
 * snapshot and state push stays small over tailnets and mobile links. */
export const wireMatterState = (state: MatterState): MatterState => ({
  ...state,
  quarks: state.quarks.map(wireQuark),
});
