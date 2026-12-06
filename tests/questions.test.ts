import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import {
  answerFrom,
  draftOf,
  type QuestionField,
  questionTitle,
  repliedOf,
} from "../src/sdk/agent-questions.ts";
import { answerSchema, questionOf, unfitFields } from "../src/sdk/agent-questions-schema.ts";
import { contextItemSchema } from "../src/sdk/context-items-schema.ts";

const asked = (properties: object, required: string[] = []) => ({
  mode: "form",
  sessionId: "s1",
  message: "Which database should the quark use?",
  requestedSchema: { type: "object", properties, required },
});

test("a form request becomes a question with each field it asks for", () => {
  const question = questionOf(
    asked(
      {
        name: { type: "string", title: "Name", maxLength: 40 },
        engine: {
          type: "string",
          title: "Engine",
          oneOf: [
            { const: "sqlite", title: "SQLite", description: "A file beside the quark." },
            { const: "pg", title: "Postgres" },
          ],
        },
        size: { type: "integer", minimum: 1, maximum: 10, default: 3 },
        backups: { type: "boolean", title: "Keep backups" },
        tags: { type: "array", items: { enum: ["a", "b"] }, maxItems: 2 },
      },
      ["name", "engine"],
    ),
  );
  expect(question).toEqual({
    sessionId: "s1",
    message: "Which database should the quark use?",
    fields: [
      { key: "name", title: "Name", required: true, kind: "text", maxLength: 40 },
      {
        key: "engine",
        title: "Engine",
        required: true,
        kind: "choice",
        options: [
          { value: "sqlite", title: "SQLite", description: "A file beside the quark." },
          { value: "pg", title: "Postgres" },
        ],
      },
      // A field with no title is named by its key.
      {
        key: "size",
        title: "size",
        required: false,
        kind: "number",
        integer: true,
        minimum: 1,
        maximum: 10,
        default: 3,
      },
      { key: "backups", title: "Keep backups", required: false, kind: "boolean" },
      {
        key: "tags",
        title: "tags",
        required: false,
        kind: "choices",
        options: [
          { value: "a", title: "a" },
          { value: "b", title: "b" },
        ],
        maxItems: 2,
      },
    ],
  });
});

test("a request Matter can't show isn't a question, so it is declined whole", () => {
  expect(questionOf({ ...asked({}), mode: "url", url: "https://example.com" })).toBeUndefined();
  expect(questionOf(asked({ file: { type: "file" } }))).toBeUndefined();
  expect(
    questionOf(
      asked({ pick: { type: "string", enum: ["a"], oneOf: [{ const: "a", title: "A" }] } }),
    ),
  ).toBeUndefined();
  expect(questionOf(asked({ code: { type: "string", pattern: "(" } }))).toBeUndefined();
  expect(questionOf(asked({ name: { type: "string" } }, ["missing"]))).toBeUndefined();
});

test("an answer must fit the question's fields, and nothing else", () => {
  const question = questionOf(
    asked(
      {
        name: { type: "string" },
        engine: { type: "string", enum: ["sqlite", "pg"] },
        size: { type: "integer", minimum: 1, maximum: 10 },
        email: { type: "string", format: "email" },
      },
      ["name", "engine"],
    ),
  );
  const answer = answerSchema(question?.fields ?? []);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(answer, { onExcessProperty: "error" })({
        name: "Books",
        engine: "pg",
        size: 3,
      }),
    ),
  ).toBe(true);
  // A required text is answered with something; an optional field may be left out.
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(answer, { onExcessProperty: "error" })({ name: "", engine: "pg" }),
    ),
  ).toBe(false);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(answer, { onExcessProperty: "error" })({ name: "Books" }),
    ),
  ).toBe(false);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(answer, { onExcessProperty: "error" })({
        name: "Books",
        engine: "mysql",
      }),
    ),
  ).toBe(false);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(answer, { onExcessProperty: "error" })({
        name: "Books",
        engine: "pg",
        size: 2.5,
      }),
    ),
  ).toBe(false);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(answer, { onExcessProperty: "error" })({
        name: "Books",
        engine: "pg",
        size: 11,
      }),
    ),
  ).toBe(false);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(answer, { onExcessProperty: "error" })({
        name: "Books",
        engine: "pg",
        email: "nope",
      }),
    ),
  ).toBe(false);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(answer, { onExcessProperty: "error" })({
        name: "Books",
        engine: "pg",
        other: 1,
      }),
    ),
  ).toBe(false);
});

