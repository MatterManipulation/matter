// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode, useContext, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  QuarkSkillListing,
  ShownSkill,
  SkillDocument,
  SkillEntry,
  SkillNotGiven,
  SkillsBridge,
  SkillsSyncView,
  YourSkill,
} from "../src/contract/skills.ts";
import { connections } from "../src/renderer/connections.ts";
import { type HeadPlace, HeadPlaceContext } from "../src/renderer/head-place.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { SettingsPane } from "../src/renderer/settings/Setting.tsx";
import { SkillsSettings } from "../src/renderer/settings/SkillsSettings.tsx";
import { type OpenedSkill, SkillPanel } from "../src/renderer/settings/skill-parts.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import {
  openSettingsAtom,
  SHOWN_NOW,
  settingsChosenAtom,
  settingsTargetAtom,
} from "../src/renderer/shell/settings.ts";
import { settingsHeldAtom } from "../src/renderer/shell/unsaved.ts";
import { useWindowArea, windowAreaAtom } from "../src/renderer/use-window-area.ts";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import { wireMatterState } from "../src/server/wire-state.ts";
import { testFrame } from "../src/testing/test-frame.ts";
import { useEscapeLayer, WindowFrameContext } from "../src/ui/host.tsx";
import { pageStorage, scriptedPhone } from "./phone-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
/** The panel after the page, where a skill's files go. */
let place: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  place = document.createElement("div");
  document.body.append(container, place);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  place.remove();
});

const READY: YourSkill = {
  name: "release-notes",
  revision: "seen-1",
  files: "/home/someone/.agents/skills/release-notes/SKILL.md",
  linked: true,
  claudeHasOwn: false,
  onlyHere: false,
  state: "ready",
  description: "Writes the release notes",
};
const BROKEN: YourSkill = {
  name: "broken",
  revision: "seen-2",
  files: "/home/someone/.agents/skills/broken",
  linked: false,
  claudeHasOwn: false,
  onlyHere: false,
  state: "unreadable",
};

const file = (path: string): SkillEntry => ({ path, kind: "file", size: 1, revision: `r ${path}` });
const folder = (path: string): SkillEntry => ({ ...file(path), kind: "folder", size: 0 });
const ALONE = [file("SKILL.md")];
const FILES = [
  file("references/areas.md"),
  folder("scripts"),
  file("SKILL.md"),
  folder("references"),
  file("scripts/collect.sh"),
];

const bridgeOf = (found: readonly YourSkill[], listed: readonly QuarkSkillListing[] = []) =>
  ({
    yours: vi.fn(async () => found),
    quarks: vi.fn(async () => listed),
    guide: vi.fn(async () => [
      { name: "build", when: "making a quark from the starter" },
      { name: "data", when: "the backend: keeping data" },
    ]),
    read: vi.fn(async (skill: ShownSkill) =>
      skill.kind === "guide" ? `The ${skill.topic} topic's text.` : "",
    ),
    tree: vi.fn(async (): Promise<readonly SkillEntry[]> => ALONE),
    file: vi.fn(
      async (_source, path): Promise<SkillDocument> => ({
        kind: "markdown" as const,
        content: `What ${path} says.`,
        revision: `r ${path}`,
      }),
    ),
    save: vi.fn(async (_name, path, _revision, content) => ({
      kind: "markdown" as const,
      content,
      revision: `saved ${path}`,
    })),
    change: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    giveToAll: vi.fn(async (): Promise<readonly SkillNotGiven[]> => []),
    importFolder: vi.fn(async () => null),
    sync: vi.fn(async () => ({ ok: true as const, enabled: false, unshared: [], heldBack: [] })),
    setSync: vi.fn(async (enabled: boolean) => ({
      ok: true as const,
      enabled,
      unshared: [],
      heldBack: [],
    })),
    onSync: vi.fn(() => () => {}),
  }) satisfies SkillsBridge;

const ignore = () => {};

