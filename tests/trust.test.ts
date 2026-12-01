import { expect, test } from "vitest";
import { isMatterOrigin, isMatterPage, trustedSender } from "../src/shell/trust.ts";

const MATTER = "app://matter/index.html";

test("a native request is trusted only from the window's own contents, in its main frame, showing Matter's page", () => {
  const mainFrame = { url: MATTER };
  const webContents = { mainFrame };
  const trusted = trustedSender(() => ({ webContents }));
  const page = { sender: webContents, senderFrame: mainFrame };
  expect(() => trusted(page)).not.toThrow();
  // Each differs from Matter's page in one thing.
  expect(() => trusted({ ...page, sender: { mainFrame } }), "another window's contents").toThrow();
  expect(() => trusted({ ...page, senderFrame: { url: MATTER } }), "a subframe").toThrow();
  expect(() => trusted({ ...page, senderFrame: null }), "a frame that is gone").toThrow();
  expect(() => trustedSender(() => undefined)(page), "no window").toThrow();
  // The same frame, once it shows another document, is no longer Matter's page.
  mainFrame.url = "https://example.com/";
  expect(() => trusted(page), "the main frame at another document").toThrow();
});

test("Matter's page is itself whatever fragment a frame sets on it, and only itself", () => {
  expect(isMatterPage(MATTER)).toBe(true);
  expect(isMatterPage(`${MATTER}#x`)).toBe(true);
  for (const other of [
    `${MATTER}?x`,
    "app://matter/other.html",
    "app://files/index.html",
    "app://matter:8080/index.html",
    "https://matter/index.html",
    // No URL at all: what can't be read is not Matter's page.
    "index.html",
    "",
    undefined,
  ])
    expect(isMatterPage(other), String(other)).toBe(false);
});

test("Matter's origin, as a page, an origin or a referrer writes it, and no other", () => {
  for (const ours of ["app://matter", "app://matter/", `${MATTER}#x`])
    expect(isMatterOrigin(ours), ours).toBe(true);
  for (const other of [
    "app://files/x",
    "https://matter/",
    "app://matter.evil/",
    // A port is part of an origin: Matter's has none.
    "app://matter:8080/",
    "null",
    "",
    undefined,
  ])
    expect(isMatterOrigin(other), String(other)).toBe(false);
});
