import { expect, test } from "vitest";
import { framePlace, webUrl } from "../src/contract/web-url.ts";

test("only a plain web address leaves Matter for the browser", () => {
  expect(webUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
  expect(webUrl("http://localhost:3000/")).toBe("http://localhost:3000/");
  for (const refused of [
    "https://user:secret@example.com/",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "app://matter/index.html",
    "mailto:someone@example.com",
    "not a url",
  ])
    expect(webUrl(refused)).toBeUndefined();
});

test("a frame goes to a page of its own or a file, and nowhere else", () => {
  for (const allowed of [
    "about:blank",
    "data:text/html,hi",
    "blob:app://matter/0f2b",
    "app://files/%2FUsers%2Fana%2Fplan.pdf",
    "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html",
  ])
    expect(framePlace(allowed)).toBe(true);
  for (const refused of [
    "https://example.com/",
    "http://localhost:3000/",
    "app://matter/index.html",
    "zoommtg://zoom.us/join",
    "file:///etc/passwd",
    "not a url",
  ])
    expect(framePlace(refused)).toBe(false);
});
