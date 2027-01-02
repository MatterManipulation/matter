import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { MATTER_TOOLS } from "./matter-names.ts";
import { skillFile } from "./skill-file.ts";
import { operationTool, toolPrefix } from "./tool-names.ts";

const target = Schema.Struct({ quark: Schema.NonEmptyString, operation: Schema.NonEmptyString });

/** The tool a call of Matter's quark call (`matter_quark_call`) reaches, by
 * the name Matter serves it under, from the call's input as its engine
 * reported it: the `quark` and `operation` fields, which the endpoint calls
 * exactly. None when the input isn't whole JSON naming both, as one cut at
 * the transcript's cap: the call is then Matter's quark call itself. */
export function quarkCallTool(input: string | undefined): string | undefined {
  if (input === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return undefined;
  }
  const named = Option.getOrUndefined(Schema.decodeUnknownOption(target)(parsed));
  return named && operationTool(named.quark, named.operation);
}

/** What the skill of a quark with operations begins with, for an agent that
 * may be listed none of the quarks' tools (`SMALL_TOOLS_HEADER`). Without,
 * OpenCode's agents search their own tools for each one the skill names first. */
export const quarkCallLine = (quark: string) =>
  `Where this quark's tools aren't in your list, call them through \`${MATTER_TOOLS.quarkCall}\`, with quark \`${quark}\`; \`operation\` is the tool's name, without \`${toolPrefix(quark)}\`.`;

/** A skill's file with that line first in its body. */
export function skillByQuarkCall(quark: string, text: string): string {
  const { body } = skillFile(text);
  return `${text.slice(0, text.length - body.length)}${quarkCallLine(quark)}\n\n${body.trimStart()}`;
}
