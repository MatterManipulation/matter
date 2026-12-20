// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SkillDocument, SkillSource, SkillsBridge } from "../src/contract/skills.ts";
import { SkillDocumentView } from "../src/renderer/settings/SkillDocumentView.tsx";
import * as connection from "../src/renderer/shell/connection.tsx";
import { SkillFileChanged } from "../src/server/skill-files.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let element: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const initial: SkillDocument = {
  kind: "markdown",
  description: "When I ask for a summary",
  content: "Today",
  revision: "one",
};
const personal: SkillSource = { kind: "personal", name: "summary" };
async function open(doc = initial, source = personal) {
  const save = vi.fn<SkillsBridge["save"]>(
    async (_name, _path, revision, content, description) => ({
      ...doc,
      content,
      revision: `${revision}!`,
      ...(description !== undefined ? { description } : {}),
    }),
  );
  const file = vi.fn<SkillsBridge["file"]>(async () => doc);
  const skills = {
    file,
    save,
  };
  const onBusy = vi.fn();
  const onSaved = vi.fn();
  const onOpen = vi.fn();
  const render = async (revision: string) =>
    act(async () =>
      root.render(
        <SkillDocumentView
          skills={skills}
          source={source}
          onOpen={onOpen}
          entries={[
            { kind: "file", path: "examples/notes.md", size: 5, revision: "test" },
            { kind: "file", path: "picture.png", size: 5, revision: "pic" },
          ]}
          revision={revision}
          path="SKILL.md"
          openExternal={vi.fn()}
          onSaved={onSaved}
          onBusy={onBusy}
        />,
      ),
    );
  await render(doc.revision);
  return { save, file, onBusy, onSaved, render, onOpen };
}
const click = async (label: string) => {
  const button = Array.from(document.querySelectorAll("button")).find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent) === label,
  );
  if (!button) throw new Error(`Missing ${label} in ${element.textContent}`);
  await act(async () => button.click());
};
const type = async (text: string, selector = ".skill-draft") => {
  const field = element.querySelector(selector);
  if (!field) throw new Error("Missing field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const advance = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });

test("Markdown is read first. Edit previews immediately and saves both fields together", async () => {
  const { save, onBusy } = await open();
  expect(element.querySelector<HTMLTextAreaElement>(".skill-draft")).toBeNull();
  await click("Edit");
  await type("# Tomorrow");
  const description = element.querySelector<HTMLTextAreaElement>(".skill-description textarea");
  expect(description?.value).toBe(initial.description);
  expect(description?.labels?.[0]?.textContent).toContain("When to use");
  await type("On request", ".skill-description textarea");
  expect(element.querySelector(".skill-output h1")?.textContent).toBe("Tomorrow");
  expect(onBusy).toHaveBeenLastCalledWith(true);
  expect(save).not.toHaveBeenCalled();
  await advance();
  expect(save).toHaveBeenCalledExactlyOnceWith(
    { kind: "personal", name: "summary" },
    "SKILL.md",
    "one",
    "# Tomorrow",
    "On request",
  );
  expect(onBusy).toHaveBeenLastCalledWith(false);
  await click("Done");
  expect(element.querySelector(".skill-reading h1")?.textContent).toBe("Tomorrow");
  expect(element.textContent).toContain("On request");
});
test("the cheat sheet styles the selected text and Done flushes it", async () => {
  const { save } = await open();
  await click("Edit");
  element.querySelector<HTMLTextAreaElement>(".skill-draft")?.select();
  await click("Markdown");
  await click("Insert Bold");
  expect(element.querySelector(".skill-output strong")?.textContent).toBe("Today");
  await click("Done");
  expect(save.mock.calls[0]?.[3]).toBe("**Today**");
});
test("a second edit while saving waits for the first revision, even on Done", async () => {
  const { save, onSaved } = await open();
  const first = Promise.withResolvers<SkillDocument>();
  save.mockReturnValueOnce(first.promise);
  await click("Edit");
  await type("First");
  await advance();
  await type("Second");
  await click("Done");
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => first.resolve({ ...initial, revision: "two", content: "First" }));
  expect(save.mock.calls[1]?.slice(2, 4)).toEqual(["two", "Second"]);
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(element.textContent).toContain("Second");
});
test("a rejected draft survives reopening on its computer, keeps its original revision and clears on save", async () => {
  const who = vi.spyOn(connection, "useComputerId").mockReturnValue("desk");
  const { save } = await open();
  save.mockRejectedValueOnce(new Error("Changed elsewhere"));
  await click("Edit");
  await type("Keep this");
  await advance();
  await act(async () => root.render(null));
  who.mockReturnValue("other");
  await open();
  expect(element.textContent).toContain("Today");
  await act(async () => root.render(null));
  who.mockReturnValue("desk");
  const next = await open({ ...initial, revision: "two", content: "Changed" });
  expect(element.querySelector<HTMLTextAreaElement>(".skill-draft")?.value).toBe("Keep this");
  await advance();
  expect(next.save).not.toHaveBeenCalled();
  await click("Try again");
  expect(next.save).toHaveBeenCalledWith(
    { kind: "personal", name: "summary" },
    "SKILL.md",
    "one",
    "Keep this",
  );
  await act(async () => root.render(null));
  await open();
  expect(element.querySelector(".skill-draft")).toBeNull();
});
test("a failed save keeps the draft open until a successful retry", async () => {
  const { save, onBusy } = await open();
  save.mockRejectedValueOnce(new Error("Disk full"));
  await click("Edit");
  await type("Keep this");
  await click("Done");
  expect(onBusy).toHaveBeenLastCalledWith(true);
  expect(element.querySelector<HTMLTextAreaElement>(".skill-draft")?.value).toBe("Keep this");
  await click("Try again");
  expect(save).toHaveBeenCalledTimes(2);
  expect(onBusy).toHaveBeenLastCalledWith(false);
});
test("a file changed elsewhere while being edited can still be saved over, at the person's word", async () => {
  const { save, file } = await open();
  save.mockRejectedValueOnce(new SkillFileChanged());
  await click("Edit");
  await type("Mine");
  await advance();
  expect(element.textContent).toContain("changed somewhere else");
  file.mockResolvedValue({ ...initial, revision: "theirs", content: "Theirs" });
  await click("Keep mine");
  expect(save.mock.calls[1]?.slice(2, 4)).toEqual(["theirs", "Mine"]);
  expect(element.textContent).not.toContain("changed somewhere else");
});
test("quark Markdown can only be read", async () => {
  const { save } = await open(initial, { kind: "quark", quark: "skills", name: "skill-writing" });
  expect(element.textContent).toContain("Today");
  expect(element.textContent).not.toMatch(/Edit/);
  expect(save).not.toHaveBeenCalled();
});
test("a script is shown as source, with no edit actions", async () => {
  await open({ kind: "script", revision: "one", content: "echo hello" });
  expect(element.querySelector("pre")?.textContent).toBe("echo hello");
  expect(element.textContent).not.toMatch(/Edit/);
});
test("discard after a conflict reopens the current file without retrying a stale write", async () => {
  const { file, save, onBusy } = await open();
  save.mockRejectedValueOnce(new Error("Changed elsewhere"));
  await click("Edit");
  await type("Local words");
  await advance();
  await click("Discard changes");
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true }));
  });
  expect(save).toHaveBeenCalledTimes(1);
  file.mockResolvedValueOnce({ ...initial, revision: "two", content: "Another edit" });
  await click("Discard");
  expect(save).toHaveBeenCalledTimes(1);
  expect(element.textContent).toContain("Another edit");
  expect(onBusy).toHaveBeenLastCalledWith(false);
});
test("plain text has one pane and no formatting. Save works from the keyboard", async () => {
  const { save } = await open({ kind: "text", revision: "one", content: "Initial" });
  await click("Edit");
  await type("Plain **text**");
  expect(element.querySelector('[aria-label="Markdown"], [aria-label="Editor layout"]')).toBeNull();
  await act(async () => {
    element
      .querySelector("textarea")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
  });
  expect(save).toHaveBeenCalledExactlyOnceWith(
    { kind: "personal", name: "summary" },
    "SKILL.md",
    "one",
    "Plain **text**",
  );
});
test("an external edit refreshes a clean file without replacing a pending edit", async () => {
  const { render, file } = await open();
  file.mockResolvedValueOnce({ ...initial, revision: "next", content: "New text" });
  await render("next");
  expect(element.textContent).toContain("New text");
  await click("Edit");
  await type("In progress");
  await render("again");
  expect(element.querySelector<HTMLTextAreaElement>(".skill-draft")?.value).toBe("In progress");
});
test("links to files in the tree work in both the reader and preview", async () => {
  const { onOpen } = await open({ ...initial, content: "[Examples](examples/notes.md)" });
  await act(async () => element.querySelector("a")?.click());
  expect(onOpen).toHaveBeenCalledWith("examples/notes.md");
  await click("Edit");
  await act(async () => element.querySelector<HTMLAnchorElement>(".skill-output a")?.click());
  expect(onOpen).toHaveBeenCalledTimes(2);
});
test("images in Markdown resolve only against entries in this skill", async () => {
  const { file } = await open({
    ...initial,
    content: "![Local](picture.png) ![Other](../outside.png)",
  });
  expect(file.mock.calls.map((call) => call[1])).toEqual(["SKILL.md", "picture.png"]);
});