test("a draft starts at the defaults, and an empty field is left out of the answer", () => {
  const fields =
    questionOf(
      asked(
        {
          name: { type: "string", default: "Books" },
          size: { type: "integer", default: 3 },
          note: { type: "string" },
          backups: { type: "boolean" },
          tags: { type: "array", items: { enum: ["a", "b"] } },
        },
        ["name"],
      ),
    )?.fields ?? [];
  const draft = draftOf(fields);
  expect(draft).toEqual({ name: "Books", size: "3", note: "", backups: false, tags: [] });
  expect(answerFrom(fields, draft)).toEqual({ name: "Books", size: 3, backups: false });
  expect(unfitFields(fields, answerFrom(fields, draft)).size).toBe(0);
  // Cleared, the required name is missing; a number typed as words doesn't fit.
  const unfit = unfitFields(fields, answerFrom(fields, { ...draft, name: " ", size: "lots" }));
  expect([...unfit].sort()).toEqual(["name", "size"]);
});

const colour: QuestionField = {
  key: "colour",
  title: "Colour",
  required: true,
  kind: "choice",
  options: [
    { value: "b", title: "Blue" },
    { value: "g", title: "Green" },
  ],
  own: true,
};
const platforms: QuestionField = {
  key: "platforms",
  title: "Platforms",
  required: true,
  kind: "choices",
  options: [
    { value: "mac", title: "macOS" },
    { value: "linux", title: "Linux" },
  ],
  minItems: 1,
  maxItems: 2,
  own: true,
};

test("a choice that takes the person's own words is answered by a pick or by them, never by neither", () => {
  expect(unfitFields([colour], { colour: "b" }).size).toBe(0);
  expect(unfitFields([colour], { colour: { own: "teal" } }).size).toBe(0);
  expect([...unfitFields([colour], {})]).toEqual(["colour"]);
  // Words that say nothing, or untrimmed ones the card would have trimmed, are no answer.
  expect([...unfitFields([colour], { colour: { own: "" } })]).toEqual(["colour"]);
  expect([...unfitFields([colour], { colour: { own: " teal" } })]).toEqual(["colour"]);
  // An option's own value as words is still words: only the shape tells them apart.
  expect(unfitFields([colour], { colour: { own: "b" } }).size).toBe(0);
  // A choice that doesn't take them refuses them.
  const { own: _own, ...closed } = colour;
  expect([...unfitFields([closed as QuestionField], { colour: { own: "teal" } })]).toEqual([
    "colour",
  ]);
});

test("several choices take the person's own words beside the picks, counted as one of them", () => {
  expect(unfitFields([platforms], { platforms: ["mac", "linux"] }).size).toBe(0);
  expect(unfitFields([platforms], { platforms: { picked: [], own: "BSD" } }).size).toBe(0);
  expect(unfitFields([platforms], { platforms: { picked: ["mac"], own: "BSD" } }).size).toBe(0);
  // Two picks and their own words are three answers, past the two it takes.
  expect([
    ...unfitFields([platforms], { platforms: { picked: ["mac", "linux"], own: "BSD" } }),
  ]).toEqual(["platforms"]);
  expect([...unfitFields([platforms], { platforms: [] })]).toEqual(["platforms"]);
});

test("a draft with the person's own words answers as they typed them, trimmed, and as picks alone when they typed none", () => {
  const fields = [colour, platforms];
  expect(draftOf(fields)).toEqual({ colour: "", platforms: { picked: [], own: "" } });
  expect(
    answerFrom(fields, { colour: { own: " teal " }, platforms: { picked: ["mac"], own: " " } }),
  ).toEqual({ colour: { own: "teal" }, platforms: ["mac"] });
  expect(
    answerFrom(fields, { colour: "g", platforms: { picked: ["linux"], own: "BSD " } }),
  ).toEqual({ colour: "g", platforms: { picked: ["linux"], own: "BSD" } });
  expect(answerFrom(fields, { colour: "", platforms: { picked: [], own: "" } })).toEqual({});
});

