// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import type { WebPreferences } from "electron";
import { expect, test } from "vitest";
import { IPC } from "../src/contract/channels.ts";
import { FONT_FALLBACKS } from "../src/sdk/fonts.ts";
import {
  PAGE_HTML_LIMIT,
  PAGES_PARTITION,
  type PageTheme,
  paletteTheme,
} from "../src/sdk/pages.ts";
import { type PageLook, pageFaces } from "../src/shell/page-faces.ts";
import {
  admitPage,
  ConsoleLines,
  FALLBACK_TYPE,
  PAGE_CONSOLE,
  PAGE_POLICY,
  pageDocument,
  pageGoes,
  pageUrl,
  SHAPE_RADIUS,
  servedAddress,
  tokenOf,
} from "../src/shell/page-rules.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const token = "0123456789abcdef0123456789abcdef";
const served = (asked: string) => asked === token;
const theme: PageTheme = paletteTheme(appearanceSnapshot().themes[0].palette);

test("a page's document loads nothing from outside itself, and runs sandboxed with scripts alone", () => {
  const directives = new Map(
    PAGE_POLICY.split(";").map((directive) => {
      const [name = "", ...sources] = directive.trim().split(/\s+/);
      return [name, sources];
    }),
  );
  // Whatever a directive allows is the document itself: inline, or data it made.
  const inside = new Set([
    "'none'",
    "'unsafe-inline'",
    "'unsafe-eval'",
    "'wasm-unsafe-eval'",
    "data:",
    "blob:",
  ]);
  for (const [name, sources] of directives)
    if (name !== "sandbox")
      expect({ [name]: sources.filter((source) => !inside.has(source)) }).toEqual({ [name]: [] });
  expect(directives.get("default-src")).toEqual(["'none'"]);
  expect(directives.get("sandbox")).toEqual(["allow-scripts"]);
});

test("a page's URL is its token alone, and nothing else reads as one", () => {
  expect(tokenOf(pageUrl(token))).toBe(token);
  for (const url of [
    `matter-page://${token}/other`,
    `matter-page://${token}/?q=1`,
    `matter-page://${token}/#top`,
    `matter-page://${token}:8080/`,
    "matter-page://not-a-token/",
    `https://${token}/`,
    `app://${token}/`,
    "data:text/html,<p>hi</p>",
    "not a url",
  ])
    expect(tokenOf(url)).toBeUndefined();
});

test("a page is served in standards mode on the ground it's given, the theme's variables ahead of its own styles", () => {
  const page = "<!DOCTYPE html><html><body><p>Hi</p></body></html>";
  const document = pageDocument(page, theme, "transparent", FALLBACK_TYPE);
  expect(document.startsWith("<!DOCTYPE html><style>")).toBe(true);
  expect(document.endsWith("<html><body><p>Hi</p></body></html>")).toBe(true);
  expect(document).toContain(`--matter-text: ${theme["--matter-text"]}`);
  expect(document).toContain(`color-scheme: ${theme["color-scheme"]}`);
  expect(document).toMatch(/:root \{[^}]*background: transparent/);
  // A page with no doctype is one in standards mode too: in quirks mode it
  // would fill the frame it's given and never say its own height.
  expect(pageDocument("<p>Hi</p>", theme, "transparent", FALLBACK_TYPE)).toMatch(
    /^<!doctype html><style>.*<\/style><p>Hi<\/p>$/,
  );
});

/** A served document's sheet, as a page's document reads it: what it sets
 * for `selector` across every rule naming it, and its faces' families and weights. */
function sheetOf(served: string) {
  const style = document.createElement("style");
  style.textContent = /<style>(.*)<\/style>/s.exec(served)?.[1] ?? "";
  document.head.append(style);
  const rules = [...(style.sheet?.cssRules ?? [])];
  style.remove();
  const set = (selector: string, property: string) =>
    rules
      .filter((rule): rule is CSSStyleRule => "selectorText" in rule)
      .filter((rule) => rule.selectorText === selector)
      .map((rule) => rule.style.getPropertyValue(property))
      .findLast((value) => value !== "");
  const faces = rules
    .filter((rule): rule is CSSFontFaceRule => rule.constructor.name === "CSSFontFaceRule")
    .map((rule) => ({
      family: rule.style.getPropertyValue("font-family"),
      weight: rule.style.getPropertyValue("font-weight"),
      inline: rule.style.getPropertyValue("src").includes("data:font/"),
    }));
  return { set, faces };
}

