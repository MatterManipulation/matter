import { describe, expect, test } from "vitest";
import { drawable } from "./electron-page.ts";
import { otherSite, pageUrl, surface } from "./web-surface.ts";

describe.skipIf(!drawable)("a web surface in Electron", () => {
  test("a quark's commands reach its own page's domains alone, in the revision it expects, and not once its call ended", async () => {
    const run = await surface("scope");
    expect(run.title).toBe("Fixture");
    for (const refused of Object.values(run.refused))
      expect(refused).toEqual({ code: "WEB_COMMAND_REFUSED" });
    expect(run.elsewhere).toEqual({ code: "WEB_SURFACE_GONE" });
    expect(run.closeElsewhere).toEqual({ code: "WEB_SURFACE_GONE" });
    expect(run.stale).toMatchObject({ code: "WEB_STALE_REVISION" });
    expect(run.cancelled).toEqual({ code: "ABORTED" });
    expect(run.titleAfter).toBe("Fixture");
    // A page with no background of its own shows Matter's window behind it.
    expect(run.behind).toEqual([0, 0, 0]);
  });

  test("Matter's own input is not the person's; theirs, in the page or on its cover, moves the revision on", async () => {
    const run = await surface("provenance");
    expect(run.matterKept).toBe(true);
    expect(run.heardMatter).toBe(0);
    expect(run.personMoved).toBe(true);
    expect(run.coverMoved).toBe(true);
    expect(run.inputs).toBeGreaterThanOrEqual(2);
    // Each says what Matter counted as the person's, and where.
    expect(run.what).toEqual([
      { kind: "mouseDown", from: "page", at: { x: 7, y: 9 } },
      { kind: "mouseWheel", from: "cover" },
    ]);
  });

  test("a page goes by itself only where its quark lets it and to web schemes, and its windows become what the quark set", async () => {
    const run = await surface("navigation");
    expect(run.url).toBe(pageUrl);
    expect(run.urlExcept).toBe(pageUrl);
    expect(run.blocked).toEqual([
      { url: `${otherSite}/`, by: "directive" },
      { url: `${otherSite}/denied`, by: "directive" },
      { url: `${otherSite}/window`, by: "directive" },
      { url: "ssh://example.com", by: "scheme" },
    ]);
    // Another app for a link of one it may open is the quark's to answer.
    expect(run.requests).toEqual([
      expect.objectContaining({ kind: "external-app", url: "mailto:someone@example.com" }),
    ]);
    expect(run.popups).toEqual([`${new URL(pageUrl).origin}/next`]);
  });

  test("a domain the quark enabled keeps its events through a load in another site's process", async () => {
    const run = await surface("events");
    expect(run.heard).toBe(true);
  });

  test("a page records only in the revision its quark expects, one recording at a time, shown on the page; stopped, its WebM is the quark's; at its limit it waits, and never stopped, its page closing takes it", async () => {
    const run = await surface("recording", "engine");
    expect(run.stale).toMatchObject({ code: "WEB_STALE_REVISION" });
    expect(run.shown).toEqual(["Recording"]);
    expect(run.busy).toEqual({ code: "WEB_RECORDING_BUSY" });
    expect(run.stopped.mimeType).toBe("video/webm");
    expect(run.stopped.bytes).toBeGreaterThan(0);
    // A WebM file begins with EBML's magic.
    expect(run.head).toBe("1a45dfa3");
    expect(run.kept).toBe(true);
    expect(run.ended).toBe("stopped");
    expect(run.shownAfter).toEqual([]);
    expect(run.waited).toBe(true);
    expect(run.nextFile).toBe(false);
  });

  test("only the person opens a page's inspector, in the revision they saw; closing takes any, and it closes with its page", async () => {
    const run = await surface("devtools");
    expect(run.byAgent).toEqual({ code: "WEB_PERSON_ONLY" });
    expect(run.stale).toEqual({ code: "WEB_STALE_REVISION" });
    expect(run.byPerson).toEqual({ value: undefined });
    expect(run.movedOn).toBe(true);
    expect(run.again).toEqual({ value: undefined });
    expect(run.byQuark).toEqual({ value: undefined });
    expect(run.windows).toBe(1);
  });

  test("a quark's process ending closes its pages and their popups: a request after it finds none, and nothing of them is heard after", async () => {
    const run = await surface("released");
    expect(run.closed).toBe("stopping");
    expect(run.after).toEqual({ code: "WEB_SURFACE_GONE" });
    expect(run.heardAfter).toBe(0);
    expect(run.windows).toBe(1);
  });

  test("a hidden draw stopped while it loads destroys its window, and a page Matter's page shows is served until the page loads again", async () => {
    const run = await surface("pages");
    expect(run.during).toBe(run.before + 1);
    expect(run.after).toBe(run.before);
    expect(run.shown).toBe(200);
    expect(run.gone).toBe("refused");
  });

  test("a page a check draws and the same page Matter's page shows carry one sheet, in the person's type and corners", async () => {
    const { checked, shown } = await surface("pageType");
    expect(shown).toBe(checked);
    expect(shown).toContain('@font-face { font-family: "Geist Mono"');
    expect(shown).toContain("src: url(data:font/woff2;base64,");
    expect(shown).toContain('--matter-font: "Geist Mono",');
    expect(shown).toContain("--matter-radius: 0px");
  });

  test("what a page asks waits for the quark that owns it, once, and ends with its document", async () => {
    const run = await surface("requests");
    expect(run.request).toMatchObject({ kind: "permission", permissions: ["location"] });
    expect(run.elsewhere).toEqual({ code: "WEB_REQUEST_GONE" });
    expect(run.wrong).toEqual({ code: "INVALID_INPUT" });
    expect(run.answered).toEqual({ value: undefined });
    expect(run.again).toEqual({ code: "WEB_REQUEST_GONE" });
    expect(run.late).toEqual({ code: "WEB_REQUEST_GONE" });
  });

  test("a request a popup window's page made ends with that window, and is its own document's", async () => {
    const run = await surface("popup-request");
    expect(run.request).toMatchObject({ kind: "external-app" });
    expect(run.request.document).not.toBe(run.guestDocument);
    expect(run.late).toEqual({ code: "WEB_REQUEST_GONE" });
  });

  test("a page that draws no background shows what is behind it, a fill its quark gives in CSS, or its own", async () => {
    const run = await surface("background");
    expect(run.clear).toEqual([0, 0, 0]);
    expect(run.filled).toEqual([255, 255, 255]);
    // As the compositor blends it, within a step.
    const [red, green, blue] = run.own;
    expect([red, green - 128, blue].every((step: number) => Math.abs(step) <= 2)).toBe(true);
  });

  test("a command's keys reach its page's focused field and never Matter's own, where the person's focus and typing stay", async () => {
    const run = await surface("keys");
    // "x", then ArrowLeft before it, then "yz" there.
    expect(run.field).toBe("yzx");
    expect(run.heard).toEqual(["x", "ArrowLeft", "Enter"]);
    expect(run.matterField).toBe("b");
    expect(run.matterFocus).toBe("matter-field");
    // Matter's own keys don't move the revision on.
    expect(run.moved).toBe(false);
    // What goes through the window's focus isn't sent.
    expect(run.commands).toEqual({ code: "WEB_COMMAND_REFUSED" });
    expect(run.composition).toEqual({ code: "WEB_COMMAND_REFUSED" });
  });

  test("in a frame of another site, the person's press counts and a key of theirs after an agent's click there doesn't reach it", async () => {
    const run = await surface("frames");
    expect(run.personPress).toEqual([{ kind: "mouseDown", from: "page" }]);
    // Neither the agent's click nor the key the person typed meanwhile is theirs to count.
    expect(run.afterAgent).toBe(0);
  });

  test("a person's typing after an agent's click goes back to their field, even where Matter's page heard no focus event", async () => {
    const run = await surface("returns", "component");
    // The agent's click took Matter's focus, unheard.
    expect(run.taken).toBe("WEBVIEW");
    // Their first key went nowhere; Matter's page took the focus back, and the next is theirs.
    expect(run.matterField).toBe("b");
    expect(run.matterFocus).toBe("matter-field");
    expect(run.page).toBe("");
  });

  // This joins the slot's focus sentinels to Chromium's real guest Tab order.
  // web-surface-ui simulates sentinel focus; only the guest can move between
  // BODY, its fields, and the surrounding page on actual Tab/Shift+Tab keys.
  test("Tab reaches a page at its slot, moves within it from there, goes on past either end to the controls beside the slot, and through what the place draws over the page in between", async () => {
    const run = await surface("tabOrder", "engine");
    // The page takes the focus as a whole; the next Tab is its own.
    expect(run.forward).toEqual([
      "address",
      "guest:BODY",
      "guest:first",
      "guest:last",
      "after",
      "other",
    ]);
    expect(run.backward).toEqual([
      "other",
      "after",
      "guest:BODY",
      "guest:last",
      "guest:first",
      "address",
    ]);
    expect(run.withChild.forward).toEqual([
      "address",
      "guest:BODY",
      "guest:first",
      "guest:last",
      "find",
      "after",
      "other",
    ]);
    expect(run.withChild.backward).toEqual([
      "other",
      "after",
      "find",
      "guest:BODY",
      "guest:last",
      "guest:first",
      "address",
    ]);
    // Reaching the page types nothing into it.
    expect(run.typed).toBe("");
  });

  test("one of Matter's own shortcuts pressed in a page reaches Matter once, after its quark's keys, and never from a command's or a held key; so does its command key tapped twice", async () => {
    const run = await surface("shellShortcuts");
    expect(run.own).toEqual({ quark: 1, shell: 0 });
    expect(run.shell).toHaveLength(1);
    expect(run.shell[0].press).toMatchObject({
      key: "k",
      code: "KeyK",
      altKey: false,
      shiftKey: false,
    });
    expect(run.keys).toEqual(["k", "a"]);
    expect(run.released).toEqual(["k", "a", "k"]);
    // Its command key tapped twice, which opens Matter's bar: that key alone.
    expect(run.tapped.press.key).toBe(process.platform === "darwin" ? "Meta" : "Control");
    // Not two Ctrl-clicks.
    expect(run.untapped).toBe(0);
  });

  test("shown is independent of attachment and parking keeps the guest's revision and commands", async () => {
    const run = await surface("shown");
    expect(run.before).toMatchObject({ attached: true, shown: false });
    expect(run.showing).toMatchObject({
      attached: true,
      shown: true,
      revision: run.before.revision,
    });
    expect(run.parked).toMatchObject({
      attached: true,
      shown: false,
      revision: run.before.revision,
    });
    expect(run.title).toBe("Fixture");
    expect(run.refused).toMatchObject({ code: "WEB_NOT_SHOWN" });
  });
});