test("a reply is kept in the words the person read: what each field asked, what they chose by its title, and what they said", () => {
  const fields: QuestionField[] = [
    // Under a header, the question itself is what was asked.
    { ...colour, title: "Colour", description: "Which colour should the quark take?" },
    platforms,
    { key: "name", title: "Name", required: false, kind: "text" },
    { key: "backups", title: "Backups", required: true, kind: "boolean" },
    { key: "size", title: "Size", required: false, kind: "number", integer: true },
  ];
  expect(
    repliedOf(fields, {
      colour: "g",
      platforms: { picked: ["mac"], own: "BSD" },
      backups: false,
      size: 3,
    }),
  ).toEqual({
    kind: "answered",
    answers: [
      { question: "Which colour should the quark take?", chose: ["Green"] },
      { question: "Platforms", chose: ["macOS"], said: "BSD" },
      // Left empty: what it asked is kept, with nothing chosen or said.
      { question: "Name", chose: [] },
      { question: "Backups", chose: ["No"] },
      { question: "Size", chose: [], said: "3" },
    ],
  });
  // A secret left empty is kept the same way: there was no answer to keep out.
  expect(
    repliedOf([{ key: "token", title: "Token", required: false, kind: "text", secret: true }], {}),
  ).toEqual({ kind: "answered", answers: [{ question: "Token", chose: [] }] });
  expect(repliedOf([colour], { colour: { own: "teal" } })).toEqual({
    kind: "answered",
    answers: [{ question: "Colour", chose: [], said: "teal" }],
  });
  expect(repliedOf(fields.slice(0, 2), undefined)).toEqual({
    kind: "declined",
    questions: ["Which colour should the quark take?", "Platforms"],
  });
});

test("a secret was answered, and nothing of the answer is kept: not what was typed, picked, or said", () => {
  const secret = { secret: true } as const;
  expect(
    repliedOf(
      [
        { key: "token", title: "Token", required: true, kind: "text", ...secret },
        { ...colour, ...secret },
        { ...platforms, ...secret },
      ],
      { token: "s3cret", colour: { own: "hunter2" }, platforms: { picked: ["mac"], own: "pw" } },
    ),
  ).toEqual({
    kind: "answered",
    answers: [
      { question: "Token", secret: true },
      { question: "Colour", secret: true },
      { question: "Platforms", secret: true },
    ],
  });
});

test("a form that asks for nothing more is answered with no answers when the person accepts it", () => {
  expect(repliedOf([], {})).toEqual({ kind: "answered", answers: [] });
  expect(repliedOf([], undefined)).toEqual({ kind: "declined", questions: [] });
});

test("a question is named by its form's words, or by the first thing it asks", () => {
  expect(questionTitle({ message: "Fill this in", fields: [colour] })).toBe("Fill this in");
  expect(questionTitle({ fields: [colour, platforms] })).toBe("Colour");
  // Under a header, the question is what it asks, as on its card.
  expect(
    questionTitle({
      fields: [{ ...colour, title: "Colour", description: "Which colour should the quark take?" }],
    }),
  ).toBe("Which colour should the quark take?");
});

test("a question with no fields takes an answer with none, and nothing else", () => {
  const answer = (value: unknown) =>
    Result.isSuccess(
      Schema.decodeUnknownResult(answerSchema([]), { onExcessProperty: "error" })(value),
    );
  expect(answer({})).toBe(true);
  for (const value of [{ surprise: true }, "yes", 1, []])
    expect(answer(value), String(value)).toBe(false);
});

test("a field an engine's form names __proto__ is answered like any other", () => {
  const question = questionOf(
    asked(JSON.parse('{"__proto__":{"type":"string"},"tags":{"type":"string"}}'), ["__proto__"]),
  );
  const fields = question?.fields ?? [];
  expect(fields.map((field) => field.key)).toEqual(["__proto__", "tags"]);
  const typed = Object.fromEntries([...Object.entries(draftOf(fields)), ["__proto__", "ready"]]);
  const answer = answerFrom(fields, typed);
  expect(Object.entries(answer)).toEqual([["__proto__", "ready"]]);
  expect(Object.getPrototypeOf(answer)).toBe(Object.prototype);
  expect(unfitFields(fields, answer).size).toBe(0);
});

test("context URLs and URI answers strip parser-ignored whitespace without normalizing spelling", () => {
  const decodeLink = Schema.decodeUnknownSync(contextItemSchema, { onExcessProperty: "error" });
  expect(decodeLink({ kind: "link", url: " https://exa\tmple.com/a\nb\rc " })).toEqual({
    kind: "link",
    url: "https://example.com/abc",
  });
  for (const url of ["https:example.com", "https:/example.com"])
    expect(() => decodeLink({ kind: "link", url })).toThrow();
  const schema = answerSchema([
    { key: "url", title: "URL", required: true, kind: "text", format: "uri" },
  ]);
  expect(Schema.decodeUnknownSync(schema)({ url: " HTTPS://EXAMPLE.com/a\nb " })).toEqual({
    url: "HTTPS://EXAMPLE.com/ab",
  });
});
