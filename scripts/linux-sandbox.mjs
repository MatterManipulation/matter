// Ubuntu's AppArmor (from 24.04) keeps unprivileged apps from the user
// namespaces Chromium's sandbox is made of, unless a profile lets an app
// have them.
import { existsSync, readFileSync } from "node:fs";

const RESTRICTION = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";

/** Whether this system keeps apps without a profile from user namespaces. */
export function namespacesRestricted() {
  return existsSync(RESTRICTION) && readFileSync(RESTRICTION, "utf8").trim() === "1";
}