/** The type a page is drawn in for `look`, its faces read from `folder`. */
const typeIn = (folder: string, look: PageLook) =>
  Effect.runPromise(Effect.flatMap(pageFaces(folder), (typeOf) => typeOf(look)));
const FONTS = resolve("src/renderer/assets/fonts");

test("a page with no styles of its own reads as Matter's words: its text colour, face and size, its code in the mono face, its links in the accent, and no margin", () => {
  const served = pageDocument("<p>Hi</p>", theme, "transparent", FALLBACK_TYPE);
  const { set } = sheetOf(served);
  expect(set(":root", "color")).toBe("var(--matter-text)");
  expect(set(":root", "font")).toBe("14px / 1.6 var(--matter-font)");
  expect(set(":root", "--matter-font")).toBe(FONT_FALLBACKS.sans);
  expect(set(":root", "--matter-font-mono")).toBe(FONT_FALLBACKS.mono);
  expect(set("code, kbd, pre, samp", "font-family")).toBe("var(--matter-font-mono)");
  expect(set("a", "color")).toBe("var(--matter-accent)");
  expect(set("body", "margin")).toBe("0px");
  // Ahead of the page's own styles, which win.
  expect(served.endsWith("</style><p>Hi</p>")).toBe(true);
});

test("a page carries the person's text family whole and their code family's regular, inline, each named first in its variable", async () => {
  const type = await typeIn(FONTS, { font: "instrument-sans", shape: "rounded" });
  const { set, faces } = sheetOf(pageDocument("<p>Hi</p>", theme, "transparent", type));
  expect(set(":root", "--matter-font")).toBe(`"Instrument Sans", ${FONT_FALLBACKS.sans}`);
  expect(set(":root", "--matter-font-mono")).toBe(`"JetBrains Mono", ${FONT_FALLBACKS.mono}`);
  expect(faces).toEqual([
    ...["400", "500", "600", "700"].map((weight) => ({
      family: "Instrument Sans",
      weight,
      inline: true,
    })),
    { family: "JetBrains Mono", weight: "400", inline: true },
  ]);
  // A monospace choice is its own code family: carried once, whole.
  const mono = await typeIn(FONTS, { font: "ibm-plex-mono", shape: "rounded" });
  expect(mono.faces.map(({ family, weight }) => `${family} ${weight}`)).toEqual(
    ["400", "500", "600", "700"].map((weight) => `IBM Plex Mono ${weight}`),
  );
});

test("a family whose files can't be read is carried in no page, which falls back along its stack", async () => {
  const empty = await tempFolder("page-faces");
  const type = await typeIn(empty, { font: "inter", shape: "rounded" });
  const { set, faces } = sheetOf(pageDocument("<p>Hi</p>", theme, "transparent", type));
  expect(faces).toEqual([]);
  expect(set(":root", "--matter-font")).toBe(`"Inter", ${FONT_FALLBACKS.sans}`);
});

test("a family's files are read once and kept: a page served later carries what was read", async () => {
  const folder = await tempFolder("page-faces");
  await cp(FONTS, folder, { recursive: true });
  const typeOf = await Effect.runPromise(pageFaces(folder));
  const look = { font: "space-mono", shape: "rounded" } as const;
  const first = await Effect.runPromise(typeOf(look));
  await rm(folder, { recursive: true });
  expect(await Effect.runPromise(typeOf(look))).toEqual(first);
  expect(first.faces.length).toBeGreaterThan(0);
});

test("a page's corners follow the shape the person chose", async () => {
  const square = await typeIn(FONTS, { font: "instrument-sans", shape: "square" });
  const rounded = await typeIn(FONTS, { font: "instrument-sans", shape: "rounded" });
  expect(
    sheetOf(pageDocument("", theme, "transparent", square)).set(":root", "--matter-radius"),
  ).toBe("0px");
  expect(
    sheetOf(pageDocument("", theme, "transparent", rounded)).set(":root", "--matter-radius"),
  ).toBe("8px");
});

