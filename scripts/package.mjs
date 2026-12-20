// pnpm package [--dir]: Matter as an app of its own, in release/, for the
// machine this runs on. Matter and its dev kit are built, electron-builder
// makes the app (with --dir the app's folder alone; else a DMG and a zip on a
// Mac, a tarball and a .deb on Linux, an installer and a zip on Windows), and
// scripts/package-check.mjs checks it as someone without a checkout uses it.
// The DMG and the Windows installer are `installerFile`'s name, which
// `pnpm release` looks for.
// The .deb installs Matter in /opt/Matter with its launcher entry and the
// AppArmor profile Ubuntu 24.04+ needs for Chromium's sandbox, which
// electron-builder's own install script loads. Its Homepage is package.json's
// `homepage`, which electron-builder requires for a .deb: without it, it falls
// back to a GitHub origin in .git/config, so a `git archive` copy fails.
// The app's version is the hour it was built, in UTC (src/sdk/date-version.ts),
// or MATTER_VERSION when given, to give each platform's build of one release
// the same: it is stamped into the app's package.json, never the checkout's.
// It is refused while a trusted release key is unset (`packagingKeys`), but
// for a test build (MATTER_TEST_SITE) given throwaway keys
// (MATTER_TEST_RELEASE_KEYS), whose artifacts say "test" (docs/releasing.md).
// On a Mac, `macSigning` decides how the app is signed: ad-hoc, as
// package.json's build says, unless a Developer ID certificate and the notary
// key are in the environment; those reach electron-builder alone.

import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { commandLine } from "../src/sdk/commands.ts";
import { isVersion, versionAt } from "../src/sdk/date-version.ts";
import { MATTER_APP_ID } from "../src/shell/app-id.ts";
import { RELEASE_KEYS } from "../src/updates/release-keys.ts";
import { thisMachine } from "./app-layout.mjs";
import { KIT } from "./kit-paths.mjs";
import { macSigning, withoutSigning } from "./mac-signing.ts";
import {
  forgetInstaller,
  INSTALLER_TARGETS,
  installerFile,
  packagingKeys,
} from "./release-files.ts";
import { signKitArchive, withCertificateFile } from "./sign-kit.ts";

// An app built while a trusted key is missing could never be updated by it;
// only a test build may bring throwaway keys of its own.
packagingKeys(process.env, RELEASE_KEYS);
const test = Boolean(process.env.MATTER_TEST_SITE);
const root = resolve(import.meta.dirname, "..");
const runIn = (env, command, ...args) => {
  const [file, line, options] = commandLine(command, args);
  execFileSync(file, line, { ...options, cwd: root, env, stdio: "inherit" });
};
const runInAsync = (env, signal, command, ...args) =>
  new Promise((done, fail) => {
    const [file, line, options] = commandLine(command, args);
    const child = spawn(file, line, { ...options, cwd: root, env, stdio: "inherit", signal });
    child.on("error", fail);
    child.on("close", (code, sig) => {
      if (code === 0) done();
      else fail(new Error(`${command} exited with ${sig ? `signal ${sig}` : `code ${code}`}`));
    });
  });
const run = (command, ...args) => runIn(withoutSigning(process.env), command, ...args);
const only = process.argv.includes("--dir") ? ["--dir"] : [];
const { platform, arch, layout } = thisMachine();
// Before anything is built, so values that can't make a release Gatekeeper
// opens stop it at once.
const signing = platform === "darwin" ? macSigning(process.env) : undefined;
if (signing) console.log(`Signing the Mac app: ${signing.kind}.`);
const version = process.env.MATTER_VERSION ?? versionAt(new Date());
if (!isVersion(version))
  throw new Error(`MATTER_VERSION is a UTC date and hour, yyyy.mm.dd.hh, not ${version}`);

run("pnpm", "build");
// electron-builder's 7-Zip packs ARM64 executables with its ARM64 filter,
// which the 7-Zip inside the Windows installer can't read: the installer then
// leaves out Matter.exe and its DLLs, and still says it succeeded. It reads BCJ2.
if (platform === "win32") process.env.ELECTRON_BUILDER_7Z_FILTER = "BCJ2";
// The .deb named by its version and chip, so the check below reads this
// build's and never an older one left in release/.
const deb = `Matter-${version}${test ? "-test" : ""}-${arch}.deb`;
forgetInstaller(join(root, "release"), version, { platform, arch }, test);
const packageAppArgs = [
  "exec",
  "electron-builder",
  `--${layout.builder}`,
  `--${arch}`,
  `--config.extraMetadata.version=${version}`,
  ...(INSTALLER_TARGETS[platform]
    ? [
        `--config.${INSTALLER_TARGETS[platform]}.artifactName=${installerFile(version, { platform, arch }, test)}`,
      ]
    : []),
  // A test build's every other artifact says so too; arch and ext are
  // electron-builder's own macros.
  ...(test ? [`--config.artifactName=Matter-${version}-test-\${arch}.\${ext}`] : []),
  ...(platform === "linux" ? [`--config.deb.artifactName=${deb}`] : []),
  ...(signing?.args ?? []),
  "--publish",
  "never",
  ...only,
];

// Apple's notary service unpacks kit.tgz inside Matter.app and checks every
// Mach-O binary it carries; resolve the certificate once and pass the protected
// local file (and shared cancellation signal) to both the kit signer and
// electron-builder so cleanup runs before exiting on SIGINT/SIGTERM.
if (signing?.kind === "developer-id") {
  await withCertificateFile(
    signing.env.CSC_LINK ?? "",
    async (certPath, signal) => {
      const builderEnv = { ...signing.env, CSC_LINK: certPath };
      await signKitArchive(KIT, builderEnv, { cwd: root, signal });
      await runInAsync(builderEnv, signal, "pnpm", ...packageAppArgs);
    },
    { cwd: root },
  );
} else {
  // Off a Mac the signing values go nowhere: electron-builder would take
  // CSC_LINK for the Windows installer too.
  runIn(signing?.env ?? withoutSigning(process.env), "pnpm", ...packageAppArgs);
}
// What makes the .deb open with a double-click on Ubuntu 24.04+: the AppArmor
// profile its install script loads, and the launcher entry.
if (platform === "linux" && !only.length) {
  const release = join(root, "release");
  if (!existsSync(join(release, deb))) throw new Error(`electron-builder made no ${deb}`);
  // The listing names every file under /opt/Matter, the kit's thousands
  // among them: far past execFileSync's 1 MB default.
  const entries = execFileSync("dpkg-deb", ["--contents", join(release, deb)], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  for (const needed of [
    "./opt/Matter/resources/apparmor-profile",
    `./usr/share/applications/${MATTER_APP_ID}.desktop`,
  ])
    if (!entries.includes(needed)) throw new Error(`${deb} has no ${needed}`);
}
run("node", "scripts/package-check.mjs");
console.log(`Packaged Matter ${version}.`);
