import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { serverAloneStart } from "../scripts/server-alone.ts";
import { serverStartSchema } from "../src/contract/server.ts";

const scripts = join(import.meta.dirname, "..", "scripts");

test("the start values a script gives the server's program alone are ones its schema reads", () => {
  const values = serverAloneStart({
    home: "/home/someone/.matter",
    root: "/opt/Matter/resources/app",
    node: "/opt/Matter/matter",
    version: "2026.11.30.00",
  });
  const sent = JSON.parse(JSON.stringify(values));
  expect(Schema.decodeUnknownSync(serverStartSchema)(sent)).toEqual(values);
  expect(values.shell).toBe(false);
});

test("every script that forks the server's program takes its start values from serverAloneStart", () => {
  const forking = readdirSync(scripts)
    .filter((name) => /\.(?:mjs|ts)$/.test(name))
    .filter((name) =>
      /fork\(\s*join\([^)]*"server-process\.mjs"/.test(readFileSync(join(scripts, name), "utf8")),
    );
  expect(forking.sort()).toEqual(["package-check.mjs", "rehearse-update.mjs"]);
  for (const name of forking)
    expect(readFileSync(join(scripts, name), "utf8"), name).toContain("serverAloneStart(");
});
