import { isMap, isScalar, parseDocument, stringify } from "yaml";

/** Keep the exact prefix, including a UTF-8 byte order mark, the closing
 * delimiter and the first blank line. The editor sees only the body. */
export function splitSkillDocument(raw: string) {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = raw.slice(bom.length);
  const match = /^---(\r?\n)(?:([\s\S]*?)\r?\n)??---(?:\r?\n(?:\r?\n)?|$)/.exec(text);
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const prefix = match?.[0] ?? "";
  return { bom, eol, prefix, front: match?.[2] ?? "", body: text.slice(prefix.length) };
}

const parse = (front: string) => parseDocument(front, { logLevel: "silent", prettyErrors: false });

export function readFrontField(front: string, key: string) {
  if (!front) return;
  const value = parse(front).get(key, true);
  if (isScalar(value) && value.value != null) return String(value.value).trim() || undefined;
  return undefined;
}

const scalar = (value: string) =>
  /[\r\n]/.test(value) ? JSON.stringify(value) : stringify(value, { lineWidth: 0 }).trimEnd();

/** Change only a scalar's source range. A YAML round-trip of the whole
 * document would also rewrite unrelated comments, quotes and whitespace. */
function updateField(front: string, key: string, value: string, eol: string) {
  const doc = parse(front);
  if (doc.errors.length || (doc.contents !== null && !isMap(doc.contents))) return;
  const node = doc.get(key, true);
  const replacement = scalar(value);
  if (node === undefined) {
    if (isMap(doc.contents) && doc.contents.flow) return;
    const field = `${key}: ${replacement}`;
    return front ? `${front}${eol}${field}` : field;
  }
  if (!isScalar(node) || !node.range) return;
  const [start, end] = node.range;
  const before = front.slice(0, start);
  const after = front.slice(end);
  const space = before.endsWith(":") ? " " : "";
  // A block scalar can include the newline before the following field.
  const tail = front[end - 1] === "\n" ? eol : after.startsWith("#") ? " " : "";
  const result = before + space + replacement + tail + after;
  if (parse(result).errors.length) return;
  return result;
}

function withHeader(parsed: ReturnType<typeof splitSkillDocument>, front: string, body: string) {
  const { bom, prefix, eol } = parsed;
  const blank = prefix.endsWith(eol + eol) || /^\r?\n/.test(body) ? eol : "";
  return `${bom}---${eol}${front}${eol}---${eol}${blank}${body}`;
}

export function updateSkillMarkdown(
  existingRaw: string,
  skillName: string,
  body: string,
  description: string | undefined,
) {
  const parsed = splitSkillDocument(existingRaw);
  const { bom, prefix, front, eol } = parsed;
  if (
    description === undefined ||
    description.trim() === (readFrontField(front, "description") ?? "")
  ) {
    const separator =
      prefix && body
        ? (prefix.endsWith("\n") ? "" : eol) +
          (/^\r?\n/.test(body) && !/(?:\r?\n){2}$/.test(prefix) ? eol : "")
        : "";
    return bom + prefix + separator + body;
  }
  if (!prefix) return bom + createSkillMarkdown(skillName, description, eol) + body;
  const next = updateField(front, "description", description.trim(), eol);
  return next === undefined ? undefined : withHeader(parsed, next, body);
}

export function renameSkillMarkdown(existingRaw: string, nextName: string) {
  const parsed = splitSkillDocument(existingRaw);
  if (!parsed.prefix) return existingRaw;
  const next = updateField(parsed.front, "name", nextName, parsed.eol);
  return next === undefined ? undefined : withHeader(parsed, next, parsed.body);
}

export function createSkillMarkdown(name: string, description: string, eol = "\n") {
  return [
    "---",
    `name: ${scalar(name)}`,
    `description: ${scalar(description.trim())}`,
    "---",
    "",
    "",
  ].join(eol);
}
