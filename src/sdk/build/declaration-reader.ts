import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import * as Schema from "effect/Schema";
import { QUARK, type QuarkDefinition } from "../backend/quark.ts";
import { Forks } from "../backend/services.ts";
import { CARD_META } from "../cards.ts";
import type { QuarkManifest } from "../contracts.ts";
import { failureOf } from "../errors.ts";
import { isHostPackage } from "../host-packages.ts";
import { KIT } from "../kit-version.ts";
import { timeoutMs } from "../limits.ts";
import { ASKS_THE_PERSON } from "../matter-names.ts";
import { routeOf } from "../public-interface.ts";
import {
  type AnyFollowRef,
  type AnyMethodRef,
  type AnyService,
  type AnyStateRef,
  SERVICE,
} from "../service.ts";
import { hearDeclaredSettings, settingsService } from "../settings.ts";
import { PERMISSION_META, TIMEOUT_META, toolName } from "../tool-names.ts";
import { checkUsedContractOwners } from "./contract-owners.ts";
import { contractsOf } from "./declared-contracts.ts";
import { validateToolSchema } from "./validate-tool-json-schema.ts";
import { checkStateSchema, inputJsonSchema, outputJsonSchema } from "./wire-json-schema.ts";

type Operation = QuarkManifest["operations"][number];
type Methods = NonNullable<QuarkManifest["services"]>;

/** The agent tool a method is too: served by the method itself, under its route. */
function operationOf(
  quarkId: string,
  route: string,
  ref: AnyMethodRef,
  input: Record<string, unknown>,
  deadline: number | undefined,
): Operation | undefined {
  const { tool, permission } = ref.spec;
  if (!tool) return undefined;
  const name = toolName(quarkId, ref.member);
  const problem = validateToolSchema(input, "input");
  if (problem) throw new Error(`${name}: ${problem}`);
  if (tool.read && tool.asks)
    throw new Error(
      `${route}.${ref.member} is a tool that only reads and asks the person: a read asks nothing, so drop read or asks`,
    );
  if (tool.read && tool.destructive)
    throw new Error(
      `${route}.${ref.member} is a tool that only reads and destroys: a read changes nothing, so drop read or destructive`,
    );
  const meta = {
    ...(permission ? { [PERMISSION_META]: permission } : {}),
    ...(deadline === undefined ? {} : { [TIMEOUT_META]: deadline }),
    ...(tool.card ? { [CARD_META]: tool.card.name } : {}),
    // The mode asks nothing more of it (`askingTools`).
    ...(tool.asks ? { [ASKS_THE_PERSON]: true } : {}),
  };
  return {
    name,
    title: tool.title,
    description: tool.description,
    inputSchema: input as Operation["inputSchema"],
    // A card draws the call's structured result, which is an object.
    ...(tool.card ? { outputSchema: cardResult(ref.output, `${route}.${ref.member}`) } : {}),
    annotations: {
      readOnlyHint: tool.read === true,
      openWorldHint: tool.outside === true,
      ...(tool.read ? {} : { destructiveHint: tool.destructive === true }),
    },
    ...(Object.keys(meta).length ? { _meta: meta } : {}),
    effect: tool.read ? "read" : "write",
    ...(permission ? { permission } : {}),
    ...(deadline === undefined ? {} : { timeoutMs: deadline }),
    ...(tool.card ? { card: tool.card.name } : {}),
    ...(tool.describes ? { describes: true as const } : {}),
    ...(tool.ownAgents ? { ownAgents: true as const } : {}),
    ...(tool.picturesFor === "agent" ? { picturesFor: "agent" as const } : {}),
    service: route,
    member: ref.member,
  };
}

function cardResult(output: Schema.Constraint, what: string): Operation["outputSchema"] {
  const schema = outputJsonSchema(output, what);
  if (schema.type !== "object")
    throw new Error(
      `${what} shows a card, which draws its answer as the call's structured result: answer an object (Schema.Struct)`,
    );
  return schema as Operation["outputSchema"];
}

function checkedParams(schema: import("../views.ts").PlaceRef["params"], params: unknown) {
  Schema.decodeUnknownSync(schema)(params, { onExcessProperty: "error" });
  return params;
}

/** What the manifest says of the quark's methods, from the definition
 * `src/index.ts` default-exports: each method's route, input and policy, and
 * each method that is an agent tool too. Live state isn't called, so it has
 * none. */
