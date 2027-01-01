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

/** A quark's skill (its file, or its body alone) for an agent listed none of
 * the quarks' tools (`OWN_TOOLS_HEADER`): one that names its quark's tools
 * begins with how to call them. Without, OpenCode's agents search their own
 * tools for each name first. */
export function skillByQuarkCall(quark: string, text: string): string {
  const prefix = toolPrefix(quark);
  if (!text.includes(prefix)) return text;
  const line = `Call each \`${prefix}*\` tool through \`${MATTER_TOOLS.quarkCall}\`, with quark \`${quark}\` and, as \`operation\`, what follows \`${prefix}\` in its name.`;
  const { body } = skillFile(text);
  return `${text.slice(0, text.length - body.length)}${line}\n\n${body.trimStart()}`;
}
