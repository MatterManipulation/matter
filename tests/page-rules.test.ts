import type { WebPreferences } from "electron";
import { expect, test } from "vitest";
import { IPC } from "../src/contract/channels.ts";
import {
  framedPage,
  PAGE_POLICY,
  type PageType,
  pageDocument,
} from "../src/contract/page-document.ts";
import {
  PAGE_HTML_LIMIT,
  PAGES_PARTITION,
  type PageTheme,
  paletteTheme,
} from "../src/sdk/pages.ts";
import {
  admitPage,
  ConsoleLines,
  PAGE_CONSOLE,
  pageGoes,
  pageUrl,
  servedAddress,
  tokenOf,
} from "../src/shell/page-rules.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";

const token = "0123456789abcdef0123456789abcdef";
const served = (asked: string) => asked === token;
const TYPE: PageType = { sans: "sans-serif", mono: "monospace", faces: [], radius: "8px" };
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

test("a page framed on a device keeps the page's own policy, carries no font files, and tells its frame's holder ahead of the page's own scripts", () => {
  const { html, policy, frames } = framedPage(
    "<!doctype html><script>own()</script><p>Hi</p>",
    theme,
    {
      font: "instrument-sans",
      shape: "square",
    },
  );
  expect(policy).toBe(PAGE_POLICY);
  expect(frames).toEqual([]);
  expect(html.startsWith("<!doctype html><style>")).toBe(true);
  expect(html).toContain("--matter-radius: 0px");
  expect(html).toContain(`--matter-text: ${theme["--matter-text"]}`);
  expect(html).not.toContain("@font-face");
  const [script, own] = [html.indexOf("postMessage"), html.indexOf("own()")];
  expect(script).toBeGreaterThan(0);
  expect(script).toBeLessThan(own);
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
  const document = pageDocument(page, theme, "transparent", TYPE);
  expect(document.startsWith("<!DOCTYPE html><style>")).toBe(true);
  expect(document.endsWith("<html><body><p>Hi</p></body></html>")).toBe(true);
  expect(document).toContain(`--matter-text: ${theme["--matter-text"]}`);
  expect(document).toContain(`color-scheme: ${theme["color-scheme"]}`);
  expect(document).toMatch(/:root \{[^}]*background: transparent/);
  // A page with no doctype is one in standards mode too: in quirks mode it
  // would fill the frame it's given and never say its own height.
  expect(pageDocument("<p>Hi</p>", theme, "transparent", TYPE)).toMatch(
    /^<!doctype html><style>.*<\/style><p>Hi<\/p>$/,
  );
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
