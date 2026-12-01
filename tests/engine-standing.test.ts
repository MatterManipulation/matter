import { describe, expect, test } from "vitest";
import { engineAccountLine, engineChoice } from "../src/agent/engines.ts";
import type { EngineView } from "../src/agent/view.ts";
import { engineReadiness, engineSetupShows } from "../src/renderer/EngineSetup.tsx";
import { setupOf, standingLine, standingOf } from "../src/renderer/engine-standing.ts";
import { ABSENT, INSTALLED, sessionOn, viewOf } from "./agent-store-fixture.tsx";

const CLAUDE = engineChoice("claude");
const PI = engineChoice("pi");
const OPENCODE = engineChoice("opencode");

test("a card says the account its engine runs with, one line for each way of signing in", () => {
  expect(
    (["claude", "codex", "opencode", "pi", "antigravity"] as const).map((id) =>
      engineAccountLine(engineChoice(id)),
    ),
  ).toEqual([
    "With a Claude account",
    "With a ChatGPT account",
    "With your OpenCode providers",
    "With your Pi providers",
    // Signed in outside Matter, with one Google account.
    "With a Google account",
  ]);
});

describe("where an engine stands", () => {
  const row = (standing: ReturnType<typeof standingOf>) =>
    setupOf(standing) ? undefined : standingLine(standing, "this computer").words;

  test("not on this computer, its Install says so; Pi's own command, a program that didn't start, or a platform Matter can't run it on says what is true", () => {
    expect(standingOf(ABSENT, null, CLAUDE)).toEqual({ kind: "install" });
    expect(row({ kind: "install" })).toBeUndefined();
    const command = "curl -fsSL https://pi.dev/install.sh | sh";
    expect(standingOf({ ...ABSENT, get: { by: "hand", command } }, null, PI)).toEqual({
      kind: "byHand",
      command,
    });
    const passed = { path: "~/.local/bin/claude", line: "Killed" };
    expect(standingOf({ ...ABSENT, program: { by: "none", passed } }, null, CLAUDE)).toEqual({
      kind: "didntStart",
      ...passed,
    });
    expect(standingOf({ ...ABSENT, get: { by: "none" } }, null, CLAUDE)).toEqual({
      kind: "unavailable",
    });
  });

  test("on this computer, Matter claims no sign-in the engine hasn't reported", () => {
    const standing = standingOf(INSTALLED, null, CLAUDE);
    expect(standing).toEqual({ kind: "here" });
    expect(row(standing)).toBe("On this computer");
    expect(standingLine({ kind: "here" }, "this computer")).toEqual({
      words: "On this computer",
      ready: false,
    });
  });

  test("signed out as the engine said when asked, it needs its sign-in", () => {
    const standing = standingOf({ ...INSTALLED, identity: { signedIn: false } }, null, CLAUDE);
    expect(standing).toEqual({ kind: "signIn" });
    expect(row(standing)).toBeUndefined();
  });

  test("signed in with an account, it names it", () => {
    const standing = standingOf(
      { ...INSTALLED, identity: { signedIn: true, label: "sam@example.com" } },
      null,
      CLAUDE,
    );
    expect(standing).toEqual({ kind: "ready", as: "sam@example.com" });
    expect(row(standing)).toBe("Signed in as sam@example.com");
    expect(standingLine({ kind: "ready", as: "sam@example.com" }, "this computer").words).toBe(
      "Signed in as sam@example.com",
    );
  });

  test("while a conversation's start downloads what the engine needs, the line says so over who it runs as", () => {
    const signedIn = { ...INSTALLED, identity: { signedIn: true, label: "sam@example.com" } };
    const connecting = sessionOn("claude", { connection: { state: "connecting" } });
    expect(
      row(
        standingOf(
          { ...signedIn, firstUse: { state: "downloading", doing: "Downloading what it needs" } },
          connecting,
          CLAUDE,
        ),
      ),
    ).toBe("Getting Claude ready…");
    expect(row(standingOf(INSTALLED, connecting, CLAUDE))).toBe("Connecting…");
    expect(row(standingOf(signedIn, connecting, CLAUDE))).toBe("Signed in as sam@example.com");
  });

  test("running with nobody signed in, it is ready, never signed in", () => {
    const standing = standingOf({ ...INSTALLED, identity: { signedIn: true } }, null, OPENCODE);
    expect(standing).toEqual({ kind: "ready" });
    expect(row(standing)).toBe("Ready");
    expect(standingLine({ kind: "ready" }, "this computer")).toEqual({
      words: "Ready",
      ready: true,
    });
  });

  test("an engine with no account to sign in to is ready once it is on this computer", () => {
    expect(standingOf(INSTALLED, null, OPENCODE)).toEqual({ kind: "ready" });
    // Pi's account is another program's: on this computer says nothing of it.
    expect(standingOf(INSTALLED, null, PI)).toEqual({ kind: "here" });
    expect(standingOf(ABSENT, null, OPENCODE)).toEqual({ kind: "install" });
  });

  test("an engine with no account is never signed in: what it names is its providers", () => {
    // OpenCode with provider keys says "Anthropic, OpenAI", which is nobody's account.
    expect(
      standingOf(
        { ...INSTALLED, identity: { signedIn: true, label: "Anthropic, OpenAI" } },
        sessionOn("opencode", { auth: { state: "signedIn", label: "Anthropic, OpenAI" } }),
        OPENCODE,
      ),
    ).toEqual({ kind: "ready" });
  });

  test("a signed-in conversation names its account, while a signed-out conversation needs sign-in", () => {
    const asked = { ...INSTALLED, identity: { signedIn: true, label: "old@example.com" } };
    expect(
      standingOf(
        asked,
        sessionOn("claude", { auth: { state: "signedIn", label: "sam@example.com" } }),
        CLAUDE,
      ),
    ).toEqual({ kind: "ready", as: "sam@example.com" });
    expect(
      standingOf(
        { ...INSTALLED, identity: { signedIn: true, label: "old@example.com" } },
        sessionOn("claude", { auth: { state: "signedOut" } }),
        CLAUDE,
      ),
    ).toEqual({ kind: "signIn" });
  });

  test("an install that failed is its step, whoever it ran as", () => {
    const problem = { code: "ENGINE_INSTALL_FAILED", message: "No room on the disk" };
    expect(
      standingOf(
        {
          program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
          get: {
            by: "installer",
            command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
          },
          install: { state: "failed", problem },
          signIn: { state: "idle" },
        },
        null,
        CLAUDE,
      ),
    ).toEqual({ kind: "installFailed", problem });
  });
});

