import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { FIRST_PUBLIC_HOME_FORMAT, HOME_FORMAT, MIN_HOME_FORMAT } from "../src/home/home-format.ts";
import { migratingFile } from "../src/home/migrating.ts";
import { openingHome } from "../src/shell/home-opening.ts";
import { refusalBox } from "../src/shell/refusal.ts";
import { tempFolder } from "./temp-folder.ts";

const opening = (home: string) =>
  openingHome({
    home,
    bundled: {
      root: "/app",
      version: "2026.11.01.10",
      homeFormat: HOME_FORMAT,
      minHomeFormat: MIN_HOME_FORMAT,
    },
    here: { platform: "linux-x64", electron: 43 },
    keys: undefined,
    log: () => {},
  });

const header = (home: string, format: number) =>
  writeFileSync(join(home, "home.json"), JSON.stringify({ format }));

/** Homes the loader refuses, one of each refusal: its code, what its words
 * say, and what Get Matter opens, where a newer Matter could help. */
const REFUSED: readonly {
  name: string;
  make: (home: string) => void;
  code: string;
  says: RegExp[];
  getMatter: string | undefined;
}[] = [
  {
    name: "a newer home",
    make: (home) => header(home, HOME_FORMAT + 1),
    code: "HOME_FORMAT_MISMATCH",
    says: [/newer version/, new RegExp(`format ${HOME_FORMAT + 1}`), /opens format 7\b/],
    getMatter: `https://mattermanipulation.com/#get?home=${HOME_FORMAT + 1}&opens=7-7`,
  },
  {
    name: "a home from before the public release",
    make: (home) => header(home, FIRST_PUBLIC_HOME_FORMAT - 1),
    code: "HOME_BEFORE_RELEASE",
    says: [/before its public release/, new RegExp(`format ${FIRST_PUBLIC_HOME_FORMAT - 1}`)],
    getMatter: undefined,
  },
  {
    name: "a folder with files and no home.json",
    make: (home) => mkdirSync(join(home, "bin")),
    code: "HOME_NO_FORMAT",
    says: [/no home\.json/],
    getMatter: undefined,
  },
  {
    name: "an unreadable home.json",
    make: (home) => writeFileSync(join(home, "home.json"), "{not json"),
    code: "HOME_FORMAT_UNREADABLE",
    says: [/home\.json/, /copy of that folder/],
    getMatter: undefined,
  },
  {
    name: "an unreadable migration record",
    make: (home) => {
      header(home, HOME_FORMAT);
      writeFileSync(migratingFile(home), "{not json");
    },
    code: "HOME_MIGRATION_UNREADABLE",
    says: [/migrating\.json/, /newest Matter may read it/],
    getMatter: "https://mattermanipulation.com/#get",
  },
];

test.each(REFUSED)(
  "refused for $name, the box says why, where the home is, and offers Get Matter only where a newer Matter could help",
  async ({ make, code, says, getMatter }) => {
    const home = await tempFolder("refusal");
    make(home);
    const opened = opening(home);
    if (opened.kind !== "refused") throw new Error("The home opened");
    expect(opened.problem.code).toBe(code);
    const box = refusalBox("Matter couldn't start", opened.problem);
    expect(box.options).toMatchObject({
      type: "error",
      title: "Matter couldn't start",
      message: "Matter couldn't start",
      buttons: getMatter ? ["Get Matter", "Quit"] : ["Quit"],
      defaultId: 0,
      cancelId: getMatter ? 1 : 0,
    });
    expect(box.options.detail).toContain(opened.problem.message);
    expect(box.options.detail).toContain(home);
    for (const words of says) expect(box.options.detail).toMatch(words);
    expect(box.getMatter).toBe(getMatter);
  },
);

test("a home older than this build opens, though no longer pre-release: it is an older home, which a download that opens it may run", async () => {
  const home = await tempFolder("refusal");
  header(home, FIRST_PUBLIC_HOME_FORMAT);
  const later = openingHome({
    home,
    bundled: {
      root: "/app",
      version: "2026.11.01.10",
      homeFormat: FIRST_PUBLIC_HOME_FORMAT + 1,
      minHomeFormat: FIRST_PUBLIC_HOME_FORMAT + 1,
    },
    here: { platform: "linux-x64", electron: 43 },
    keys: undefined,
    log: () => {},
  });
  expect(later).toMatchObject({
    kind: "refused",
    problem: { code: "HOME_FORMAT_MISMATCH", newer: false, format: FIRST_PUBLIC_HOME_FORMAT },
  });
  if (later.kind === "refused")
    expect(refusalBox("Matter couldn't start", later.problem).getMatter).toBe(
      `https://mattermanipulation.com/#get?home=${FIRST_PUBLIC_HOME_FORMAT}&opens=8-8`,
    );
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a home that can't be made is refused in the box, naming the folder and why, with no Get Matter",
  async () => {
    const parent = await tempFolder("refusal");
    chmodSync(parent, 0o500);
    try {
      const home = join(parent, "home");
      const opened = opening(home);
      expect(opened).toMatchObject({ kind: "refused", problem: { code: "HOME_NOT_MADE", home } });
      if (opened.kind !== "refused") return;
      const box = refusalBox("Matter couldn't start", opened.problem);
      expect(box.options.buttons).toEqual(["Quit"]);
      expect(box.options.detail).toContain(home);
      expect(box.options.detail).toMatch(/may not write there/);
    } finally {
      chmodSync(parent, 0o700);
    }
  },
);
