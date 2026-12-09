// The reference pages the site draws from Matter's code, so they say what the
// code does at the commit the site is built from. Each page's facts are read
// once here; the page draws them, and DRAWN writes them as Markdown.

import { PLATFORMS } from "../../../src/platforms.ts";
import { MATTER_TOOL_DEFINITIONS } from "../../../src/quark-host/matter-tools.ts";
import { COLOR_ROLES, PALETTE_KEYS } from "../../../src/sdk/appearance.ts";
import { codeFamily, FONT_FAMILIES, FONTS } from "../../../src/sdk/fonts.ts";
import { MATTER_TOOLS as TOOL_NAMES } from "../../../src/sdk/matter-names.ts";
import { DESKTOP_BUILDS, SYSTEM_NAME } from "../../platform.ts";
import { THEMES } from "./appearance.ts";

// ── Matter's tools ──

interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  const?: unknown;
}

interface ToolInput {
  name: string;
  type: string;
  required: boolean;
  description?: string;
}
export interface MatterToolEntry {
  name: string;
  title?: string;
  description: string;
  /** What the tool takes: one list of inputs, or one per shape when it takes any of several. */
  shapes: ToolInput[][];
  readOnly: boolean;
  /** What a session adds to the description, said rather than shown, as it changes with the session. */
  sessionNote?: string;
  /** The input's JSON Schema exactly as agents get it, with what the table leaves out. */
  schema: string;
}

function typeOf(schema: JsonSchema): string {
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  const options = schema.anyOf ?? schema.oneOf;
  if (options) return [...new Set(options.map(typeOf))].join(" | ");
  if (schema.type === "array") return `${schema.items ? typeOf(schema.items) : "any"}[]`;
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  return schema.type ?? "any";
}

function inputsOf(schema: JsonSchema): ToolInput[] {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties ?? {}).map(([name, property]) => ({
    name,
    type: typeOf(property),
    required: required.has(name),
    ...(property.description ? { description: property.description } : {}),
  }));
}

export const MATTER_TOOLS: readonly MatterToolEntry[] = MATTER_TOOL_DEFINITIONS.map((tool) => {
  const schema = tool.inputSchema as JsonSchema;
  const branches = schema.anyOf ?? schema.oneOf;
  return {
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description ?? "",
    shapes: (branches ?? [schema]).map(inputsOf).filter((inputs) => inputs.length > 0),
    readOnly: tool.annotations?.readOnlyHint === true,
    schema: JSON.stringify(tool.inputSchema, null, 2),
    ...(tool.name === TOOL_NAMES.skill
      ? {
          sessionNote: "In a session, the running quarks' skills follow, each with when to use it.",
        }
      : {}),
  };
});

/** A table cell's text: a pipe would end the cell, and a line break the row. */
const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");

function toolsMarkdown(): string {
  return MATTER_TOOLS.map((tool) => {
    const table = (inputs: ToolInput[]) => [
      "",
      "| Input | Type | Required | What it is |",
      "| --- | --- | --- | --- |",
      ...inputs.map(
        (input) =>
          `| \`${cell(input.name)}\` | \`${cell(input.type)}\` | ${input.required ? "yes" : "no"} | ${cell(input.description ?? "")} |`,
      ),
    ];
    const [only, ...more] = tool.shapes;
    const inputs = !only
      ? ["", "No inputs."]
      : more.length
        ? tool.shapes.flatMap((shape, index) => [
            "",
            index === 0 ? "It takes one of these shapes." : "Or:",
            ...table(shape),
          ])
        : table(only);
    return [
      `## ${tool.name}`,
      "",
      `${tool.title ? `**${tool.title}.** ` : ""}${tool.readOnly ? "" : "*Can make changes.* "}${tool.description}`,
      ...(tool.sessionNote ? ["", tool.sessionNote] : []),
      ...inputs,
      "",
      "Its input's JSON Schema:",
      "",
      "```json",
      tool.schema,
      "```",
    ].join("\n");
  }).join("\n\n");
}

// ── Themes ──

/** The palette keys a theme file sets, and Matter's own theme's file, as the example:
 * only the lines Matter reads, as the file carries more that it ignores. */
