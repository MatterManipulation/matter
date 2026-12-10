import { expect, test } from "vitest";
import { editorLink, framePlace, webUrl } from "../src/contract/web-url.ts";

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

test("an editor's link to another computer's folder over SSH opens, in its editor's exact shapes alone", () => {
  for (const allowed of [
    "vscode://vscode-remote/ssh-remote+alex%40spark.tail1234.ts.net/home/alex/t?windowId=_blank",
    "cursor://vscode-remote/ssh-remote+spark/home/alex/t/a.ts:1:1",
    "vscode-insiders://vscode-remote/ssh-remote+spark/w",
    "zed://ssh/alex@spark.tail1234.ts.net/home/alex/t",
    "jetbrains://gateway/ssh/environment?h=spark&launchIde=true&ideHint=IU&projectHint=%2Fw&u=alex",
  ])
    expect(editorLink(allowed)).toBe(new URL(allowed).href);
  for (const refused of [
    "vscode://vscode.git/clone?url=https%3A%2F%2Fexample.com%2Frepo.git",
    "vscode://vscode-remote/ssh-remote+",
    "vscode://vscode-remote/wsl+Ubuntu/home",
    "vscode://user:secret@vscode-remote/ssh-remote+spark/w",
    "cursor://anysphere.cursor-deeplink/prompt?text=hi",
    "zed://ssh/alex:secret@spark/w",
    "zed://ssh/spark:2222/w",
    "zed://file/Users/me/a.md",
    "jetbrains://gateway/ssh/environment?launchIde=true",
    "jetbrains://idea/navigate/reference?project=x",
    "zoommtg://zoom.us/join",
    "https://example.com/",
    "not a url",
  ])
    expect(editorLink(refused)).toBeUndefined();
});
