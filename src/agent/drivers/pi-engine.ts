/** The Pi this Matter was tried with: its traffic is recorded at this version
 * (`tests/fixtures/pi/README.md`), and an older supported one runs with a warning. */
export const PI_VERSION = "1.5.0";

/** The oldest Pi Matter runs, from Pi's release changelog against what this
 * driver passes and reads:
 * - 0.79.0: `--no-approve` (`pi-launch.ts`)
 * - 0.80.3: RPC `get_entries` (`pi.ts`)
 * - 0.80.4: RPC `agent_settled` (`pi-turns.ts`)
 * - 0.81.0: RPC `get_available_thinking_levels` (`pi.ts`)
 * - 0.84.4: RPC `clear_queue` (`pi.ts`)
 * - 0.99.0: `pi.registerMcpServer()`, `tool_search`, `builtin:*` provenance,
 *   and RPC `disposition` on `prompt`/`steer` (`pi-gate.ts`, `pi.ts`)
 * - 1.0.4: `--no-mcp` (`pi.ts`, `pi-generate.ts`)
 * - 1.1.0: `aborted` on `agent_settled`, which tells a cancelled run from a
 *   completed one (`pi-turns.ts`) */
export const PI_OLDEST = "1.1.0";

/** What a person does in Pi, once their Pi is open, to sign in to a provider
 * that Matter then uses through it: Pi's own `/login` (`README.md` of the release). */
export const PI_SIGN_IN = "type /login and choose a provider";
