import * as Result from "effect/Result";
import * as SchemaIssue from "effect/SchemaIssue";
import type { Question } from "./agent-questions.ts";
import { urlSchema } from "./url-schema.ts";

const dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;

import * as Schema from "effect/Schema";

import { stripObject } from "./build/strip-object.ts";
import { noFields } from "./no-fields.ts";

/** The most fields one question shows, and options one field offers; a form
 * past them is declined whole. */
const FIELD_LIMIT = 20;

const OPTION_LIMIT = 50;

/** The longest answer of the person's own. */
const OWN_WORDS_MAX = 2_000;

/** The bounded answer envelope shared by trusted cards and quark agents;
 * `answerSchema` checks it against the question's exact fields. */
const pickedValues = Schema.Array(Schema.String.check(Schema.isMaxCodePoints(200)))
  .pipe(Schema.mutable)
  .check(Schema.isMaxLength(50));
const ownAnswer = Schema.String.check(Schema.isMaxCodePoints(OWN_WORDS_MAX));
/** The person's own words, where a choice takes them (`own`): told from an
 * option's value by their shape, never by their text. */
const ownWordsSchema = Schema.Struct({ own: ownAnswer });
/** What the person picked of several and their own words beside the picks. */
const picksAndWordsSchema = Schema.Struct({ picked: pickedValues, own: ownAnswer });
export const questionAnswerSchema = Schema.Record(
  Schema.String.check(Schema.isMaxCodePoints(100)),
  Schema.Union([
    Schema.String.check(Schema.isMaxCodePoints(10_000)),
    Schema.Finite,
    Schema.Boolean,
    pickedValues,
    ownWordsSchema,
    picksAndWordsSchema,
  ]),
);
/** The person's answer, by field key: a field's plain value, or their own
 * words where its field takes them. Each driver maps it to its engine's wire. */
export type QuestionAnswer = typeof questionAnswerSchema.Type;

const fieldBase = {
  key: Schema.String,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
  required: Schema.Boolean,
  secret: Schema.optionalKey(Schema.Literal(true)),
};
const questionOption = Schema.Struct({
  value: Schema.String,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
});
type QuestionOption = typeof questionOption.Type;
const fieldOptions = Schema.Array(questionOption).pipe(Schema.mutable);
/** The card's fields as the live journal carries them to its quark. */
export const questionFieldSchema = Schema.Union([
  Schema.Struct({
    ...fieldBase,
    kind: Schema.Literal("text"),
    format: Schema.optionalKey(Schema.Literals(["email", "uri", "date", "date-time"])),
    minLength: Schema.optionalKey(Schema.Finite),
    maxLength: Schema.optionalKey(Schema.Finite),
    pattern: Schema.optionalKey(Schema.String),
    default: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    ...fieldBase,
    kind: Schema.Literal("number"),
    integer: Schema.Boolean,
    minimum: Schema.optionalKey(Schema.Finite),
    maximum: Schema.optionalKey(Schema.Finite),
    default: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    ...fieldBase,
    kind: Schema.Literal("boolean"),
    default: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    ...fieldBase,
    kind: Schema.Literal("choice"),
    options: fieldOptions,
    default: Schema.optionalKey(Schema.String),
    own: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({
    ...fieldBase,
    kind: Schema.Literal("choices"),
    options: fieldOptions,
    minItems: Schema.optionalKey(Schema.Finite),
    maxItems: Schema.optionalKey(Schema.Finite),
    default: Schema.optionalKey(Schema.Array(Schema.String).pipe(Schema.mutable)),
    own: Schema.optionalKey(Schema.Literal(true)),
  }),
]);
/** One field of a question, as the card draws it and its answer is checked.
 * `own`: the person may answer in their own words, in place of a choice's
 * pick and beside the picks of several. `secret`: what they type is unseen,
 * and nothing of their answer is kept in the conversation. */
export type QuestionField = typeof questionFieldSchema.Type;

const words = {
  title: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxCodePoints(200)))),
  description: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxCodePoints(1_000)))),
};

const option = stripObject(
  Schema.Struct({
    const: Schema.String.check(Schema.isMaxCodePoints(200)),
    title: Schema.String.check(Schema.isMaxCodePoints(200)),
    description: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxCodePoints(1_000)))),
  }),
);

const count = Schema.optional(Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))));

