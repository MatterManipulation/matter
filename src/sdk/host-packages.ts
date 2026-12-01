/**
 * The packages a quark's backend takes from its host, never its own: the
 * one copy of Effect the quark's process runs on, which runs the quark's
 * effects, provides its services by key and reads its failures. A second
 * copy's services, schemas and failures would be strangers to it. The build
 * leaves them out of the backend bundle, the declaration reader and the
 * quark's process resolve them to the host's copy, and a quark's
 * package.json may not declare them: the kit links them.
 */
export const HOST_PACKAGES = ["effect"] as const;

const named = (names: readonly string[], specifier: string) =>
  names.some((name) => specifier === name || specifier.startsWith(`${name}/`));

/** Whether `specifier` names a host package or one of its modules. */
export const isHostPackage = (specifier: string): boolean => named(HOST_PACKAGES, specifier);

/** What the kit links into a quark beside Matter's own packages, which its
 * package.json may not declare: Effect, and the atoms a window's hooks are
 * made of, whose one copy a window and its SDK share. */
const LINKED = [...HOST_PACKAGES, "@effect/atom-react"] as const;
export const isKitLinked = (specifier: string): boolean => named(LINKED, specifier);
