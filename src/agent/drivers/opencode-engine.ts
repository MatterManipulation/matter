/** The oldest OpenCode Matter runs: 2.0.0, OpenCode 2's server, which says
 * where it listens as this driver reads it (`listened`, `opencode-server.ts`)
 * and takes `OPENCODE_CONFIG_PROJECT_DISABLE`. OpenCode 1 does neither: it
 * reads its project switch under another name (release 1.2.27,
 * `packages/opencode/src/flag/flag.ts`), so a start in a folder would load
 * that folder's configuration while the driver waited for words that never
 * come. */
export const OPENCODE_OLDEST = "2.0.0";
