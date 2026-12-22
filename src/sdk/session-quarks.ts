import type { QuarkDescriptor } from "./contracts.ts";

/** The quarks whose tools an agent's session lists: running, or starting or
 * stopping on the way to running again. */
const ON_THEIR_WAY = new Set<QuarkDescriptor["status"]>(["starting", "ready", "stopping"]);
export const sessionQuarks = (quarks: readonly QuarkDescriptor[]) =>
  quarks.filter((quark) => ON_THEIR_WAY.has(quark.status));

/** The quarks whose skills Matter's own agents have as native skills from
 * their session's start: of those a session lists, each with a skills folder,
 * which a quark has only once Matter checked and built its package. Settings
 * → Skills lists exactly these quarks' skills. */
export const skillQuarks = (quarks: readonly QuarkDescriptor[]) =>
  sessionQuarks(quarks).filter(
    (quark): quark is QuarkDescriptor & { skillsFolder: string } =>
      quark.skillsFolder !== undefined,
  );