// A page's radius for each shape and the window's (tokens.css) are two copies
// of one value: this holds them together.
test("a page's corners for each shape are the ones Matter's window draws", () => {
  const tokens = readFileSync(resolve("src/renderer/styles/tokens.css"), "utf8");
  const radius = (selector: string) =>
    new RegExp(`${selector.replace(/[[\]]/g, "\\$&")} \\{[^}]*--matter-radius: ([^;]+);`).exec(
      tokens,
    )?.[1];
  expect(radius(":root")).toBe(SHAPE_RADIUS.rounded);
  expect(radius(':root[data-shape="square"]')).toBe(SHAPE_RADIUS.square);
});

test("Matter's page attaches a webview only for a page served now, and every one runs as a page", () => {
  const asked = (): WebPreferences => ({
    preload: "/tmp/bridge.js",
    nodeIntegration: true,
    contextIsolation: false,
    sandbox: false,
    partition: "persist:elsewhere",
    webSecurity: false,
    plugins: true,
  });
  const preferences = asked();
  expect(admitPage(preferences, { src: pageUrl(token), allowpopups: "true" }, served)).toBe(true);
  expect(preferences).not.toHaveProperty("preload");
  expect(preferences).toMatchObject({
    partition: PAGES_PARTITION,
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    plugins: false,
    webviewTag: false,
  });
  for (const src of [
    pageUrl("ffffffffffffffffffffffffffffffff"),
    "https://example.com/",
    "app://matter/index.html",
    "data:text/html,<p>hi</p>",
    "",
  ])
    expect(admitPage(asked(), { src }, served)).toBe(false);
  expect(admitPage(asked(), {}, served)).toBe(false);
});

test("a page goes nowhere but itself, and a frame in it only to a document it writes", () => {
  expect(pageGoes(pageUrl(token), true, served)).toBe(true);
  expect(pageGoes("https://example.com/", true, served)).toBe(false);
  expect(pageGoes("data:text/html,<p>hi</p>", true, served)).toBe(false);
  expect(pageGoes(pageUrl("ffffffffffffffffffffffffffffffff"), true, served)).toBe(false);
  expect(pageGoes("about:srcdoc", false, served)).toBe(true);
  expect(pageGoes("about:blank", false, served)).toBe(true);
  expect(pageGoes("https://example.com/", false, served)).toBe(false);
  expect(pageGoes(pageUrl(token), false, served)).toBe(false);
});

test("a check keeps a page's first console lines, each cut short, and counts the rest", () => {
  const lines = new ConsoleLines();
  expect(lines.read()).toEqual({ console: [] });
  lines.add("error", "x".repeat(PAGE_CONSOLE.chars + 10));
  for (let line = 1; line < PAGE_CONSOLE.lines + 5; line++) lines.add("info", `line ${line}`);
  const { console, more } = lines.read();
  expect(console).toHaveLength(PAGE_CONSOLE.lines);
  expect(console[0]?.level).toBe("error");
  expect(console[0]?.text.length).toBeLessThanOrEqual(PAGE_CONSOLE.chars + 1);
  expect(console.at(-1)?.text).toBe(`line ${PAGE_CONSOLE.lines - 1}`);
  expect(more).toBe(5);
});

test("Matter's page asks to show a page only within its size, and with a theme that can't break out of its rule", () => {
  const show = IPC.matter.pages.show.decode;
  expect(show([{ html: "<p>Hi</p>", theme }])).toEqual([{ html: "<p>Hi</p>", theme }]);
  expect(() => show([{ html: "x".repeat(PAGE_HTML_LIMIT + 1), theme }])).toThrow();
  for (const value of ["red} body { display: none", "red; --x: 1", "</style><script>", "url(x)'"])
    expect(() =>
      show([{ html: "<p>Hi</p>", theme: { ...theme, "--matter-text": value } }]),
    ).toThrow();
  const { "--matter-accent": _accent, ...missing } = theme;
  expect(() => show([{ html: "<p>Hi</p>", theme: missing }])).toThrow();
});

test("a served page's address stays its own whatever a link or a script in it adds", () => {
  expect(servedAddress("matter-page://abc/#section")).toBe("matter-page://abc/");
  expect(servedAddress("matter-page://abc/?tab=2#x")).toBe("matter-page://abc/");
  expect(servedAddress("matter-page://abc/")).toBe("matter-page://abc/");
});
