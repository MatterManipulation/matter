import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { disableSpellcheck } from "../src/shell/spellcheck.ts";

interface FakeSession {
  setSpellCheckerEnabled(enabled: boolean): void;
  setSpellCheckerLanguages(languages: string[]): void;
}

describe("shell spellcheck", () => {
  test("disableSpellcheck turns off spellcheck and clears languages for every session created through the app seam", () => {
    const listeners: Array<(created: FakeSession) => void> = [];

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
    expect({ enabled, languages }).toEqual({ enabled: false, languages: [] });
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

  test("src/shell/main.ts wires disableSpellcheck before ready", () => {
    const main = readFileSync(resolve("src/shell/main.ts"), "utf8");
    const wireAt = main.indexOf("disableSpellcheck(");
    const readyAt = main.indexOf("app.whenReady()");
    expect(wireAt).toBeGreaterThan(-1);
    expect(readyAt).toBeGreaterThan(wireAt);
  });
});
