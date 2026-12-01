import { chmod, cp, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

// What the installer holds lives in a scope: a review's copy, a build's
// folder and its tools' processes go when that scope ends, Matter's end too.

const recorded = async (home: string) =>
  JSON.parse(await readFile(join(home, "processes.json"), "utf8").catch(() => "[]")) as unknown[];

// Windows can't run a shell script as Node.
describe.skipIf(process.platform === "win32")("the installer's scopes", () => {
  test("Matter's end during a build ends the build's tool, its folder, and its record", async () => {
    const root = await tempFolder("installer-end");
    const home = join(root, "home");
    // The build's folder is made here, where the test can see it go.
    const temporary = join(root, "tmp");
    await cp(resolve("tests/fixtures/greeter"), join(root, "greeter"), {
      recursive: true,
      filter: sourceOnly,
    });
    await writeFile(join(temporary, ".keep"), "").catch(async () => {
      await import("node:fs/promises").then(({ mkdir }) => mkdir(temporary));
    });
    vi.stubEnv("TMPDIR", temporary);
    vi.stubEnv("TMP", temporary);
    vi.stubEnv("TEMP", temporary);
    // A Node that hangs as the build runs it.
    const node = join(root, "node");
    await writeFile(node, "#!/bin/sh\nexec sleep 30\n");
    await chmod(node, 0o755);
    const records = processRecords(home);
    const started = Promise.withResolvers<number>();
    const installer = installerOn({
      home,
      packages: buildEnvironment.packages,
      node,
      track: (pid) => {
        const forget = records.track(pid);
        started.resolve(pid);
        return forget;
      },
    });
    const installing = installer
      .installFolder(join(root, "greeter"), { by: "person" })
      .catch(() => "ended");
    const pid = await started.promise;
    expect(await recorded(home)).toHaveLength(1);
    expect(
      (await readdir(temporary)).filter((name) => name.startsWith("matter-build-")),
    ).toHaveLength(1);
    await installer.stop();
    expect(await installing).toBe("ended");
    expect(await recorded(home)).toEqual([]);
    expect((await readdir(temporary)).filter((name) => name.startsWith("matter-build-"))).toEqual(
      [],
    );
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  });
});
