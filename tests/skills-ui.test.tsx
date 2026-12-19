// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SkillsBridge, YourSkill } from "../src/contract/skills.ts";
import { SkillsSettings } from "../src/renderer/settings/SkillsSettings.tsx";
import type { OpenedSkill } from "../src/renderer/settings/skill-parts.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const READY: YourSkill = {
  name: "release-notes",
  revision: "seen-1",
  files: "/home/someone/.agents/skills/release-notes/SKILL.md",
  linked: true,
  state: "ready",
  description: "Writes the release notes",
  body: "Group the changes by area.",
};
const BROKEN: YourSkill = {
  name: "broken",
  revision: "seen-2",
  files: "/home/someone/.agents/skills/broken",
  linked: false,
  state: "unreadable",
};

const bridgeOf = (found: readonly YourSkill[]) =>
  ({
    yours: vi.fn(async () => found),
    read: vi.fn(async () => ""),
    remove: vi.fn(async () => {}),
    importFolder: vi.fn(async () => null),
  }) satisfies SkillsBridge;

const render = async (skills: SkillsBridge, opened?: OpenedSkill) => {
  const onOpen = vi.fn();
  const onAsk = vi.fn();
  await act(async () =>
    root.render(
      <SkillsSettings
        skills={skills}
        quarks={[]}
        shown
        opened={opened}
        onOpen={onOpen}
        onAsk={onAsk}
        onShowFiles={async () => {}}
        onOpenQuark={() => {}}
        openExternal={() => {}}
      />,
    ),
  );
  return { onOpen, onAsk };
};

const buttonNamed = (scope: ParentNode, text: string) => {
  const found = [...scope.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(text),
  );
  if (!found) throw new Error(`no button ${text}`);
  return found;
};

test("the list shows the person's skills after Teach a skill, one Matter can't read said so", async () => {
  const skills = bridgeOf([BROKEN, READY]);
  const { onOpen, onAsk } = await render(skills);
  const tiles = [...container.querySelectorAll(".skills-tile")].map((tile) => tile.textContent);
  expect(tiles).toEqual([
    expect.stringContaining("Teach a skill"),
    expect.stringContaining("Matter can't read this skill."),
    expect.stringContaining("Writes the release notes"),
  ]);
  await act(async () => buttonNamed(container, "Teach a skill").click());
  expect(onAsk).toHaveBeenCalledWith("Teach a skill: ");
  await act(async () => buttonNamed(container, "Writes the release notes").click());
  expect(onOpen).toHaveBeenCalledWith({ kind: "yours", name: "release-notes" });
});

test("Remove asks first, says a link alone goes, and sends the revision the person saw", async () => {
  const skills = bridgeOf([READY]);
  const { onOpen } = await render(skills, { kind: "yours", name: "release-notes" });
  expect(container.textContent).toContain("Group the changes by area.");
  await act(async () => buttonNamed(container, "Remove").click());
  const dialog = document.querySelector(".matter-confirm-modal");
  if (!dialog) throw new Error("no confirmation");
  expect(dialog.textContent).toContain("the link goes, and what it leads to stays");
  expect(skills.remove).not.toHaveBeenCalled();
  await act(async () => buttonNamed(dialog, "Remove").click());
  expect(skills.remove).toHaveBeenCalledWith("release-notes", "seen-1");
  expect(onOpen).toHaveBeenCalledWith(undefined);
});

test("a refused removal shows why on the skill's page and reads the skills again", async () => {
  const skills = bridgeOf([READY]);
  skills.remove.mockRejectedValueOnce(new Error("That skill changed since you opened it"));
  await render(skills, { kind: "yours", name: "release-notes" });
  const readsBefore = skills.yours.mock.calls.length;
  await act(async () => buttonNamed(container, "Remove").click());
  const dialog = document.querySelector(".matter-confirm-modal");
  if (!dialog) throw new Error("no confirmation");
  await act(async () => buttonNamed(dialog, "Remove").click());
  expect(container.textContent).toContain("That skill changed since you opened it");
  expect(skills.yours.mock.calls.length).toBeGreaterThan(readsBefore);
});