const property = Schema.Union([
  stripObject(
    Schema.Struct({
      type: Schema.Literal("string"),
      ...words,
      default: Schema.optional(Schema.NullOr(Schema.String)),
      minLength: count,
      maxLength: count,
      pattern: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxCodePoints(500)))),
      format: Schema.optional(
        Schema.NullOr(Schema.Literals(["email", "uri", "date", "date-time"])),
      ),
      enum: Schema.optional(
        Schema.NullOr(
          Schema.mutable(Schema.Array(Schema.String.check(Schema.isMaxCodePoints(200))))
            .check(Schema.isMinLength(1))
            .check(Schema.isMaxLength(OPTION_LIMIT)),
        ),
      ),
      oneOf: Schema.optional(
        Schema.NullOr(
          Schema.mutable(Schema.Array(option))
            .check(Schema.isMinLength(1))
            .check(Schema.isMaxLength(OPTION_LIMIT)),
        ),
      ),
    }),
  ),
  stripObject(
    Schema.Struct({
      type: Schema.Literals(["number", "integer"]),
      ...words,
      default: Schema.optional(Schema.NullOr(Schema.Finite)),
      minimum: Schema.optional(Schema.NullOr(Schema.Finite)),
      maximum: Schema.optional(Schema.NullOr(Schema.Finite)),
    }),
  ),
  stripObject(
    Schema.Struct({
      type: Schema.Literal("boolean"),
      ...words,
      default: Schema.optional(Schema.NullOr(Schema.Boolean)),
    }),
  ),
  stripObject(
    Schema.Struct({
      type: Schema.Literal("array"),
      ...words,
      minItems: count,
      maxItems: count,
      default: Schema.optional(Schema.NullOr(Schema.mutable(Schema.Array(Schema.String)))),
      items: Schema.Union([
        stripObject(
          Schema.Struct({
            enum: Schema.mutable(Schema.Array(Schema.String.check(Schema.isMaxCodePoints(200))))
              .check(Schema.isMinLength(1))
              .check(Schema.isMaxLength(OPTION_LIMIT)),
          }),
        ),
        stripObject(
          Schema.Struct({
            anyOf: Schema.mutable(Schema.Array(option))
              .check(Schema.isMinLength(1))
              .check(Schema.isMaxLength(OPTION_LIMIT)),
          }),
        ),
      ]),
    }),
  ),
]);

/** An engine's form request (MCP's elicitation), as far as Matter shows one: a URL, a request scope or
 * a property type it doesn't know isn't one. */
const formRequest = stripObject(
  Schema.Struct({
    mode: Schema.Literal("form"),
    sessionId: Schema.String.check(Schema.isMinCodePoints(1)),
    message: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(4_000)),
    requestedSchema: stripObject(
      Schema.Struct({
        properties: Schema.optional(
          Schema.NullOr(
            Schema.Record(
              Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(100)),
              property,
            ).check(
              Schema.makeFilter((properties) => Object.keys(properties).length <= FIELD_LIMIT),
            ),
          ),
        ),
        required: Schema.optional(Schema.NullOr(Schema.mutable(Schema.Array(Schema.String)))),
      }),
    ),
  }),
);

const present = <T extends Record<string, unknown>>(fields: T) =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null && value !== undefined),
  ) as { [K in keyof T]?: NonNullable<T[K]> };

const optionsOf = (values: (typeof option.Type)[]): QuestionOption[] =>
  values.map((entry) => ({
    value: entry.const,
    title: entry.title,
    ...(entry.description ? { description: entry.description } : {}),
  }));

function fieldOf(
  key: string,
  schema: typeof property.Type,
  required: boolean,
): QuestionField | undefined {
  const common = {
    key,
    title: schema.title?.trim() || key,
    ...(schema.description ? { description: schema.description } : {}),
    required,
  };
  if (schema.type === "string") {
    if (schema.enum && schema.oneOf) return undefined;
    const options = schema.oneOf
      ? optionsOf(schema.oneOf)
      : schema.enum?.map((value) => ({ value, title: value }));
    if (options)
      return { ...common, kind: "choice", options, ...present({ default: schema.default }) };
    if (schema.pattern)
      try {
        new RegExp(schema.pattern, "u");
      } catch {
        return undefined;
      }
    return {
      ...common,
      kind: "text",
      ...present({
        format: schema.format,
        minLength: schema.minLength,
        maxLength: schema.maxLength,
        pattern: schema.pattern,
        default: schema.default,
      }),
    };
  }
  if (schema.type === "number" || schema.type === "integer")
    return {
      ...common,
      kind: "number",
      integer: schema.type === "integer",
      ...present({ minimum: schema.minimum, maximum: schema.maximum, default: schema.default }),
    };
  if (schema.type === "boolean")
    return { ...common, kind: "boolean", ...present({ default: schema.default }) };
  if (schema.type !== "array") return undefined;
  const options =
    "enum" in schema.items
      ? schema.items.enum.map((value) => ({ value, title: value }))
      : optionsOf(schema.items.anyOf);
  return {
    ...common,
    kind: "choices",
    options,
    ...present({ minItems: schema.minItems, maxItems: schema.maxItems, default: schema.default }),
  };
}

/** An engine's `elicitation/create` as a question Matter shows, or nothing
 * when it asks for what Matter doesn't show: then it is declined whole. */
