import { existsSync, readFileSync } from "node:fs";

export interface FixtureOptions {
  id?: string;
  operationName?: string;
  /** Declares createProject as a second tool, preserving its derived wire name. */
  twoWordTool?: boolean;
  /** What its one tool declares it does, as its manifest says; `get`'s own (a read) by default. */
  operationEffect?: "read" | "write";
  /** How its start goes: it throws, throws a coded failure with guidance
   * for agents alone (`coded`), never ends, takes 300 ms, or waits until a
   * test writes `release` into its data folder. */
  activation?: "throw" | "coded" | "hang" | "delay" | "gated";
  /** Its start reads its token secret, as a quark that sets itself up from one does. */
  secretAtStart?: boolean;
  /** Declares a settings row for its token secret (`Setting.secret`). */
  secretRow?: boolean;
  cleanupFails?: boolean;
  /** Its cleanup never finishes, as a quark stuck while stopping. */
  cleanupHangs?: boolean;
  /** Its cleanup finishes once this file exists, so a test can look while
   * the quark is still stopping. */
  cleanupWaitsFor?: string;
  operationDefinitions?: import("@modelcontextprotocol/sdk/types.js").Tool[];
  mcp?: { effect: "read" | "write"; result: unknown; annotations: Record<string, unknown> };
  dependency?: {
    quark: string;
    service: string;
    version?: number;
    /** The fingerprint of `getState` it was built against; the one its provider exports by default. */
    fingerprint?: string;
    undeclared?: boolean;
  };
  /** The versions of its workspace it serves, each at `<address>@<version>`,
   * by address: `<id>.workspace` at 1 by default. */
  exports?: Record<string, number>;
  /** The fingerprint it exports for each one's `getState`, `FIXTURE_FINGERPRINT` by default. */
  fingerprint?: string;
  cleanupDependency?: boolean;
  /** Declares this permission, which its tool asks under, and serves
   * `confirmThenAllowed`; `confirmWhenReleased`, which asks once `release`
   * is called, `waiting` while it holds; `confirmAfterRelease`, which
   * answers at once and asks, outside any call, once `release` is called;
   * and `confirmTwice`, two cards at once, whose first `dropOne` closes
   * unanswered. */
  permission?: string;
  /** A workspace method that asks under `permission` too. */
  gated?: { member: string };
  /** Serves `sql`, which runs a query through the better-sqlite3 its package carries. */
  sql?: boolean;
  /** The agent service's member its operation calls; `get` by default. */
  operationMember?: string;
  /** Its operation's own deadline, as `within(ms)` declares one. */
  operationTimeoutMs?: number;
  /** False: a headless quark, with a backend and no UI. */
  ui?: boolean;
  /** Which package this is, as its state says: `getState().marker`. */
  marker?: string;
  /** Notes in its data folder's journal.txt when its code starts, and when
   * that code's signal aborts, each with its marker. */
  journal?: boolean;
  /** Its package names this Matter's runtime, so main's graph runs it as built. */
  thisRuntime?: boolean;
  /** Where the journal is, when quarks share one: each notes in order. */
  journalAt?: string;
  /** A skill in its package, with a file beside its SKILL.md when `file` names one,
   * its lines ending in CRLF when `crlf`, as a Windows checkout leaves them. */
  skill?: { name: string; description: string; body: string; file?: string; crlf?: boolean };
  /** Checks on a pace, counting each check in `paced`, which waits for a
   * later off-screen pace to check before answering; `awaitPaced` waits
   * for this pace to check once. */
  paced?: boolean;
  /** Its title in quark.json, where a person reads it: its ID by default. */
  title?: string;
}

/** The file beside the fixture's bundle that holds the options a test gave
 * `fixture()`, which bundles the fixture once for every set of options. */
export const OPTIONS_FILE = "fixture.json";

const written = new URL(OPTIONS_FILE, import.meta.url);
/** This copy's options; none where a test imports the fixture's sources. */
export const fixtureOptions: FixtureOptions = existsSync(written)
  ? JSON.parse(readFileSync(written, "utf8"))
  : {};
