import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { computersAtom, factsAtom } from "./computers.ts";
import { dropKeptQuarks, keepQuarks, keptComputers, keptQuarksAtom } from "./kept-quarks.ts";
import { computerStateAtom } from "./matter-state.ts";
import { connectionsAtom, deviceOfPage } from "./registry.tsx";

/**
 * Keeps each other computer's quarks as its Matter says them while the page
 * holds its connection (`keepQuarks`), and drops everything the device kept
 * of a computer (its quarks, from the storage and from this run's frame, and
 * on a phone its conversations) once the device's roster, read, no longer
 * lists it, or that computer ends this device's way in (`unpaired`): nothing
 * of a computer that revoked this device stays. A computer cleared while
 * away (`PhoneKept.unshown`) shows its own again once its connection is live
 * (`answered`). Mounted for the page's life,
 * as the reaches are. The page's own computer's quarks aren't kept: its page
 * opens over its connection.
 */
export const keepingQuarksAtom = Atom.make((get) => {
  const { registry } = get;
  const conversations = deviceOfPage(get).kept;
  const drop = (computer: string) => {
    dropKeptQuarks(computer, (gone) => registry.refresh(keptQuarksAtom(gone)));
    void conversations?.drop(computer);
  };
  const following = new Map<string, () => void>();
  const keep = (computer: string) =>
    registry.subscribe(
      computerStateAtom(computer),
      (said) => {
        if (AsyncResult.isSuccess(said)) keepQuarks(computer, said.value.quarks);
      },
      { immediate: true },
    );
  const follow = () => {
    const { here, all } = registry.get(connectionsAtom);
    // A computer cleared while away shows its own again once it answers.
    for (const each of all)
      if (each.state.kind === "live") conversations?.answered(each.computer.id);
    const others = new Set(all.filter((each) => each !== here).map((each) => each.computer.id));
    for (const [computer, stop] of following)
      if (!others.has(computer)) {
        stop();
        following.delete(computer);
      }
    for (const computer of others)
      if (!following.has(computer)) following.set(computer, keep(computer));
  };
  get.addFinalizer(registry.subscribe(connectionsAtom, follow, { immediate: true }));
  // A computer removed here: what was kept of it goes with it, read again as
  // the phone's conversations are read. Only a roster read says so; one not
  // read yet, or refused, drops nothing.
  const unlisted = () => {
    const said = registry.get(computersAtom);
    if (!AsyncResult.isSuccess(said) || !said.value.ok) return;
    const listed = new Set(said.value.computers.map(({ id }) => id));
    const kept = new Set([...keptComputers(), ...(conversations?.computers() ?? [])]);
    for (const computer of kept) if (!listed.has(computer)) drop(computer);
  };
  get.addFinalizer(registry.subscribe(computersAtom, unlisted, { immediate: true }));
  if (conversations) get.addFinalizer(conversations.subscribe(unlisted));
  // A computer that ended this device's way in: nothing of it stays, dropped
  // once as it says so.
  const revoked = new Set<string>();
  get.addFinalizer(
    registry.subscribe(
      factsAtom,
      (facts) => {
        for (const computer of revoked)
          if (facts[computer]?.reach?.kind !== "unpaired") revoked.delete(computer);
        for (const [computer, { reach }] of Object.entries(facts))
          if (reach?.kind === "unpaired" && !revoked.has(computer)) {
            revoked.add(computer);
            drop(computer);
          }
      },
      { immediate: true },
    ),
  );
  get.addFinalizer(() => {
    for (const stop of following.values()) stop();
    following.clear();
  });
});