test("a signed-out identity leads every conversation to setup before it connects", () => {
  const view = viewOf({
    engines: { ...viewOf().engines, pi: { ...INSTALLED, identity: { signedIn: false } } },
  });
  expect(engineSetupShows(view, "pi", "stopped")).toBe(true);
  expect(engineSetupShows(view, "pi", "ready")).toBe(true);
  expect(
    engineSetupShows(viewOf({ engines: { ...view.engines, pi: INSTALLED } }), "pi", "stopped"),
  ).toBe(false);
});

test("a signed-out engine supersedes a session's older signed-in account", () => {
  expect(
    standingOf(
      { ...INSTALLED, identity: { signedIn: false } },
      sessionOn("pi", {
        auth: { state: "signedIn", label: "Old account" },
        connection: { state: "ready" },
      }),
      PI,
    ),
  ).toEqual({ kind: "signIn" });
});

test("a conversation whose engine installs waits on nothing the person can do; one that needs them names what to do", () => {
  const on = (opencode: EngineView) =>
    engineReadiness(
      viewOf({ engines: { ...viewOf().engines, opencode } }),
      "opencode",
      "needsSetup",
    );
  const problem = { code: "ENGINE_INSTALL_FAILED", message: "curl: (6) Could not resolve host" };
  expect([
    on({ ...ABSENT, install: { state: "installing", line: "Downloading" } }),
    on(ABSENT),
    on({ ...ABSENT, install: { state: "failed", problem } }),
    on({ ...ABSENT, program: { by: "none", passed: { path: "~/x", line: "Killed" } } }),
    on({ ...INSTALLED, identity: { signedIn: false } }),
  ]).toEqual([
    { kind: "waiting", why: "OpenCode is still installing" },
    { kind: "blocked", placeholder: "Install OpenCode to start" },
    { kind: "blocked", placeholder: "Install OpenCode again to start" },
    { kind: "blocked", placeholder: "OpenCode didn't start: check it in Settings → Agent" },
    { kind: "blocked", placeholder: "Sign in to OpenCode to start" },
  ]);
  // Set up and at rest, it needs nothing: the box is the conversation's own.
  expect(
    engineReadiness(
      viewOf({ engines: { ...viewOf().engines, opencode: INSTALLED } }),
      "opencode",
      "stopped",
    ),
  ).toBeUndefined();
});
