import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";

/** The reusable workflow every quark's caller names: Matter's repository, a
 * path in it and the branch the caller follows. */
const CALLED = /^MatterManipulation\/matter\/(\.github\/workflows\/[^@]+)@main$/;

interface Workflow {
  on: { workflow_call?: { inputs?: Record<string, { required?: boolean }> } };
  jobs: Record<string, { uses?: string; with?: Record<string, unknown> }>;
}

const workflow = async (file: string) => parse(await readFile(resolve(file), "utf8")) as Workflow;

test("the check a new quark carries calls Matter's reusable workflow, which takes every input it passes", async () => {
  // Strangers' repositories hold copies of this caller: a rename of the
  // workflow or of one of its inputs fails their pull requests, not Matter's.
  const caller = await workflow("templates/quark-repository/.github/workflows/check.yml");
  const calls = Object.values(caller.jobs).filter((job) => job.uses !== undefined);
  expect(calls).toHaveLength(1);
  const [call] = calls;
  const path = call?.uses?.match(CALLED)?.[1];
  expect(path).toBeDefined();
  expect(existsSync(resolve(path ?? ""))).toBe(true);

  const inputs = (await workflow(path ?? "")).on.workflow_call?.inputs ?? {};
  const passed = Object.keys(call?.with ?? {});
  expect(passed.filter((name) => !(name in inputs))).toEqual([]);
  // Whatever the workflow requires, the caller passes.
  const required = Object.entries(inputs)
    .filter(([, input]) => input.required === true)
    .map(([name]) => name);
  expect(required.filter((name) => !passed.includes(name))).toEqual([]);
});
