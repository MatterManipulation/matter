import { resolve } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

/** Files that build quarks, prepare a kit or run npm and TypeScript for real,
 * which takes seconds a test or a setup on a loaded machine: one timeout for
 * them all, beside every other file's 15 s. */
const BUILDS = [
  "agent-built-quarks",
  "carried-contracts",
  "carried-packages",
  "changed-quarks",
  "computer-install-screenshot-join",
  "declaration-process",
  "gluons",
  "install-target",
  "kit",
  "kit-authority",
  "kit-version",
  "licence-notices-build",
  "marketplaces",
  "official-marketplace",
  "preinstalled-build",
  "quark-ipc",
  "quark-updates",
  "rebuilds",
  "shared-quarks",
  "shared-quarks-git",
  "shell-hook",
  "workshop",
  "workshop-examples",
]
  .map((name) => `tests/${name}.test.ts`)
  // A window's bundles drawn in the page: built quarks, through React.
  .concat("tests/held-built.test.tsx", "tests/examples-windows.test.tsx");
/** What many fast tests run or read without importing it, so `--changed` can't
 * tell which: source built into the processes and command lines they start
 * (`tests/global-setup.ts`), and the examples they check. A change here runs
 * them all. */
const NOT_IMPORTED = [
  "**/src/*.ts",
  "**/src/{agent,home,quark-host,sdk,state,testing}/**",
  "**/src/**/*-process.ts",
  "**/scripts/**",
  "**/templates/**",
  "**/docs/quark-contract.md",
  "**/effect-diagnostics.json",
  "**/tests/global-setup.ts",
];
/** Files that launch Electron: one launch a test, or one a file running
 * every fixture (a minute alone, two on a loaded machine). Each draws on a
 * display of its own (`tests/electron-display.ts`). */
const ELECTRON = ["tests/*-electron.test.ts"];
/** The tests that need the Matter `pnpm build` made (`dist/`): the window
 * tests that start it, and the licence notices it ships. */
const BUILT = [
  "tests/matter-start-electron.test.ts",
  "tests/page-start-electron.test.ts",
  "tests/about-licences-built.test.ts",
];

export default defineConfig({
  // Both names load the one copy, as Matter's import map gives them: a
  // package built on an older kit imports the host's parts by the first.
  resolve: {
    alias: [{ find: /^@matter\/ui(?:\/host)?$/, replacement: resolve("src/ui/host.tsx") }],
  },
  // What a Matter build resolves (scripts/package-runtime.ts): one value for
  // the whole run, as for one Matter.
  define: {
    __MATTER_RUNTIME__: JSON.stringify("tests"),
    // Main's build defines these; a test fetches no site, and builds nothing of its own.
    __MATTER_TEST_SITE__: JSON.stringify(""),
    __MATTER_BUILD__: JSON.stringify("tests"),
  },
  test: {
    // A fixture quark's own tests run in it, against an installed kit.
    exclude: [...configDefaults.exclude, "tests/fixtures/**"],
    testTimeout: 15_000,
    // Half the cores. On 16 cores the fast tests took 102 s against 96 s
    // with vitest's default of cores minus one (2026-11-19). The load
    // peaked at 21 instead of 30, and the failures that load caused went.
    maxWorkers: "50%",
    // What a test waits for is real processes starting and ending, which a
    // loaded machine slows past expect.poll's own second.
    expect: { poll: { timeout: 10_000 } },
    globalSetup: ["tests/global-setup.ts"],
    forceRerunTriggers: [...configDefaults.forceRerunTriggers, ...NOT_IMPORTED],
    setupFiles: ["tests/react-act.ts"],
    // `pnpm test` runs `matter` alone: the run made while developing.
    // `builds` and `electron` take minutes and load the machine, and
    // Electron's windows show on macOS. They run in `pnpm test:all`.
    projects: [
      {
        extends: true,
        test: {
          name: "matter",
          // Matter's own tests, and the tests of the quarks it ships preinstalled.
          include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "quarks/*/test/**/*.test.ts"],
          exclude: [...BUILDS, ...ELECTRON, ...BUILT],
        },
      },
      {
        extends: true,
        test: { name: "builds", include: BUILDS, testTimeout: 120_000, hookTimeout: 180_000 },
      },
      {
        extends: true,
        test: {
          name: "electron",
          include: ELECTRON,
          exclude: BUILT,
          setupFiles: ["tests/electron-display.ts"],
          testTimeout: 120_000,
          hookTimeout: 300_000,
        },
      },
      {
        extends: true,
        test: {
          name: "built",
          include: BUILT,
          setupFiles: ["tests/electron-display.ts"],
          testTimeout: 60_000,
          hookTimeout: 300_000,
        },
      },
    ],
  },
});