const render = async (
  skills: SkillsBridge,
  opened?: OpenedSkill,
  quarks: readonly QuarkDescriptor[] = [],
  others = false,
) => {
  const onOpen = vi.fn();
  const onAsk = vi.fn();
  const onUnsaved = vi.fn();
  await act(async () =>
    root.render(
      <SettingsPane heading="Skills" parent={opened ? { label: "Skills", onOpen } : undefined}>
        <SkillPanel value={{ place, show: ignore, picked: ignore }}>
          <SkillsSettings
            skills={skills}
            quarks={quarks}
            shown
            others={others}
            opened={opened}
            onOpen={onOpen}
            onAsk={onAsk}
            onShowFiles={async () => {}}
            onOpenQuark={() => {}}
            openExternal={() => {}}
            onUnsaved={onUnsaved}
          />
        </SkillPanel>
      </SettingsPane>,
    ),
  );
  return { onOpen, onAsk, onUnsaved };
};

const buttonNamed = (scope: ParentNode, text: string) => {
  const found = [...scope.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(text),
  );
  if (!found) throw new Error(`no button ${text}`);
  return found;
};

const labelled = (label: string) => {
  const found = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!found) throw new Error(`nothing labelled ${label}`);
  return found;
};

/** Chooses `item` in the menu the button labelled `label` opens. */
const choose = async (label: string, item: string) => {
  await act(async () => labelled(label).click());
  const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((each) =>
    each.textContent?.includes(item),
  );
  if (!found) throw new Error(`no ${item} in ${label}`);
  await act(async () => found.click());
};

