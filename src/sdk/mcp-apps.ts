import type { ColorRole, TYPE_AND_SHAPE_VARIABLES } from "./appearance.ts";
import { matterFailure } from "./coded-error.ts";

/** MCP's extension for interactive UI, as Matter's endpoint serves quarks'
 * cards with it. */
export const MCP_APPS = {
  extension: "io.modelcontextprotocol/ui",
  mimeType: "text/html;profile=mcp-app",
  protocol: "2026-01-26",
} as const;

/** The `ui://` resource of a quark's card, which Matter's endpoint serves. */
export const cardResource = (quark: string, view: string) => `ui://matter/${quark}/${view}`;

/** The quark and card a resource of Matter's names, or undefined for any other. */
export function cardOfResource(uri: string): { quark: string; view: string } | undefined {
  const [, quark, view] = /^ui:\/\/matter\/([a-z][a-z0-9-]*)\/([a-z][a-z0-9-]*)$/.exec(uri) ?? [];
  return quark && view ? { quark, view } : undefined;
}

/** A host's MCP Apps style variable, and what a card shows when its host gives none. */
const host = (standard: string, fallback: string) => ({ standard, fallback });

/** Every one of Matter's theme roles beside the MCP Apps style variable that
 * names it, or another role where the standard names no such thing. One
 * table, read both ways: a card outside Matter takes its roles from its
 * host's variables, and Matter, the host of other servers' apps, gives them
 * its roles. */
const ROLES: Record<
  ColorRole | (typeof TYPE_AND_SHAPE_VARIABLES)[number],
  { standard: string; fallback: string } | `var(--matter-${string})` | `#${string}` | `${number}px`
> = {
  "--matter-window": host("--color-background-primary", "#ffffff"),
  "--matter-raised": host("--color-background-secondary", "#f4f4f5"),
  "--matter-sunken": host("--color-background-tertiary", "#ebebed"),
  "--matter-backdrop": "var(--matter-sunken)",
  "--matter-text": host("--color-text-primary", "#1d1d1f"),
  "--matter-text-strong": "var(--matter-text)",
  "--matter-text-secondary": host("--color-text-secondary", "#5f5f66"),
  "--matter-text-faint": host("--color-text-tertiary", "#8a8a91"),
  "--matter-on-accent": host("--color-text-inverse", "#ffffff"),
  "--matter-border": host("--color-border-primary", "#d4d4d8"),
  "--matter-border-subtle": host("--color-border-secondary", "#e4e4e7"),
  "--matter-accent": host("--color-ring-primary", "#2563eb"),
  "--matter-ok": host("--color-text-success", "#15803d"),
  "--matter-warn": host("--color-text-warning", "#a16207"),
  "--matter-danger": host("--color-text-danger", "#b91c1c"),
  "--matter-info": host("--color-text-info", "#1d4ed8"),
  // No standard names a diff's line tints: Matter's own green and red, as its themes derive them.
  "--matter-added": "#57b76329",
  "--matter-removed": "#ed756b29",
  "--matter-hue-1": "var(--matter-info)",
  "--matter-hue-2": "var(--matter-warn)",
  "--matter-hue-3": "var(--matter-ok)",
  "--matter-hue-4": "var(--matter-accent)",
  "--matter-hue-5": "var(--matter-danger)",
  "--matter-hue-6": "var(--matter-text-secondary)",
  "--matter-shadow-color": "#000000",
  "--matter-font": host("--font-sans", "system-ui, sans-serif"),
  "--matter-font-display": "var(--matter-font)",
  "--matter-font-mono": host("--font-mono", "ui-monospace, monospace"),
  "--matter-radius": host("--border-radius-md", "8px"),
  "--matter-radius-small": host("--border-radius-sm", "4px"),
  "--matter-radius-pill": "999px",
  // No standard names a size: Matter's own at the desk.
  "--matter-size-large": "21px",
  "--matter-size-title": "14px",
  "--matter-size-body": "13px",
  "--matter-size-small": "12px",
  "--matter-size-caption": "11px",
  "--matter-size-code": "12px",
  "--matter-row": "32px",
  "--matter-row-tall": "44px",
  "--matter-gutter": "12px",
  "--matter-target": "28px",
  "--matter-bar": "0px",
  "--matter-bar-room": "0px",
  "--matter-head-room": "0px",
};

/** A card's stylesheet outside Matter: Matter's roles from its host's style variables. */
export const rolesFromHost = () =>
  `:root { ${Object.entries(ROLES)
    .map(([role, value]) =>
      typeof value === "string"
        ? `${role}: ${value};`
        : `${role}: var(${value.standard}, ${value.fallback});`,
    )
    .join(" ")} }`;

/** The style variables Matter gives other servers' apps, from its roles' values now. */
export function hostVariables(roles: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(ROLES).flatMap(([role, value]) => {
      const now = roles[role]?.trim();
      return typeof value === "string" || !now ? [] : [[value.standard, now]];
    }),
  );
}

/** The most of an MCP call's result its record keeps for its app, as JSON
 * characters: past it, the app reads the call's output text instead. */
export const APP_RESULT_LIMIT = 262_144;

/** The largest app document Matter takes from a server, in bytes, and the
 * failure past it. */
export const APP_DOCUMENT_BYTES = 4 * 1024 * 1024;

export class AppDocumentOverLimit extends matterFailure<AppDocumentOverLimit>()(
  "APP_DOCUMENT_TOO_LARGE",
  {
    message: `The app's document is over ${APP_DOCUMENT_BYTES / 1024 / 1024} MB.`,
    guidance: "Its server's own author can make it smaller.",
  },
) {}

export type { ServerIdentity } from "./mcp-apps-schema.ts";
