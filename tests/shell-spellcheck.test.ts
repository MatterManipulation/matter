import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { PAGE_PREFERENCES } from "../src/shell/page-rules.ts";
import { disableSpellcheck } from "../src/shell/spellcheck.ts";
import { surfacePreferences } from "../src/shell/web-rules.ts";

interface FakeSession {
  setSpellCheckerEnabled(enabled: boolean): void;
  setSpellCheckerLanguages(languages: string[]): void;
}

describe("shell spellcheck", () => {
  test("disableSpellcheck turns off spellcheck and clears languages for every session created through the app seam", () => {
    const listeners: Array<(created: FakeSession) => void> = [];
    const states: Array<{ enabled: boolean; languages: string[] }> = [];

    const host = {
      isReady: () => false,
      on: (event: string, listener: (...args: unknown[]) => void) => {
        if (event === "session-created") {
          listeners.push(listener as (created: FakeSession) => void);
        }
        return host;
      },
    };

    disableSpellcheck(host as never);
    expect(listeners).toHaveLength(1);

    for (const _ of ["default", "persist:web:i1:p1", "matter-pages", "matter-recorder"]) {
      let enabled = true;
      let languages = ["en-US"];
      listeners[0]?.({
        setSpellCheckerEnabled(next) {
          enabled = next;
        },
        setSpellCheckerLanguages(next) {
          languages = next;
        },
      });
      states.push({ enabled, languages });
    }

    expect(states).toEqual([
      { enabled: false, languages: [] },
      { enabled: false, languages: [] },
      { enabled: false, languages: [] },
      { enabled: false, languages: [] },
    ]);
  });

  test("disableSpellcheck also turns off the default session when called after ready", () => {
    let defaultEnabled = true;
    let defaultLanguages = ["en-US"];
    const host = {
      isReady: () => true,
      on: () => host,
    };

    disableSpellcheck(host as never, () => ({
      setSpellCheckerEnabled(next) {
        defaultEnabled = next;
      },
      setSpellCheckerLanguages(next) {
        defaultLanguages = next;
      },
    }));

    expect(defaultEnabled).toBe(false);
    expect(defaultLanguages).toEqual([]);
  });

  test("web surface and served page preferences keep spellcheck off", () => {
    expect(surfacePreferences("persist:web:i1:p1").spellcheck).toBe(false);
    expect(PAGE_PREFERENCES.spellcheck).toBe(false);
  });

  test("src/shell/main.ts wires disableSpellcheck before ready and no shell file enables spellcheck", () => {
    const main = readFileSync(resolve("src/shell/main.ts"), "utf8");
    const wireAt = main.indexOf("disableSpellcheck(");
    const readyAt = main.search(/\bapp\s*\.whenReady\(/);
    expect(wireAt).toBeGreaterThan(-1);
    expect(readyAt).toBeGreaterThan(wireAt);

    const shellDir = resolve("src/shell");
    for (const entry of readdirSync(shellDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const source = readFileSync(join(shellDir, entry.name), "utf8");
      expect(source, `${entry.name} must not set spellcheck: true`).not.toMatch(
        /spellcheck\s*:\s*true\b/,
      );
      expect(source, `${entry.name} must not call setSpellCheckerEnabled(true)`).not.toMatch(
        /setSpellCheckerEnabled\(\s*true\s*\)/,
      );
    }
  });
});
