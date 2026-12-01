import { expect, test } from "vitest";

type JobObjects = typeof import("../src/job-objects.ts");
/** A copy of the module of its own, as a bundle that holds it is. */
const copy = (name: string): Promise<JobObjects> =>
  import(`${new URL("../src/job-objects.ts", import.meta.url).href}?${name}`);

// Matter's build loads the module from its source, then again in its bundled tool.
test.runIf(process.platform === "win32")(
  "two copies of the Job Object module in one process both reach Windows",
  async () => {
    const [first, second] = [await copy("first"), await copy("second")];
    expect(first).not.toBe(second);
    for (const each of [first, second]) expect(each.creationTime(process.pid)).toBeGreaterThan(0n);
  },
);
