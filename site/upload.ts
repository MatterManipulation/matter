// pnpm site:upload <platform> <file>: one of Matter's builds into the page's
// R2 bucket, replacing the one before it, so storage stays at one file of each
// kind per machine. /download/<key> then serves it, named as the page names it:
// a Linux build's .deb and its tarball are two uploads.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { commandLine } from "../src/sdk/commands.ts";
import { BUILDS } from "./platform.ts";

/** The bucket wrangler.jsonc binds as BUILDS. */
const BUCKET = "matter-builds";

const [platform, file] = process.argv.slice(2);
const build = BUILDS.find((each) => each.platform === platform);
if (!build || !file)
  throw new Error(`pnpm site:upload <${BUILDS.map((each) => each.platform).join("|")}> <file>`);
const download = build.downloads.find((each) => file.endsWith(`.${each.extension}`));
if (!download) {
  const kinds = build.downloads.map((each) => `.${each.extension}`).join(" or ");
  throw new Error(`A ${build.platform} build is a ${kinds}, not ${file}`);
}

const [command, args, options] = commandLine("pnpm", [
  "exec",
  "wrangler",
  "r2",
  "object",
  "put",
  `${BUCKET}/${download.key}`,
  "--file",
  resolve(file),
  "--content-type",
  download.extension === "apk"
    ? "application/vnd.android.package-archive"
    : "application/octet-stream",
  "--content-disposition",
  `attachment; filename="${download.file}"`,
  "--remote",
]);
execFileSync(command, args, { ...options, cwd: import.meta.dirname, stdio: "inherit" });
