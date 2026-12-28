import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { bundleMain, bundleShellPage, drawable, jsonLines, runElectron } from "./electron-page.ts";
import { tempFolder } from "./temp-folder.ts";

test.skipIf(!drawable)(
  "a restored front rejects mount focus and accepts real input in Matter and a guest page",
  async () => {
    const folder = await tempFolder("restore-focus");
    await bundleShellPage("tests/fixtures/restore-focus/page.tsx", join(folder, "page.js"));
    await bundleMain("tests/fixtures/restore-focus/main.ts", join(folder, "main.cjs"));
    await writeFile(
      join(folder, "page.html"),
      '<!doctype html><link rel="stylesheet" href="page.css"><script defer src="page.js"></script>',
    );
    const output = await runElectron([
      join(folder, "main.cjs"),
      `--user-data-dir=${join(folder, "electron")}`,
      join(folder, "page.html"),
    ]);
    const [result] = jsonLines(output, "FOCUS ");
    for (const mount of result.mounts) {
      expect(mount.before).toEqual({ active: "Settings", focus: "Name" });
      expect(mount.restored).toEqual({ active: "Settings", focus: "Name" });
      expect(mount.trusted).toBe(true);
      expect(mount.pressed).toEqual({ active: "Late", focus: "Late field" });
      expect(mount.afterward).toEqual({ active: "Settings", focus: "Name" });
    }
    expect(result.keyboard).toEqual({
      trusted: true,
      after: { active: "Late", focus: "Late field" },
    });
    expect(result.explicit.active).toBe("Late");
    expect(result.followed).toEqual({ active: "Late", focus: "Late field" });
    expect(result.trusted).toBe(true);
    expect(result.used).toEqual({ active: "Settings", focus: "Name" });
    expect(result.fresh).toEqual({ active: "Early", focus: "Early field" });
    expect(result.page.before).toEqual({ active: "Settings", focus: "Name" });
    expect(result.page.byCode).toEqual({ active: "Settings", focus: null });
    expect(result.page.afterCode).toEqual({ active: "Settings", focus: "Name" });
    expect(result.page.trusted).toBe(true);
    expect(result.page.clicked).toEqual({
      active: "Late",
      focus: null,
      guest: true,
      hostInputs: 0,
    });
    expect(result.page.typed).toBe(true);
    expect(result.page.value).toBe("x");
    expect(result.overlay).toEqual({ active: "Settings", focus: "Name" });
  },
);
