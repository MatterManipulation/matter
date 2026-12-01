import { MATTER_WINDOWS, type MatterWindow } from "../sdk/windows.ts";
import { closed, type WindowArea, type WindowId } from "./window-area.ts";

// Which kept windows failed as they were drawn, in a row, each for the
// computer it was of then (its owner, `WindowArea.computers`): a window that
// failed as two page starts in a row drew it for the computer it is of starts
// closed, so a page whose kept window can't be drawn never stays broken
// through every reopen. A window's failures are its own: closing it retires
// them, and its failures for one computer say nothing of another's. Kept in
// the page's storage beside its window area; a storage that can't be read or
// written keeps nothing, and the window's own Close still works.

const KEY = "matter:ui:window-failures:v1";
/** How many failures in a row close a kept window as the page starts. */
const IN_A_ROW = 2;
/** The owner of a window of no computer: Matter's own on a page's own. */
const NO_OWNER = "";

/** Failures in a row, by window, then by the computer it was of. */
type Failures = Readonly<Record<string, Readonly<Record<string, number>>>>;

const counts = (value: unknown): Record<string, number> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).filter(([, n]) => typeof n === "number" && Number.isInteger(n)),
      )
    : undefined;

const read = (storage: Pick<Storage, "getItem">): Failures => {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([id, owners]) => {
        const kept = counts(owners);
        return kept ? [[id, kept]] : [];
      }),
    );
  } catch {
    return {};
  }
};
const write = (storage: Pick<Storage, "setItem">, failures: Failures) => {
  try {
    storage.setItem(KEY, JSON.stringify(failures));
  } catch {
    // Kept nowhere: the window's own Close is the way out.
  }
};
const without = (failures: Failures, gone: (id: string) => boolean): Failures =>
  Object.fromEntries(Object.entries(failures).filter(([id]) => !gone(id)));

/** Window `id` failed as it was drawn for `owner`, its computer. */
export function windowFailed(
  id: WindowId,
  owner: string | undefined,
  storage: Storage = localStorage,
): void {
  const now = read(storage);
  const of = owner ?? NO_OWNER;
  const owners = now[id] ?? {};
  write(storage, { ...now, [id]: { ...owners, [of]: (owners[of] ?? 0) + 1 } });
}

/** Window `id` was drawn for `owner`: its failures in a row there end. */
export function windowDrawn(
  id: WindowId,
  owner: string | undefined,
  storage: Storage = localStorage,
): void {
  const now = read(storage);
  const of = owner ?? NO_OWNER;
  const owners = now[id];
  if (!owners || !(of in owners)) return;
  const { [of]: _drawn, ...others } = owners;
  write(
    storage,
    Object.keys(others).length ? { ...now, [id]: others } : without(now, (each) => each === id),
  );
}

/** Window `id` was closed: its failures go with it, for every computer. */
export function windowClosed(id: WindowId, storage: Storage = localStorage): void {
  const now = read(storage);
  if (id in now)
    write(
      storage,
      without(now, (each) => each === id),
    );
}

/** `area` as the page starts with it: each window that failed twice in a
 * row for the computer it is of closed, and named for the person, once
 * (their record goes); the records of windows no longer open go too. */
export function withoutFailing(
  area: WindowArea,
  storage: Storage = localStorage,
): { area: WindowArea; closed: readonly string[] } {
  const failures = read(storage);
  const failing = area.open.filter(
    (id) => (failures[id]?.[area.computers[id] ?? NO_OWNER] ?? 0) >= IN_A_ROW,
  );
  const kept = without(
    failures,
    (id) => !area.open.some((each) => each === id) || failing.some((each) => each === id),
  );
  if (Object.keys(kept).length !== Object.keys(failures).length) write(storage, kept);
  if (failing.length === 0) return { area, closed: [] };
  return {
    area: failing.reduce(
      (now, id) => closed(now, id, { shown: now.open.filter((each) => !failing.includes(each)) }),
      area,
    ),
    closed: failing.map((id) =>
      id in MATTER_WINDOWS ? MATTER_WINDOWS[id as MatterWindow] : (area.quarks[id]?.quarkId ?? id),
    ),
  };
}
