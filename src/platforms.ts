/** The machines Matter runs on, as `${process.platform}-${process.arch}`.
 * On win32 Matter's agent has Claude Code, by the person's own `claude.exe`
 * or Anthropic's PowerShell installer, and Codex, by Matter's download; OpenCode,
 * Pi and Antigravity run on macOS and Linux only (`ownProgram`, `engines.ts`). */
export const PLATFORMS = [
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
] as const;
export type Platform = (typeof PLATFORMS)[number];

/** The machine `platform` and `arch` name; undefined where Matter doesn't run. */
export function platformOf(platform: string, arch: string): Platform | undefined {
  return PLATFORMS.find((known) => known === `${platform}-${arch}`);
}
