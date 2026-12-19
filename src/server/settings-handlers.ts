import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { Answers } from "../door/dispatch.ts";
import { Onboarding } from "../home/onboarding.ts";
import { Permissions } from "../home/permissions.ts";
import { Person } from "../home/person.ts";
import { AgentPreferences, ViewPreferences } from "../home/preferences.ts";
import { Installer } from "../installer/installer.ts";
import { InstallProgress } from "../installer/status.ts";
import type { UpdateReady } from "../sdk/updates.ts";
import { downloadPage, MATTER_SITE } from "../updates/site.ts";
import { Updates } from "../updates/updates.ts";
import { About } from "./about.ts";
import { Agent } from "./agent.ts";
import { OpenDesk, openedOrDie, UpdateDesk } from "./desks.ts";
import { QuarkChanges } from "./quark-changes.ts";
import { QuarkNotices } from "./quark-notifications.ts";
import { installBusy } from "./remote-update.ts";
import { Looks } from "./themes.ts";

/** What a settings read reaches: synchronous, so the first frame is already right. */
type Read = Answers<Settings>["read"];
type Settings = Looks | Onboarding | ViewPreferences | AgentPreferences | Person | Permissions;

/**
 * Settings as Matter's window reads and changes them: how Matter looks and
 * whether agents may change it, the
 * first open's beats, the preferences' two halves (the view's and the
 * computer's agents'), each saved and reset on its own, who the person is,
 * quarks' notifications, and Matter's own update.
 */
export function registerSettingsIpc(
  answer: Answers<
    | Settings
    | About
    | Agent
    | Installer
    | InstallProgress
    | QuarkChanges
    | QuarkNotices
    | Updates
    | OpenDesk
    | UpdateDesk
  >["answer"],
  read: Read,
) {
  // Synchronous so the renderer paints its first frame in the saved appearance.
  read(
    "matter.appearance.snapshot",
    Looks.use((looks) => looks.painted),
  );
  answer("matter.appearance.save", (chosen) => Looks.use((looks) => looks.save(chosen)));
  answer("matter.appearance.setChangeLook", (allowed) =>
    Permissions.use((switches) => switches.setChangeLook(allowed)),
  );
  // Synchronous so the first frame is already the right beat of the first open.
  read(
    "matter.onboarding.snapshot",
    Onboarding.use((onboarding) => onboarding.current),
  );
  answer("matter.onboarding.save", (next) => Onboarding.use((onboarding) => onboarding.save(next)));
  read(
    "matter.viewPreferences.snapshot",
    ViewPreferences.use((preferences) => preferences.snapshot),
  );
  answer("matter.viewPreferences.save", (next) =>
    ViewPreferences.use((preferences) => preferences.save(next)),
  );
  answer("matter.viewPreferences.restoreDefaults", () =>
    ViewPreferences.use((preferences) => preferences.restoreDefaults),
  );
  read(
    "matter.agentPreferences.snapshot",
    AgentPreferences.use((preferences) => preferences.snapshot),
  );
  answer("matter.agentPreferences.save", (next) =>
    AgentPreferences.use((preferences) => preferences.save(next)).pipe(
      Effect.tap(() => Agent.use((agent) => agent.preferencesChanged(next))),
    ),
  );
  answer("matter.agentPreferences.restoreDefaults", () =>
    AgentPreferences.use((preferences) => preferences.restoreDefaults).pipe(
      Effect.tap((snapshot) =>
        snapshot.ok
          ? Agent.use((agent) => agent.preferencesChanged(snapshot.preferences))
          : Effect.void,
      ),
    ),
  );
  read(
    "matter.person.snapshot",
    Person.use((person) => person.current),
  );
  answer("matter.person.save", (next) =>
    Person.use((person) => person.save(next)).pipe(
      Effect.tap((said) => Agent.use((agent) => agent.personChanged(said))),
    ),
  );

  // Only this window lets a quark notify, and only an installed one.
  answer("matter.notifications.snapshot", () => QuarkNotices.use((notices) => notices.view));
  answer("matter.notifications.inFront", (quarkId) =>
    QuarkNotices.use((notices) => notices.inFront(quarkId)),
  );
  answer("matter.notifications.seen", (id) => QuarkNotices.use((notices) => notices.seen(id)));
  answer("matter.notifications.allow", (installation, allowed) =>
    QuarkNotices.use((notices) => notices.allow(installation, allowed)),
  );

  answer("matter.updates.snapshot", () => Updates.use((updates) => updates.view));
  // The update the person saw, through Matter's one way out. Restart starts
  // Matter again, where the loader runs the newest checked version it has.
  // Install hands the exact installer shown to Matter's end, which opens it
  // with the system once everything else has stopped, so no process of
  // Matter's is left for it to find but main's own, which ends a moment
  // later; Install promises nothing past that.
  const apply = (shown: UpdateReady, reviewed = false) =>
    Effect.gen(function* () {
      const updates = yield* Updates;
      const desk = yield* UpdateDesk;
      const agent = yield* Agent;
      const progress = yield* InstallProgress;
      if (reviewed && shown.how === "restart") yield* updates.restartsInto(shown.version);
      if (reviewed && (yield* installBusy(agent, progress))) return false;
      const taken = yield* updates.take(shown);
      yield* agent.updating;
      yield* (
        taken.how === "restart"
          ? desk.restart
          : // The exact reviewed file, checked against its size and sha256 once
            // main's runtime has ended.
            desk.install({ file: taken.file, size: taken.size, sha256: taken.sha256 })
      ).pipe(Effect.onError(() => agent.clearUpdating));
      return true;
    });
  answer("matter.updates.apply", (shown) => Effect.asVoid(apply(shown)));
  answer("matter.updates.applyReviewed", (shown) => apply(shown, true));
  // Leave test builds: following off and every test build on disk marked,
  // then the same restart as apply's, into the newest Stable version there
  // is. Refused before anything restarts while a migration holds.
  answer("matter.updates.leaveTestBuilds", () =>
    Effect.gen(function* () {
      const updates = yield* Updates;
      const desk = yield* UpdateDesk;
      const agent = yield* Agent;
      yield* updates.leaveTestBuilds;
      yield* agent.updating;
      return yield* desk.restart.pipe(Effect.onError(() => agent.clearUpdating));
    }),
  );
  // One round trip even for a remote computer. Each check joins its
  // service's ongoing work and keeps its own schedule.
  answer("matter.updates.check", () =>
    Effect.gen(function* () {
      const updates = yield* Updates;
      const installer = yield* Installer;
      const agent = yield* Agent;
      const [reply] = yield* Effect.all(
        [agent.request({ type: "check-updates" }), updates.checkNow, installer.check],
        { concurrency: 3 },
      );
      return {
        matter: yield* updates.view,
        quarks: yield* (yield* QuarkChanges).read,
        agent: yield* SubscriptionRef.get(agent.view),
        ...(reply.ok ? {} : { problem: reply.problem.message }),
      };
    }),
  );
  answer("matter.updates.download", () =>
    Effect.flatMap(
      OpenDesk.use((desk) => desk.link(downloadPage(MATTER_SITE))),
      openedOrDie,
    ),
  );
  answer("matter.about.commands", () => About.use((about) => about.commands));
  answer("matter.about.licences", () => About.use((about) => about.licences));
  answer("matter.about.licenceText", (id) => About.use((about) => about.licenceText(id)));
}
