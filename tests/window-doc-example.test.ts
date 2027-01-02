// The complete first window test published in `docs/quark-contract.md` and
// `quarkGuide("testing")` is byte-identical to a real file that passes
// `matter-quark check` (zero errors, zero warnings) and runs under Vitest; the
// storage test the contract shows is the starter's own, which the workshop's
// tests run (`workshop-examples.test.ts`).
import { spawnSync } from "node:child_process";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { quarkGuide } from "../src/quark-host/quark-guide.ts";
import { KIT_COMMAND } from "./host-fixture.ts";

const roots: string[] = [];
afterEach(() =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

function extractExample(text: string): string {
  const match = text.match(/```tsx\n(\/\/ @vitest-environment jsdom[\s\S]*?)\n```/);
  if (!match?.[1]) throw new Error("Expected a complete tsx window test block");
  return `${match[1]}\n`;
}

/** The parts topic build shows, as a window that uses each, and its icon
 * names, each way: one the kit hasn't, or has and the guide hasn't, fails. */
function partsExample(text: string): string {
  const [, hook, parts, icons] =
    text.match(/\n {2}(const menu = .*)\n([\s\S]*?)\n\nIcon names, all there are: ([\w ]+)\./) ??
    [];
  if (!hook || !parts || !icons) throw new Error("Expected topic build's parts and icon names");
  const plain = (lines: string) => lines.replace(/ {3}\/\/ .*$/gm, "");
  return `import { ActionMenu, Button, ConfirmModal, Icon, type IconName, relativeTime, TextField, useActionMenu, useNow } from "@matter/ui";

export function Parts({ name, day, at, setDay, ask, remove, keep }: { name: string; day: string; at: number; setDay: (day: string) => void; ask: () => void; remove: () => void; keep: () => void }) {
  ${plain(hook)};
  return (
    <>
${plain(parts)}
    </>
  );
}
export const icons = { ${icons
    .split(" ")
    .map((icon) => `${icon}: 0`)
    .join(", ")} } satisfies Record<IconName, 0>;
`;
}

/** Each case runs the kit's own commands on a quark, whole processes that
 * take 10 to 20 seconds on a small machine. */
const KIT_RUN_MS = 60_000;

test(
  "the documented first window test is byte-identical in contract and guide, and passes check and Vitest, and the guide's window parts pass check",
  async () => {
    const fixture = await readFile(resolve("tests/fixtures/window-doc-example.tsx.txt"), "utf8");
    const contract = await readFile(resolve("docs/quark-contract.md"), "utf8");
    const guide = quarkGuide({ home: "/home" }).read("testing");

    expect(extractExample(contract)).toBe(fixture);
    expect(extractExample(guide)).toBe(fixture);

    const root = join(resolve("artifacts"), `window-doc-example-${Date.now()}`);
    const directory = join(root, "starter");
    roots.push(root);
    await cp(resolve("templates/quark"), directory, { recursive: true });
    const testFile = join(directory, "test", "first-window.test.tsx");
    await writeFile(testFile, fixture);
    const build = quarkGuide({ home: "/home" }).read("build");
    await writeFile(join(directory, "ui", "parts.tsx"), partsExample(build));

    // Passes the real `matter-quark check`, which refuses any import of @matter/ui/host (TS90009).
    const checked = spawnSync(process.execPath, [KIT_COMMAND, "check", directory], {
      encoding: "utf8",
    });
    expect(checked.status, checked.stderr).toBe(0);

    // Actually runs and passes under Vitest through `matter-quark test`.
    const ran = spawnSync(process.execPath, [KIT_COMMAND, "test", "test/first-window.test.tsx"], {
      cwd: directory,
      encoding: "utf8",
    });
    expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
    expect(ran.stdout).toMatch(/1 passed/);
  },
  KIT_RUN_MS,
);

test("the documented storage test is the starter's own", async () => {
  const contract = await readFile(resolve("docs/quark-contract.md"), "utf8");
  const documented = contract.match(
    /From `templates\/quark\/test\/starter\.test\.ts`:\n\n```ts\n([\s\S]*?)\n```/,
  )?.[1];
  if (!documented) throw new Error("Expected the documented storage test");
  const starter = await readFile(resolve("templates/quark/test/starter.test.ts"), "utf8");
  expect(starter).toContain(`${documented}\n`);
});
