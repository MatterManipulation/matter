import * as Schema from "effect/Schema";

/** A message says something: it has words, or what it carries does. */
export const saysSomething = Schema.makeFilter(
  (message: {
    readonly text: string;
    readonly context?: readonly unknown[] | undefined;
    readonly gluons?: readonly unknown[] | undefined;
    readonly attachments?: readonly unknown[] | undefined;
  }) =>
    message.text.trim() !== "" ||
    (message.context?.length ?? 0) > 0 ||
    (message.gluons?.length ?? 0) > 0 ||
    (message.attachments?.length ?? 0) > 0,
  { message: "A message has words, items, gluons or attachments" },
);
