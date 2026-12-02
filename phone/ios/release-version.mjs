import { isVersion, versionAt } from "../../src/sdk/date-version.ts";

const version = process.env.MATTER_VERSION ?? "";
if (!isVersion(version))
  throw new Error(
    "IOS_VERSION_INVALID: Set MATTER_VERSION to the desktop release's UTC yyyy.mm.dd.hh.",
  );

const [year, month, day, hour] = version.split(".").map(Number);
const date = new Date(Date.UTC(year, month - 1, day, hour));
const releaseDay = (Date.UTC(year, month - 1, day) - Date.UTC(2020, 0, 1)) / 86_400_000 + 1;
// Apple's build number allows four digits for the first part and two for the second.
if (versionAt(date) !== version || releaseDay < 1 || releaseDay > 9999) {
  throw new Error(
    "IOS_VERSION_INVALID: Use a real MATTER_VERSION within the iOS build-number range.",
  );
}

console.log(`MARKETING_VERSION = ${year}.${month}.${day}
CURRENT_PROJECT_VERSION = ${releaseDay}.${hour}`);
