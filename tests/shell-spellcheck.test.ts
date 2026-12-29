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

  test("src/shell/main.ts wires disableSpellcheck before ready", () => {
    const main = readFileSync(resolve("src/shell/main.ts"), "utf8");
    const wireAt = main.indexOf("disableSpellcheck(");
    // The first step of main.ts that waits for Electron to be ready.
    const readyAt = main.indexOf("refuseHome(");
    expect(wireAt).toBeGreaterThan(-1);
    expect(readyAt).toBeGreaterThan(wireAt);
  });
});
