// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  QuarkSkillListing,
  ShownSkill,
  SkillsBridge,
  SkillsSyncView,
  YourSkill,
} from "../src/contract/skills.ts";
import { SkillsSettings } from "../src/renderer/settings/SkillsSettings.tsx";
import type { OpenedSkill } from "../src/renderer/settings/skill-parts.tsx";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import { wireMatterState } from "../src/server/wire-state.ts";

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
  claudeHasOwn: false,
  state: "ready",
  description: "Writes the release notes",
  body: "Group the changes by area.",
};
const BROKEN: YourSkill = {
  name: "broken",
  revision: "seen-2",
  files: "/home/someone/.agents/skills/broken",
  linked: false,
  claudeHasOwn: false,
  state: "unreadable",
};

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
    remove: vi.fn(async () => {}),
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

const render = async (
  skills: SkillsBridge,
  opened?: OpenedSkill,
  quarks: readonly QuarkDescriptor[] = [],
) => {
  const onOpen = vi.fn();
  const onAsk = vi.fn();
  await act(async () =>
    root.render(
      <SkillsSettings
        skills={skills}
        quarks={quarks}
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
  expect(section("skills-matter")?.querySelector(".skills-section-count")?.textContent).toBe("2");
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

test("sharing errors leave local skills available and a retry reads the current switch", async () => {
  const skills = bridgeOf([READY]);
  skills.sync.mockRejectedValueOnce(new Error("Sharing unavailable"));
  await render(skills);
  expect(container.textContent).toContain("Sharing unavailable");
  expect(container.textContent).toContain("Release notes");
  await act(async () => buttonNamed(container, "Try again").click());
  expect(container.querySelector('[role="switch"]')).toBeTruthy();
});
