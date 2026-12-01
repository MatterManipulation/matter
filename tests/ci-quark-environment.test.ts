import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { expect, test } from "vitest";
import {
  anonymousGitEnvironment,
  QUARKS_PRIVATE_VAR,
  quarkEnvironment,
  quarksMode,
} from "../scripts/ci/quark-environment.ts";

test("anonymous git clones strip ambient auth and disable prompts", () => {
  const env = anonymousGitEnvironment({
    PATH: "/usr/bin",
    GIT_ASKPASS: "/bin/askpass",
    SSH_ASKPASS: "/bin/ssh-askpass",
    GIT_CONFIG_PARAMETERS: "'credential.helper=store'",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic secret",
  });
  expect(env).toEqual({
    PATH: "/usr/bin",
    GIT_TERMINAL_PROMPT: "0",
  });
});

test("quarksMode skips only when OFFICIAL_QUARKS_PRIVATE is explicitly true", () => {
  expect(quarksMode("true")).toEqual({
    action: "skip",
    summary: `Official quarks check skipped (${QUARKS_PRIVATE_VAR}=true): checked nothing.`,
  });
  for (const value of [undefined, "", "false", "0", "1", "yes", "TRUE", " true "]) {
    expect(quarksMode(value)).toEqual({ action: "run" });
  }
});

test("clone-quarks.ts skips without cloning and reports checked nothing when OFFICIAL_QUARKS_PRIVATE=true", () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-clone-quarks-"));
  try {
    const outputFile = join(dir, "github-output");
    const summaryFile = join(dir, "github-summary");
    writeFileSync(outputFile, "");
    writeFileSync(summaryFile, "");

    const script = resolve(import.meta.dirname, "../scripts/ci/clone-quarks.ts");
    const result = spawnSync(process.execPath, [script, join(dir, "quarks")], {
      encoding: "utf8",
      env: {
        ...process.env,
        [QUARKS_PRIVATE_VAR]: "true",
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("::notice title=Official quarks check skipped::");
    expect(result.stdout).toContain("checked nothing");
    expect(readFileSync(outputFile, "utf8")).toBe("cloned=false\n");
    expect(readFileSync(summaryFile, "utf8")).toContain("checked nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a quark runs on the check's home, with its kit's tools first", () => {
  expect(
    quarkEnvironment(
      { PATH: "/usr/bin" },
      { home: "/tmp/home", kitTools: "/tmp/home/kit/x/bin", npmCache: "/cache/npm" },
    ),
  ).toMatchObject({
    MATTER_HOME: "/tmp/home",
    PATH: [join("/tmp/home", "bin"), "/tmp/home/kit/x/bin", "/usr/bin"].join(delimiter),
    npm_config_cache: "/cache/npm",
  });
});