const type = (field: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(async () => {
    const proto = field instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("the list shows the person's skills after Teach a skill, one Matter can't read said so", async () => {
  const skills = bridgeOf([BROKEN, READY]);
  const { onOpen, onAsk } = await render(skills);
  const tiles = [
    ...container.querySelectorAll('[aria-labelledby="skills-yours"] .skills-tile'),
  ].map((tile) => tile.textContent);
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

test("Create goes straight to the instructions, then reopening the skill starts in the reader", async () => {
  const skills = bridgeOf([]);
  const skill = { ...READY, name: "weekly-report", description: "For my team update" };
  const { onOpen } = await render(skills);
  await act(async () => buttonNamed(container, "New skill").click());
  const name = document.querySelector<HTMLInputElement>(".skill-form input");
  const when = document.querySelector<HTMLTextAreaElement>(".skill-form textarea");
  if (!name || !when) throw new Error("Missing skill form");
  await type(name, "Weekly report");
  await type(when, skill.description);
  skills.yours.mockResolvedValue([skill]);
  skills.file.mockResolvedValue({
    kind: "markdown",
    content: "",
    revision: "one",
    description: skill.description,
  });
  await act(async () => buttonNamed(document, "Create").click());
  expect(skills.change).toHaveBeenCalledWith(
    { kind: "personal", name: skill.name },
    {
      kind: "create",
      description: skill.description,
    },
  );
  const opened = onOpen.mock.calls[0]?.[0];
  expect(opened).toMatchObject({ kind: "yours", name: skill.name });
  await render(skills, opened);
  const draft = container.querySelector<HTMLTextAreaElement>(".skill-draft");
  if (!draft) throw new Error("Create should open the editor");
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe("");
  expect(container.querySelector<HTMLTextAreaElement>(".skill-description textarea")?.value).toBe(
    skill.description,
  );
  expect(container.querySelector(".skill-editor")?.getAttribute("data-view")).toBe("both");
  expect(skills.save).not.toHaveBeenCalled();
  await type(draft, "# Start with the highlights");
  expect(container.querySelector(".skill-output h1")?.textContent).toBe(
    "Start with the highlights",
  );
  await act(async () => buttonNamed(container, "Done").click());
  expect(skills.save).toHaveBeenCalledWith(
    { kind: "personal", name: skill.name },
    "SKILL.md",
    "one",
    draft.value,
  );
  expect(container.querySelector(".skill-reader")).toBeTruthy();
  skills.file.mockResolvedValue({ kind: "markdown", content: draft.value, revision: "two" });
  await render(skills);
  await render(skills, { kind: "yours", name: skill.name });
  expect(container.querySelector(".skill-reader")).toBeTruthy();
  expect(container.querySelector(".skill-draft")).toBeNull();
});

test("Remove asks first, says a link alone goes, and sends the revision the person saw", async () => {
  const skills = bridgeOf([READY]);
  const { onOpen } = await render(skills, { kind: "yours", name: "release-notes" });
  expect(container.textContent).toContain("What SKILL.md says.");
  await choose("Actions for Release notes", "Remove skill…");
  const dialog = document.querySelector(".matter-confirm-modal");
  if (!dialog) throw new Error("no confirmation");
  expect(dialog.textContent).toContain("the link goes, and what it leads to stays");
  expect(skills.remove).not.toHaveBeenCalled();
  await act(async () => buttonNamed(dialog, "Remove").click());
  expect(skills.remove).toHaveBeenCalledWith({ kind: "personal", name: "release-notes" }, "seen-1");
  expect(onOpen).toHaveBeenCalledWith(undefined);
});

test("a refused removal shows why on the skill's page and reads the skills again", async () => {
  const skills = bridgeOf([READY]);
  skills.remove.mockRejectedValueOnce(new Error("That skill changed since you opened it"));
  await render(skills, { kind: "yours", name: "release-notes" });
  const readsBefore = skills.yours.mock.calls.length;
  await choose("Actions for Release notes", "Remove skill…");
  const dialog = document.querySelector(".matter-confirm-modal");
  if (!dialog) throw new Error("no confirmation");
  await act(async () => buttonNamed(dialog, "Remove").click());
  expect(container.textContent).toContain("That skill changed since you opened it");
  expect(skills.yours.mock.calls.length).toBeGreaterThan(readsBefore);
});

/** A quark with skills, as main holds it: its manifest whole. */
const skilled = (
  id: string,
  title: string,
  source: QuarkDescriptor["source"],
  skills: { name: string; description: string }[],
): QuarkDescriptor => ({
  manifest: {
    id,
    title,
    version: "1.0.0",
    kit: "2026.11.30.05",
    description: title,
    icon: "icon.svg",
    operations: [],
    skills,
  },
  installation: `i-${id}`,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source,
  skillsFolder: `/packages/${id}/skills`,
});

test("quarks' skills come from main's answer, the window's quarks carrying none of them", async () => {
  const held = [
    skilled("skills", "Matter's skills", { kind: "matter" }, [
      { name: "skill-writing", description: "For do it this way every time." },
    ]),
    skilled("notes", "Notes", { kind: "folder", path: "/notes" }, [
      { name: "notes", description: "Use for the person's notes." },
    ]),
  ];
  // What the window gets: manifests without their skills.
  const { quarks } = wireMatterState({ quarks: held } as unknown as MatterState);
  expect(quarks.some((quark) => quark.manifest.skills !== undefined)).toBe(false);
  const skills = bridgeOf(
    [],
    [
      {
        installation: "i-skills",
        quark: "skills",
        name: "skill-writing",
        description: "For do it this way every time.",
        fromMatter: true,
      },
      {
        installation: "i-notes",
        quark: "notes",
        name: "notes",
        description: "Use for the person's notes.",
        fromMatter: false,
      },
    ],
  );
  const { onOpen } = await render(skills, undefined, quarks);
  const section = (id: string) => container.querySelector(`[aria-labelledby="${id}"]`);
  expect(section("skills-matter")?.textContent).toContain("For do it this way every time.");
  expect(section("skills-matter")?.querySelectorAll("button")).toHaveLength(2);
  expect(section("skills-quarks")?.textContent).toContain("Use for the person's notes.");
  await act(async () => buttonNamed(container, "Use for the person's notes.").click());
  expect(onOpen).toHaveBeenCalledWith({ kind: "quark", quark: "notes", skill: "notes" });

  // Read again once the quarks the page has change: one turned off.
  const reads = skills.quarks.mock.calls.length;
  await render(skills, undefined, [
    quarks[0] as QuarkDescriptor,
    { ...(quarks[1] as QuarkDescriptor), status: "disabled", enabled: false },
  ]);
  expect(skills.quarks.mock.calls.length).toBeGreaterThan(reads);
});

test("a skill Claude has another of under its name says Claude reads that one", async () => {
  await render(bridgeOf([READY]), { kind: "yours", name: "release-notes" });
  expect(container.textContent).not.toContain("Claude reads");
  await render(bridgeOf([{ ...READY, claudeHasOwn: true }]), {
    kind: "yours",
    name: "release-notes",
  });
  expect(container.textContent).toContain(
    "Claude reads its own skill of this name, in its own skills folder, not this one.",
  );
});

test("skills only one agent has get a section, and are read and saved in that agent's folder", async () => {
  const mine = { ...READY, linked: false };
  const skills = bridgeOf([mine]);
  await render(skills);
  expect(container.textContent).not.toContain("Only in");

  // Of the same name as one of the person's own, the two never mix.
  const claudes = { ...mine, revision: "claude-1", only: "claude" } as const;
  skills.yours.mockResolvedValue([mine, claudes]);
  await act(async () => root.render(null));
  const { onOpen } = await render(skills);
  await act(async () => buttonNamed(container, "Only in Claude").click());
  await act(async () => labelled("Select Release notes").click());
  skills.giveToAll.mockResolvedValue([
    { name: mine.name, problem: { code: "SKILL_EXISTS", message: "Taken" } },
  ]);
  await act(async () => buttonNamed(container, "Use with all agents").click());
  expect(skills.giveToAll).toHaveBeenCalledWith("claude", [
    { name: mine.name, revision: "claude-1" },
  ]);
  const row = container.querySelector("li");
  expect(row?.textContent).toContain("You already have a skill with this name.");
  await act(async () => row?.querySelector("button")?.click());
  const opened = { kind: "yours", name: mine.name, only: "claude" } as const;
  expect(onOpen).toHaveBeenCalledWith(opened);

  await render(skills, opened);
  const source = { kind: "personal", name: mine.name, only: "claude" };
  expect(skills.file).toHaveBeenLastCalledWith(source, "SKILL.md");
  await act(async () => buttonNamed(container, "Edit").click());
  const draft = container.querySelector<HTMLTextAreaElement>(".skill-draft");
  if (!draft) throw new Error("no draft");
  await type(draft, "Claude's words");
  await act(async () => buttonNamed(container, "Done").click());
  expect(skills.save).toHaveBeenCalledWith(source, "SKILL.md", "r SKILL.md", "Claude's words");
});

test("Building quarks lists its topics, and a topic opens to its text, read as it opens", async () => {
  const skills = bridgeOf([]);
  await render(skills, { kind: "guide" });
  expect(container.textContent).toContain("Topics");
  expect(container.textContent).not.toContain("What it tells them");
  expect(container.textContent).toContain("the backend: keeping data");
  expect(skills.read).not.toHaveBeenCalled();
  const data = buttonNamed(container, "the backend: keeping data");
  await act(async () => data.click());
  expect(data.getAttribute("aria-expanded")).toBe("true");
  expect(skills.read).toHaveBeenCalledWith({ kind: "guide", topic: "data" });
  expect(container.textContent).toContain("The data topic's text.");
  expect(container.textContent).not.toContain("The build topic's text.");
});

test("sharing follows newer pushes, including held-back skills and computers needing an update", async () => {
  const skills = bridgeOf([READY]);
  let push!: (view: SkillsSyncView) => void;
  const stop = vi.fn();
  const pending = Promise.withResolvers<SkillsSyncView>();
  const setSync = vi.fn(() => pending.promise);
  await render({
    ...skills,
    setSync,
    onSync(listener) {
      push = listener;
      return stop;
    },
  });
  const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]');
  expect(toggle?.getAttribute("aria-checked")).toBe("false");
  await act(async () => toggle?.click());
  expect(setSync).not.toHaveBeenCalled();
  await act(async () => buttonNamed(document.body, "Share skills").click());
  expect(setSync).toHaveBeenCalledWith(true);
  skills.yours.mockResolvedValue([READY, BROKEN]);
  await act(async () =>
    push({
      ok: true,
      enabled: true,
      heldBack: [{ name: READY.name, reason: "link" }],
      unshared: [{ name: "Laptop", id: "peer", reason: "needsUpdate" }],
    }),
  );
  await act(async () => pending.resolve({ ok: true, enabled: true, heldBack: [], unshared: [] }));
  expect(toggle?.getAttribute("aria-checked")).toBe("true");
  expect(buttonNamed(container, "Release notes").textContent).toContain("Not shared");
  expect(container.textContent).toContain("Update Matter on Laptop");
  expect(container.textContent).toContain("Matter can't read this skill");
  await act(async () => push({ ok: true, enabled: false, heldBack: [], unshared: [] }));
  expect(toggle?.getAttribute("aria-checked")).toBe("false");
  expect(container.textContent).not.toContain("Not shared");
  await act(async () => root.render(null));
  expect(stop).toHaveBeenCalledOnce();
});

test("a skill is kept on this computer from its card, which stays closed, and shared again", async () => {
  const ready = { ...READY, linked: false };
  const skills = bridgeOf([ready]);
  const view = (heldBack: Extract<SkillsSyncView, { ok: true }>["heldBack"]) =>
    ({ ok: true, enabled: true, unshared: [], heldBack }) as const;
  let push!: (view: SkillsSyncView) => void;
  const { onOpen } = await render({
    ...skills,
    sync: async () => view([]),
    onSync(listener) {
      push = listener;
      return () => {};
    },
  });
  const here = () => labelled("Only on this computer: Release notes");
  const source = { kind: "personal", name: READY.name };
  await act(async () => here().click());
  expect(document.body.textContent).toContain("Matter removes it there");
  expect(skills.change).not.toHaveBeenCalled();
  await act(async () => buttonNamed(document.body, "Keep").click());
  expect(skills.change).toHaveBeenLastCalledWith(source, { kind: "onlyHere", on: true });
  skills.yours.mockResolvedValue([{ ...ready, onlyHere: true }]);
  await act(async () => push(view([{ name: READY.name, reason: "onlyHere" }])));
  expect(here().getAttribute("aria-checked")).toBe("true");
  expect(container.textContent).not.toContain("Not shared");
  await act(async () => here().click());
  expect(skills.change).toHaveBeenCalledOnce();
  const ask = document.querySelector(".matter-confirm-modal");
  if (!ask) throw new Error("no question");
  await act(async () => buttonNamed(ask, "Share").click());
  expect(skills.change).toHaveBeenLastCalledWith(source, { kind: "onlyHere", on: false });
  expect(onOpen).not.toHaveBeenCalled();
  // One that can't be shared says why instead.
  await act(async () => push(view([{ name: READY.name, reason: "link" }])));
  expect(container.querySelector('[aria-label^="Only on"]')).toBeNull();
});

test("before sharing starts, the list offers to keep a skill here once there is another computer, and its page always", async () => {
  const skills = bridgeOf([{ ...READY, linked: false }]);
  const offered = () =>
    container.querySelector('[aria-label="Only on this computer: Release notes"]');
  await render(skills);
  expect(offered()).toBeNull();
  await render(skills, undefined, [], true);
  expect(offered()).toBeTruthy();
  await render(skills, { kind: "yours", name: READY.name });
  expect(offered()).toBeTruthy();
  // A link is never shared.
  skills.yours.mockResolvedValue([READY]);
  await act(async () => root.render(null));
  await render(skills, { kind: "yours", name: READY.name });
  expect(offered()).toBeNull();
});

test("sharing errors leave local skills available and a retry reads the current switch", async () => {
  const skills = bridgeOf([READY]);
  skills.sync.mockRejectedValueOnce(new Error("Sharing unavailable"));
  await render(skills);
  expect(container.textContent).toContain("Sharing unavailable");
  expect(container.textContent).toContain("Release notes");
  await act(async () => buttonNamed(container, "Try again").click());
  expect(container.querySelector('[role="switch"]')).toBeTruthy();
});

test("a skill of one file shows no file tree, and one of several keeps its folds while editing", async () => {
  const skills = bridgeOf([READY]);
  await render(skills, { kind: "yours", name: "release-notes" });
  expect(document.querySelector('[aria-label="Files in this skill"]')).toBeNull();
  skills.tree.mockResolvedValue(FILES);
  await act(async () => root.render(null));
  await render(skills, { kind: "yours", name: "release-notes" });
  const files = labelled("Files in this skill");
  expect(files.textContent).toContain("areas.md");
  await act(async () => buttonNamed(files, "references").click());
  expect(files.textContent).not.toContain("areas.md");
  await act(async () => buttonNamed(container, "Edit").click());
  expect(labelled("Files in this skill")).toBe(files);
  expect(files.textContent).not.toContain("areas.md");
  expect(files.textContent).toContain("collect.sh");
});

test("renaming the folder the opened file is in sends what the person saw, and the file stays open", async () => {
  const skills = bridgeOf([READY]);
  skills.tree.mockResolvedValue(FILES);
  const { onOpen } = await render(skills, {
    kind: "yours",
    name: "release-notes",
    path: "references/areas.md",
  });
  await choose("Actions for references", "Rename…");
  const field = labelled("references's name") as HTMLInputElement;
  await type(field, "notes");
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(skills.change).toHaveBeenCalledWith(
    { kind: "personal", name: "release-notes" },
    {
      kind: "move",
      path: "references",
      to: "notes",
      revision: "r references",
    },
  );
  expect(onOpen).toHaveBeenCalledWith({
    kind: "yours",
    name: "release-notes",
    path: "notes/areas.md",
  });
});

test("a refused removal of a file says why and leaves it listed", async () => {
  const skills = bridgeOf([READY]);
  skills.tree.mockResolvedValue(FILES);
  skills.change.mockRejectedValueOnce(new Error("That file changed since you opened it"));
  await render(skills, { kind: "yours", name: "release-notes", path: "scripts/collect.sh" });
  await choose("Actions for collect.sh", "Remove…");
  expect(skills.change).not.toHaveBeenCalled();
  const dialog = document.querySelector(".matter-confirm-modal");
  if (!dialog) throw new Error("no confirmation");
  await act(async () => buttonNamed(dialog, "Remove").click());
  expect(skills.change).toHaveBeenCalledWith(
    { kind: "personal", name: "release-notes" },
    {
      kind: "remove",
      path: "scripts/collect.sh",
      revision: "r scripts/collect.sh",
    },
  );
  expect(container.textContent).toContain("That file changed since you opened it");
  expect(place.textContent).toContain("collect.sh");
});

test("a quark's skill shows its files and offers nothing that changes them", async () => {
  const quark = skilled("notes", "Notes", { kind: "folder", path: "/notes" }, []);
  const skills = bridgeOf(
    [],
    [
      {
        installation: "i-notes",
        quark: "notes",
        name: "notes",
        description: "Use for the person's notes.",
        fromMatter: false,
      },
    ],
  );
  skills.tree.mockResolvedValue(FILES);
  await render(skills, { kind: "quark", quark: "notes", skill: "notes" }, [quark]);
  expect(skills.tree).toHaveBeenCalledWith({ kind: "quark", quark: "notes", name: "notes" });
  expect(container.textContent).toContain("Comes with Notes");
  expect(place.textContent).toContain("references");
  expect(document.querySelector('[aria-label^="Actions for"], [aria-label^="New "]')).toBeNull();
  expect([...container.querySelectorAll("button")].map((each) => each.textContent)).not.toContain(
    "Edit",
  );
});

test("a skill removed elsewhere keeps its page while a change to it isn't saved", async () => {
  const skills = bridgeOf([READY]);
  let push!: (view: SkillsSyncView) => void;
  const opened = { kind: "yours", name: "release-notes" } as const;
  const bridge: SkillsBridge = {
    ...skills,
    save: async () => Promise.reject(new Error("That skill is no longer there")),
    onSync(listener) {
      push = listener;
      return () => {};
    },
  };
  const { onUnsaved } = await render(bridge, opened);
  await act(async () => buttonNamed(container, "Edit").click());
  const draft = container.querySelector<HTMLTextAreaElement>(".skill-draft");
  if (!draft) throw new Error("no draft");
  await type(draft, "My unsaved words");
  expect(onUnsaved).toHaveBeenLastCalledWith(true);
  skills.yours.mockResolvedValue([]);
  await act(async () => push({ ok: true, enabled: true, heldBack: [], unshared: [] }));
  expect(container.querySelector<HTMLTextAreaElement>(".skill-draft")?.value).toBe(
    "My unsaved words",
  );
});

test("Settings stays on a file that isn't saved, then goes where the person last asked", () => {
  const registry = AtomRegistry.make();
  const here = { page: "skills", skill: { kind: "yours", name: "release-notes" } } as const;
  registry.set(settingsTargetAtom, here);
  registry.set(settingsHeldAtom, true);
  registry.set(settingsTargetAtom, { page: "about" });
  registry.set(settingsTargetAtom, { page: "quarks" });
  expect(registry.get(settingsTargetAtom)).toEqual(here);
  expect(registry.get(settingsHeldAtom)).toBe(true);
  registry.set(settingsHeldAtom, false);
  expect(registry.get(settingsTargetAtom)).toEqual({ page: "quarks" });
  expect(registry.get(settingsHeldAtom)).toBe(false);
});

test("another computer, asked for while a file isn't saved, waits for it", () => {
  const registry = AtomRegistry.make();
  registry.set(settingsChosenAtom, "studio");
  registry.set(settingsTargetAtom, { page: "skills" });
  registry.set(settingsHeldAtom, true);
  // Settings opened for a quark of another computer takes both along.
  registry.set(openSettingsAtom, { target: { quark: "board" }, on: { computer: "mini" } });
  expect(registry.get(settingsChosenAtom)).toBe("studio");
  expect(registry.get(settingsTargetAtom)).toEqual({ page: "skills" });
  expect(registry.get(settingsHeldAtom)).toBe(true);
  registry.set(settingsHeldAtom, false);
  expect(registry.get(settingsChosenAtom)).toBe("mini");
  expect(registry.get(settingsTargetAtom)).toEqual({ quark: "board" });

  // Back at the one it is at, nothing waits.
  registry.set(settingsHeldAtom, true);
  registry.set(settingsChosenAtom, "studio");
  registry.set(settingsChosenAtom, "mini");
  expect(registry.get(settingsHeldAtom)).toBe(false);
});

test("Settings closes once its file is saved, unless it was opened again meanwhile", async () => {
  let registry!: AtomRegistry.AtomRegistry;
  let close!: ReturnType<typeof useWindowArea>["close"];
  function Area() {
    registry = useContext(RegistryContext);
    close = useWindowArea().close;
    return null;
  }
  await act(async () =>
    root.render(
      <ShellAtoms
        device={phoneDevice(scriptedPhone([]).bridge, pageStorage())}
        held={connections(null, [])}
      >
        <Area />
      </ShellAtoms>,
    ),
  );
  await act(async () => registry.set(openSettingsAtom, { on: SHOWN_NOW }));
  const open = () => registry.get(windowAreaAtom).open.includes("settings");
  await act(async () => registry.set(settingsHeldAtom, true));
  await act(async () => close("settings"));
  expect(open()).toBe(true);
  await act(async () => registry.set(openSettingsAtom, { on: SHOWN_NOW }));
  await act(async () => registry.set(settingsHeldAtom, false));
  expect(open()).toBe(true);

  await act(async () => registry.set(settingsHeldAtom, true));
  await act(async () => close("settings"));
  await act(async () => registry.set(settingsHeldAtom, false));
  expect(open()).toBe(false);
  // Nothing unsaved, it closes at once.
  await act(async () => registry.set(openSettingsAtom, { on: SHOWN_NOW }));
  await act(async () => close("settings"));
  expect(open()).toBe(false);
});

test("Discard cancels Keep mine while it waits for the current file", async () => {
  const skills = bridgeOf([{ ...READY, linked: false }]);
  skills.save.mockRejectedValueOnce({ code: "SKILL_FILE_CHANGED", message: "File changed" });
  await render(skills, { kind: "yours", name: READY.name });
  await act(async () => buttonNamed(container, "Edit").click());
  const draft = container.querySelector<HTMLTextAreaElement>(".skill-draft");
  if (!draft) throw new Error("no draft");
  await type(draft, "My edit");
  await act(async () => buttonNamed(container, "Done").click());

  const latest = { kind: "markdown", content: "The other edit", revision: "two" } as const;
  const waiting = Promise.withResolvers<SkillDocument>();
  skills.file.mockResolvedValue(latest).mockReturnValueOnce(waiting.promise);
  await act(async () => buttonNamed(container, "Keep mine").click());
  await act(async () => buttonNamed(container, "Discard changes").click());
  const dialog = document.querySelector('[role="dialog"]');
  if (!dialog) throw new Error("no discard dialog");
  await act(async () => buttonNamed(dialog, "Discard").click());
  await act(async () => waiting.resolve(latest));

  expect(skills.save).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain(latest.content);
});

test("Keep mine restores the draft description when the other edit changed it", async () => {
  const skills = bridgeOf([{ ...READY, linked: false }]);
  skills.file.mockResolvedValue({
    kind: "markdown",
    content: "Original",
    description: "My description",
    revision: "one",
  });
  skills.save.mockRejectedValueOnce({ code: "SKILL_FILE_CHANGED", message: "File changed" });
  await render(skills, { kind: "yours", name: READY.name });
  await act(async () => buttonNamed(container, "Edit").click());
  const draft = container.querySelector<HTMLTextAreaElement>(".skill-draft");
  if (!draft) throw new Error("no draft");
  await type(draft, "My edit");
  await act(async () => buttonNamed(container, "Done").click());
  skills.file.mockResolvedValue({
    kind: "markdown",
    content: "Other edit",
    description: "Other description",
    revision: "two",
  });
  await act(async () => buttonNamed(container, "Keep mine").click());
  expect(skills.save).toHaveBeenLastCalledWith(
    { kind: "personal", name: READY.name },
    "SKILL.md",
    "two",
    "My edit",
    "My description",
  );
});

/** A sheet open over a phone's page, held while it is busy, as Rename's is. */
function OpenSheet({ held, onClose }: { held: boolean; onClose(): void }) {
  const sheet = useRef<HTMLDivElement>(null);
  useEscapeLayer(onClose, true, () => sheet.current, { held });
  return <div ref={sheet}>Rename</div>;
}

/** A page under the window's drawer (its list or its Files), as a compact window lays it. */
function UnderDrawer({ children }: { children: ReactNode }) {
  const frame = useContext(WindowFrameContext);
  return (
    <WindowFrameContext
      value={frame && { ...frame, endPanel: { ...frame.endPanel, drawerOpen: true } }}
    >
      {children}
    </WindowFrameContext>
  );
}

test("on a phone a skill's page has no title row: the pill names it, and its Back, Escape and the system's Back go to Skills, what is over it first", async () => {
  const frame = testFrame({ compact: true });
  const said: HeadPlace[] = [];
  const show = (place: HeadPlace) => {
    said.push(place);
    return () => {};
  };
  const did: string[] = [];
  const onOpen = () => did.push("skills");
  const page = (over?: ReactNode, parent = true, drawer = false) => {
    const shown = (
      <HeadPlaceContext value={show}>
        <div data-window-id="settings">
          <SettingsPane
            heading="Release notes"
            parent={parent ? { label: "Skills", onOpen } : undefined}
          >
            {/* A field that saves as it loses the focus, as a quark's text setting does. */}
            <input aria-label="Instructions" onBlur={() => did.push("saved")} />
            {over}
          </SettingsPane>
        </div>
      </HeadPlaceContext>
    );
    return frame.wrap(drawer ? <UnderDrawer>{shown}</UnderDrawer> : shown);
  };
  const field = () => container.querySelector<HTMLInputElement>('[aria-label="Instructions"]');
  const pressEscape = () =>
    act(async () =>
      field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
  await act(async () => root.render(page()));
  // No Skills or title drawn over the page; the heading stays for the focus and screen readers.
  expect([...container.querySelectorAll("button")].some((b) => b.textContent === "Skills")).toBe(
    false,
  );
  expect(container.querySelector('h2[tabindex="-1"]')?.textContent).toBe("Release notes");
  expect(said.at(-1)).toMatchObject({ place: "Release notes", back: { label: "Back to Skills" } });
  // Each way back saves what is typed first, as a tap elsewhere does.
  for (const leave of [
    () => act(async () => said.at(-1)?.back?.onBack()),
    pressEscape,
    () => act(async () => void frame.back()),
  ]) {
    did.length = 0;
    field()?.focus();
    await leave();
    expect(did).toEqual(["saved", "skills"]);
  }
  // A sheet over the page hears Back first, and holds it while busy.
  const sheet: string[] = [];
  await act(async () => root.render(page(<OpenSheet held onClose={() => sheet.push("closed")} />)));
  did.length = 0;
  await act(async () => said.at(-1)?.back?.onBack());
  expect([did, sheet]).toEqual([[], []]);
  await act(async () =>
    root.render(page(<OpenSheet held={false} onClose={() => sheet.push("closed")} />)),
  );
  await act(async () => said.at(-1)?.back?.onBack());
  expect([did, sheet]).toEqual([[], ["closed"]]);
  // Under the window's drawer, Escape and the system's Back leave the page where it is.
  await act(async () => root.render(page(undefined, true, true)));
  await pressEscape();
  expect(frame.back()).toBe("none");
  expect(did).toEqual([]);
  // A page with no parent leaves Back to the window: its list, then home.
  await act(async () => root.render(page(undefined, false)));
  expect(said.at(-1)).toEqual({ place: "Release notes" });
  expect(frame.back()).toBe("none");
});
