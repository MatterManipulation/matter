// What the build derives from a quark's Effect schemas, with no host: the
// strict JSON Schema manifests and tools carry, and each contract member's
// fingerprint. The build reads these.

import { createHash } from "node:crypto";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { type AnyCodedErrorClass, sentFields } from "../coded-error.ts";
import { contractOf } from "../public-interface.ts";
import { type AnyMethodRef, type AnyService, type AnyStateRef, SERVICE } from "../service.ts";
import { isSchemaKeyword, mapJsonSchema } from "./json-schema-walk.ts";
import { SCHEMA_ANNOTATIONS } from "./schema-annotations.ts";
import { wireRefusal } from "./wire-json-schema.ts";

/** The JSON Schema of what crosses the wire, strict: an unknown key fails,
 * as Matter's decoding does. Throws, naming the part, for a schema that
 * isn't plain JSON. */
export function wireJsonSchema(schema: Schema.Constraint, what: string) {
  const reason = wireRefusal(SchemaAST.toEncoded(schema.ast), what);
  if (reason) throw new TypeError(reason);
  return Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" });
}

/** Sorted keys, and nothing else changed: a literal, an enum or `required`. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sorted(record[key])]),
  );
}

/** A JSON Schema without its annotations, by keyword: a property named
 * `title`, or a literal holding one, stays. */
const shape = (schema: unknown): unknown =>
  mapJsonSchema(
    schema,
    (node) =>
      Object.fromEntries(
        Object.entries(node)
          .filter(([key]) => !SCHEMA_ANNOTATIONS.has(key))
          .map(([key, value]) => {
            // The order fields are written in never counts.
            if (key === "required" && Array.isArray(value)) return [key, [...value].sort()];
            return [key, isSchemaKeyword(key) ? value : sorted(value)];
          }),
      ),
    "",
    { sorted: true },
  );

/** A wire shape's schemas, each without annotations. */
const shapes = (wire: Record<string, ReturnType<typeof wireJsonSchema>>) =>
  Object.fromEntries(
    Object.entries(wire).map(([part, document]) => [
      part,
      { schema: shape(document.schema), definitions: shape({ definitions: document.definitions }) },
    ]),
  );

const hash = (wire: Record<string, ReturnType<typeof wireJsonSchema>>) =>
  createHash("sha256")
    .update(JSON.stringify(shapes(wire)))
    .digest("hex");

/** A method's failures as they cross the wire (`sentFields`). */
const sentErrors = (errors: readonly AnyCodedErrorClass[]) => Schema.Union(errors.map(sentFields));

/** What a method that takes nothing takes: an empty object, as agents send
 * one. (Effect writes `Struct({})` as any value but null.) */
const NO_INPUT = {
  dialect: "draft-2020-12",
  schema: { type: "object", properties: {}, additionalProperties: false },
  definitions: {},
} as const;

/** A method's wire shapes: what it takes, answers and fails with. A method
 * that answers nothing has no output. */
function methodWire(ref: AnyMethodRef) {
  const at = `${ref.service}.${ref.member}`;
  const { input, output, errors } = ref.spec;
  return {
    input:
      input && Object.keys(input).length
        ? wireJsonSchema(Schema.Struct(input), `${at}'s input`)
        : NO_INPUT,
    ...(output ? { output: wireJsonSchema(output, `${at}'s output`) } : {}),
    ...(errors?.length ? { errors: wireJsonSchema(sentErrors(errors), `${at}'s errors`) } : {}),
  };
}

function membersOf(service: AnyService): (AnyStateRef | AnyMethodRef)[] {
  return Object.keys(service[SERVICE].members).map(
    (member) =>
      (service as unknown as Record<string, AnyStateRef | AnyMethodRef>)[member] as
        | AnyStateRef
        | AnyMethodRef,
  );
}

/**
 * Each member of a contract version with its fingerprint: SHA-256, in hex,
 * of its wire shape (a method's input, output and errors, a state member's
 * schema) as strict JSON Schema, without annotations and with every object's
 * keys sorted. A consumer fits while every member it was built against has
 * the same fingerprint, so adding a member changes no other's. Permissions
 * and deadlines are policy, not shape.
 */
export function memberFingerprints(version: AnyService): Record<string, string> {
  if (!contractOf(version)) throw new TypeError(`${version[SERVICE].name} is no contract version`);
  return Object.fromEntries(
    membersOf(version).map((ref) => [
      ref.member,
      hash(
        ref.kind === "state"
          ? { state: wireJsonSchema(ref.schema, `${ref.service}.${ref.member}`) }
          : methodWire(ref),
      ),
    ]),
  );
}