function declarationsOf(
  quarkId: string,
  loaded: unknown,
  declared: ReturnType<typeof hearDeclaredSettings>,
) {
  if (typeof loaded !== "object" || loaded === null || !(QUARK in loaded))
    throw new Error(
      `${quarkId}: src/index.ts must default-export defineQuark({ … }) from @matter/sdk/backend`,
    );
  const services: Methods = {};
  const operations: Operation[] = [];
  const definition = loaded as QuarkDefinition;
  // A setting Matter doesn't list has no row and no value: its window's read fails.
  const listed = new Set<unknown>(Object.values(definition.settings));
  for (const ref of declared.flatMap((settings) => Object.values(settings)))
    if (!listed.has(ref))
      throw new Error(
        `${quarkId}: the setting "${ref.key}" is declared but not one of defineQuark's settings: add it to defineQuark({ settings })`,
      );
  const settings = settingsService(definition.settings);
  for (const service of [
    ...definition.services,
    ...(settings ? [settings] : []),
  ] as readonly AnyService[]) {
    const { members } = service[SERVICE];
    const route = routeOf(quarkId, service);
    const methods: Methods[string] = {};
    for (const member of Object.keys(members)) {
      const ref = (service as unknown as Record<string, AnyMethodRef | AnyStateRef | AnyFollowRef>)[
        member
      ];
      const what = `${route}.${member}`;
      if (ref?.kind === "state") checkStateSchema(ref.schema, what);
      if (ref?.kind === "follow") {
        checkStateSchema(ref.schema, what);
        const fields = Object.keys(ref.spec.input).length;
        methods[member] = { input: inputJsonSchema(ref.input, fields, what), follow: true };
      }
      if (ref?.kind !== "method") continue;
      const input = inputJsonSchema(ref.input, Object.keys(ref.spec.input ?? {}).length, what);
      const deadline =
        ref.spec.timeout === undefined ? undefined : timeoutMs(ref.spec.timeout, what);
      methods[member] = {
        input,
        ...(deadline === undefined ? {} : { timeoutMs: deadline }),
        ...(ref.spec.permission ? { permission: ref.spec.permission } : {}),
      };
      const operation = operationOf(quarkId, route, ref, input, deadline);
      if (operation) operations.push(operation);
    }
    // Every service its quark serves, a state's alone with no method too.
    services[route] = methods;
  }
  return {
    declarations: {
      ...contractsOf(quarkId, loaded as QuarkDefinition),
      builtWith: KIT,
      ...(Object.keys(services).length ? { services } : {}),
      settingRows: Object.values(definition.settings).map(({ key, spec }) => {
        const {
          default: _default,
          options: _options,
          key: _key,
          required: _required,
          ...row
        } = spec.row as unknown as Record<string, unknown>;
        return {
          key,
          kind: spec.kind,
          ...row,
          ...("schema" in spec
            ? { default: spec.default, ...(spec.options ? { options: spec.options } : {}) }
            : {
                secret: spec.key,
                ...(spec.required === undefined ? {} : { required: spec.required }),
              }),
        };
      }),
      commands: Object.values(definition.commands).map(({ key, spec }) => ({
        key,
        title: spec.title,
        keys: spec.keys,
        ...(spec.inFields ? { inFields: true } : {}),
        ...(spec.run
          ? {
              action: {
                run: {
                  // By its ref's own service, a contract version's `counter@1`.
                  service: `${quarkId}.${spec.run.service}`,
                  member: spec.run.member,
                },
              },
            }
          : spec.open
            ? {
                action: {
                  open: spec.open.view.name,
                  params: checkedParams(spec.open.view.params, spec.open.params ?? {}),
                },
              }
            : {}),
      })),
      ...((loaded as QuarkDefinition).services.some(
        (service) => service[SERVICE].name === Forks[SERVICE].name,
      )
        ? { forks: true }
        : {}),
    },
    operations,
  };
}

const request = Schema.Struct({
  bundle: Schema.String,
  quarkId: Schema.String,
  /** The build bundled each contract package the backend imports beside it
   * (`contracts`), so a used version found in none was pasted in. Matter's
   * own tests read bundles of their own making, which don't. */
  checkContracts: Schema.optionalKey(Schema.Boolean),
});
export type DeclarationRequest = typeof request.Type;

// The bundle leaves the host packages out, as the quark process's does:
// they are this reader's own copy, so the schemas the bundle declares are
// ones it reads (`HOST_PACKAGES`).
registerHooks({
  resolve: (specifier, context, next) =>
    isHostPackage(specifier)
      ? next(specifier, { ...context, parentURL: import.meta.url })
      : next(specifier, context),
});
// Keeps an awaited import alive; if its builder ends, it cannot leave this group behind.
process.once("disconnect", () => {
  if (process.platform === "win32") process.exit(1);
  else process.kill(-process.pid, "SIGKILL");
});
process.once("message", async (message) => {
  try {
    const { bundle, quarkId, checkContracts } = Schema.decodeUnknownSync(request)(message);
    const declared = hearDeclaredSettings();
    const { default: definition, contracts = [] } = await import(pathToFileURL(bundle).href);
    const value = declarationsOf(quarkId, definition, declared);
    if (checkContracts) checkUsedContractOwners(definition, contracts);
    process.send?.({ kind: "read", value });
  } catch (error) {
    process.send?.({ kind: "failed", error: failureOf(error) });
  }
});