export const THEME_KEYS = PALETTE_KEYS;
const example = Object.values(
  import.meta.glob<string>("../../../src/themes/tokyo-night/colors.toml", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
)[0];
if (!example) throw new Error("Matter's own theme file is missing");
const read = new Set<string>(["mode", ...PALETTE_KEYS]);
export const THEME_EXAMPLE: string = example
  .split("\n")
  .filter((line) => line.trim() === "" || read.has(line.split("=")[0]?.trim() ?? ""))
  .join("\n")
  .replace(/\n{3,}/g, "\n\n");

function themesMarkdown(): string {
  return [
    "| Theme | Mode | Accent | Background | Text |",
    "| --- | --- | --- | --- | --- |",
    ...THEMES.map(
      (theme) =>
        `| ${theme.name} | ${theme.palette.mode} | \`${theme.palette.accent}\` | \`${theme.palette.background}\` | \`${theme.palette.foreground}\` |`,
    ),
    "",
    "## A theme's file",
    "",
    `A theme is one \`colors.toml\` with \`mode\` and these colours: ${THEME_KEYS.map((key) => `\`${key}\``).join(", ")}. Matter's own:`,
    "",
    "```toml",
    THEME_EXAMPLE.trim(),
    "```",
  ].join("\n");
}

// ── Fonts ──

export const FONT_ENTRIES = FONTS.map((font) => ({
  id: font.id,
  name: font.name,
  group: font.group,
  text: FONT_FAMILIES[font.text].name,
  display: "display" in font ? FONT_FAMILIES[font.display].name : undefined,
  code: FONT_FAMILIES[codeFamily(font)].name,
}));

function fontsMarkdown(): string {
  return [
    "| Font | Kind | Text | Titles | Code |",
    "| --- | --- | --- | --- | --- |",
    ...FONT_ENTRIES.map(
      (font) =>
        `| ${font.name} | ${font.group} | ${font.text} | ${font.display ?? font.text} | ${font.code} |`,
    ),
  ].join("\n");
}

// ── Colour roles ──

/** The roles in the groups a quark chooses between. */
export const ROLE_GROUPS: readonly { title: string; roles: readonly string[] }[] = [
  {
    title: "Surfaces",
    roles: ["--matter-backdrop", "--matter-window", "--matter-raised", "--matter-sunken"],
  },
  { title: "Edges", roles: ["--matter-border", "--matter-border-subtle", "--matter-shadow-color"] },
  {
    title: "Text",
    roles: [
      "--matter-text-strong",
      "--matter-text",
      "--matter-text-secondary",
      "--matter-text-faint",
    ],
  },
  { title: "Accent", roles: ["--matter-accent", "--matter-on-accent"] },
  { title: "Status", roles: ["--matter-ok", "--matter-warn", "--matter-danger", "--matter-info"] },
  { title: "Changed lines", roles: ["--matter-added", "--matter-removed"] },
  {
    title: "Categories",
    roles: [
      "--matter-hue-1",
      "--matter-hue-2",
      "--matter-hue-3",
      "--matter-hue-4",
      "--matter-hue-5",
      "--matter-hue-6",
    ],
  },
];
const grouped = new Set(ROLE_GROUPS.flatMap((group) => group.roles));
const ungrouped = COLOR_ROLES.filter((role) => !grouped.has(role));
if (ungrouped.length || grouped.size !== COLOR_ROLES.length)
  throw new Error(`The colour roles page doesn't place ${ungrouped.join(", ") || "every role"}`);

function rolesMarkdown(): string {
  return ROLE_GROUPS.map(
    (group) => `## ${group.title}\n\n${group.roles.map((role) => `- \`${role}\``).join("\n")}`,
  ).join("\n\n");
}

// ── Platforms ──

export const PLATFORM_ROWS = DESKTOP_BUILDS.map((build) => ({
  platform: build.platform,
  system: SYSTEM_NAME[build.system],
  chip: build.chip,
  files: build.downloads.map((download) => download.file),
}));
if (PLATFORM_ROWS.length !== PLATFORMS.length) throw new Error("A platform has no build");

/** What runs Matter's agent where it isn't every engine yet. The one place these words are. */
export const PLATFORM_ENGINES =
  "On Windows, Matter's agent runs on Claude Code, Codex and Antigravity for now.";

function platformsMarkdown(): string {
  return [
    "| System | Chip | Download |",
    "| --- | --- | --- |",
    ...PLATFORM_ROWS.map((row) => `| ${row.system} | ${row.chip} | ${row.files.join(", ")} |`),
    "",
    PLATFORM_ENGINES,
  ].join("\n");
}

/** Each drawn page's facts as Markdown, by its path under /docs. */
export const DRAWN: Record<string, () => string> = {
  "reference/matter-tools": toolsMarkdown,
  "reference/themes": themesMarkdown,
  "reference/fonts": fontsMarkdown,
  "reference/colour-roles": rolesMarkdown,
  "reference/platforms": platformsMarkdown,
};
