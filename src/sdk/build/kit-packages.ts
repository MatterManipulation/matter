/** Packages shared with quark code, editors and tests. Versions come from Matter. */
export const KIT_PACKAGES = [
  { name: "@matter/sdk", owned: true },
  { name: "@matter/ui", owned: true },
  { name: "@matter/testing", owned: true },
  // The window's hooks are atoms: its one copy of them, beside Effect's.
  { name: "@effect/atom-react", owned: true },
  // A quark's tests: `it.effect` on the test clock, with the kit's Effect.
  { name: "@effect/vitest", owned: true },
  // `matter-quark check` and the build type-check with its compiler, which
  // is TypeScript's own with Effect's diagnostics (`type-check.ts`).
  { name: "@effect/tsgo", owned: false },
  { name: "@modelcontextprotocol/sdk", owned: true },
  // At the major of the Node that Electron carries, which runs every quark: a bump of Electron moves it.
  { name: "@types/node", owned: true },
  { name: "@types/react", owned: true },
  { name: "@types/react-dom", owned: true },
  { name: "ajv", owned: false },
  // The SDK is Effect, and a quark's backend runs on the copy its host runs.
  { name: "effect", owned: true },
  { name: "esbuild", owned: false },
  { name: "jsdom", owned: false },
  { name: "koffi", owned: false },
  { name: "node-pty", owned: false },
  { name: "npm", owned: false },
  { name: "react", owned: true },
  { name: "react-dom", owned: true },
  { name: "typescript", owned: false },
  { name: "vitest", owned: false },
] as const;

export const ownsKitPackage = (name: string) =>
  KIT_PACKAGES.some((entry) => entry.name === name && entry.owned);