export function questionOf(request: unknown): Question | undefined {
  const parsed = Schema.decodeUnknownResult(formRequest, { onExcessProperty: "error" })(request);
  if (!Result.isSuccess(parsed)) return undefined;
  const { sessionId, message, requestedSchema } = parsed.success;
  const properties = requestedSchema.properties ?? {};
  const required = new Set(requestedSchema.required ?? []);
  if ([...required].some((key) => !Object.hasOwn(properties, key))) return undefined;
  const fields: QuestionField[] = [];
  for (const [key, schema] of Object.entries(properties)) {
    const field = fieldOf(key, schema, required.has(key));
    if (!field) return undefined;
    fields.push(field);
  }
  return { sessionId, message, fields };
}

function textSchema(field: Extract<QuestionField, { kind: "text" }>) {
  let schema =
    field.format === "email"
      ? Schema.String.check(
          Schema.isPattern(
            /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/,
          ),
        )
      : field.format === "uri"
        ? urlSchema()
        : field.format === "date"
          ? Schema.String.check(Schema.isPattern(new RegExp(`^${dateSource}$`)))
          : field.format === "date-time"
            ? Schema.String.check(
                Schema.isPattern(
                  new RegExp(
                    `^${dateSource}T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)$`,
                  ),
                ),
              )
            : Schema.String;
  // A required text is answered with something.
  const least = Math.max(field.minLength ?? 0, field.required ? 1 : 0);
  if (least > 0) schema = schema.check(Schema.isMinCodePoints(least));
  if (field.maxLength !== undefined) schema = schema.check(Schema.isMaxCodePoints(field.maxLength));
  if (field.pattern) schema = schema.check(Schema.isPattern(new RegExp(field.pattern, "u")));
  return schema;
}

function valueSchema(field: QuestionField): Schema.Top {
  switch (field.kind) {
    case "text":
      return textSchema(field);
    case "number": {
      let schema = field.integer ? Schema.Int : Schema.Finite;
      if (field.minimum !== undefined)
        schema = schema.check(Schema.isGreaterThanOrEqualTo(field.minimum));
      if (field.maximum !== undefined)
        schema = schema.check(Schema.isLessThanOrEqualTo(field.maximum));
      return schema;
    }
    case "boolean":
      return Schema.Boolean;
    case "choice": {
      const pick = Schema.Literals(picks(field));
      return field.own ? Schema.Union([pick, Schema.Struct({ own })]) : pick;
    }
    case "choices": {
      const picked = Schema.mutable(Schema.Array(Schema.Literals(picks(field))));
      // Their own words count as one of the answers given.
      const counted = (words: 0 | 1) =>
        Schema.makeFilter(
          (all: readonly string[]) =>
            all.length + words >= (field.minItems ?? 0) &&
            all.length + words <= (field.maxItems ?? Number.POSITIVE_INFINITY),
        );
      const alone = picked.check(counted(0));
      return field.own
        ? Schema.Union([alone, Schema.Struct({ picked: picked.check(counted(1)), own })])
        : alone;
    }
  }
}

const picks = (field: { options: QuestionOption[] }) => field.options.map((entry) => entry.value);

/** Words of the person's own: some, trimmed, and no longer than Matter keeps. */
const own = Schema.Trimmed.check(Schema.isMinCodePoints(1)).check(
  Schema.isMaxCodePoints(OWN_WORDS_MAX),
);

/** What an answer to `fields` must be: the card checks it as the person
 * types, and the agent process again before the engine gets it. */
export function answerSchema(fields: readonly QuestionField[]) {
  if (!fields.length) return noFields as unknown as Schema.Codec<QuestionAnswer>;
  return Schema.Struct(
    Object.fromEntries(
      fields.map((field) => {
        const schema = valueSchema(field);
        return [field.key, field.required ? schema : Schema.optional(schema)];
      }),
    ),
  ) as unknown as Schema.Codec<QuestionAnswer>;
}

/** A question's fields as the card holds them while the person answers:
 * texts and numbers as typed; a choice as its value, "" for none, or their
 * own words as typed; several as the picks, with their own words where the
 * field takes them. */
export type QuestionDraft = Record<
  string,
  string | boolean | string[] | typeof ownWordsSchema.Type | typeof picksAndWordsSchema.Type
>;

/** The fields whose part of the answer doesn't fit, by key. */
export function unfitFields(fields: readonly QuestionField[], answer: QuestionAnswer): Set<string> {
  const checked = Schema.decodeUnknownResult(answerSchema(fields), {
    onExcessProperty: "error",
    errors: "all",
  })(answer);
  return new Set(
    Result.isSuccess(checked)
      ? []
      : SchemaIssue.makeFormatterStandardSchemaV1()(checked.failure.issue).issues.map((issue) =>
          String(issue.path?.[0] ?? ""),
        ),
  );
}
