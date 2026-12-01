import type { AskedReply } from "./agent-entries.ts";
import type { QuestionAnswer, QuestionDraft, QuestionField } from "./agent-questions-schema.ts";

export type {
  QuestionAnswer,
  QuestionDraft,
  QuestionField,
} from "./agent-questions-schema.ts";

/** The person's own words in a choice's answer, when they gave them. */
export const ownWords = (value: QuestionAnswer[string] | undefined): string | undefined =>
  typeof value === "object" && !Array.isArray(value) ? value.own : undefined;

/** The options picked in a choice's answer, by value. */
export function picksOf(value: QuestionAnswer[string] | undefined): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value;
  return typeof value === "object" && "picked" in value ? value.picked : [];
}

/** What a field asks, in words: its question, where it has one under a
 * header, or its title. */
const askedBy = (field: Pick<QuestionField, "title" | "description">): string =>
  field.description ?? field.title;

/** What a question is called where one line names it: its form's own words,
 * or the first thing it asks. */
export const questionTitle = (question: {
  message?: string;
  fields: readonly Pick<QuestionField, "title" | "description">[];
}): string => {
  const [first] = question.fields;
  return question.message ?? (first ? askedBy(first) : "A question");
};

/** The draft a question starts from: each field's default, or empty. */
export function draftOf(fields: readonly QuestionField[]): QuestionDraft {
  const start = (field: QuestionField): QuestionDraft[string] => {
    if (field.kind === "boolean") return field.default ?? false;
    if (field.kind === "choices") {
      const picked = field.default ?? [];
      return field.own ? { picked, own: "" } : picked;
    }
    if (field.kind === "number") return field.default === undefined ? "" : String(field.default);
    return field.default ?? "";
  };
  return Object.fromEntries(fields.map((field) => [field.key, start(field)]));
}

/** The answer a draft makes, for `answerSchema` to check: a field left empty
 * is left out, so an optional one may stay empty and a required one can't. */
export function answerFrom(fields: readonly QuestionField[], draft: QuestionDraft): QuestionAnswer {
  // Entries, so each key is the answer's own whatever a form names its field:
  // assigning one named `__proto__` would set the answer's prototype instead.
  return Object.fromEntries(
    fields.flatMap((field): [string, QuestionAnswer[string]][] => {
      const value = draft[field.key];
      const own = ownWords(value)?.trim();
      if (field.kind === "boolean") return [[field.key, value === true]];
      if (field.kind === "choices") {
        const picked = picksOf(value);
        if (own) return [[field.key, { picked, own }]];
        return picked.length > 0 ? [[field.key, picked]] : [];
      }
      if (own) return [[field.key, { own }]];
      return typeof value === "string" && value.trim() !== ""
        ? [[field.key, field.kind === "number" ? Number(value) : value]]
        : [];
    }),
  );
}

/** A reply as the conversation keeps it, in the words the person read: each
 * field by what it asked, with the titles of what they picked and their own
 * words, neither where they left it empty; or what every field asked, for a
 * decline. A secret they answered keeps only that. */
export function repliedOf(
  fields: readonly QuestionField[],
  answer: QuestionAnswer | undefined,
): AskedReply {
  if (!answer) return { kind: "declined", questions: fields.map(askedBy) };
  return {
    kind: "answered",
    answers: fields.flatMap((field): Extract<AskedReply, { kind: "answered" }>["answers"] => {
      const value = answer[field.key];
      if (value === undefined) return [{ question: askedBy(field), chose: [] }];
      if (field.secret) return [{ question: askedBy(field), secret: true as const }];
      const chosen = field.kind === "choice" || field.kind === "choices";
      const said = chosen ? ownWords(value) : field.kind === "boolean" ? undefined : String(value);
      const chose = chosen
        ? picksOf(value).map(
            (pick) => field.options.find((option) => option.value === pick)?.title ?? pick,
          )
        : field.kind === "boolean"
          ? [value === true ? "Yes" : "No"]
          : [];
      return [{ question: askedBy(field), chose, ...(said === undefined ? {} : { said }) }];
    }),
  };
}

/** An MCP server's form: its own words, and the fields to answer. */
export interface Question {
  sessionId: string;
  message: string;
  fields: QuestionField[];
}
