import { join } from "node:path";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { MatterChange } from "../agent/conversation-news.ts";
import { windowOf } from "../agent/journal-window.ts";
import { asksOf, publicChange, publicNews, publicSnapshot } from "../agent/public-agent.ts";
import type { ComputerHelpersAnswer, ComputerToolAnswer } from "../contract/computer-agents.ts";
import { Connections } from "../door/connections.ts";
import { Devices } from "../door/devices.ts";
import { loadHelper } from "../home/helpers.ts";
import { Home } from "../home/home.ts";
import { HomeFiles } from "../home/home-files.ts";
import { loadTree } from "../home/linked-trees.ts";
import { Person } from "../home/person.ts";
import { loadRecord } from "../home/quark-agents.ts";
import { computerZone } from "../home/schedule-times.ts";
import { describeCall, describeFromSession } from "../quark-host/described-calls.ts";
import { EndpointAccess } from "../quark-host/endpoint-access.ts";
import { OwnAgents } from "../quark-host/ports.ts";
import { QuarkLogs } from "../quark-host/quark-log.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { askingTools, listMoves, readTools, sessionSkills } from "../quark-host/quark-tools.ts";
import { Router } from "../quark-host/router.ts";
import { taskReport } from "../quark-host/task-report.ts";
import { Tasks } from "../quark-host/tasks.ts";
import type { ConversationNews } from "../sdk/agent-controls.ts";
import type { AgentChange } from "../sdk/agent-entries.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { ComputerTree, ConversationAddress } from "../sdk/conversations.ts";
import type { CopyOpened, CopyPlan } from "../sdk/copies-schema.ts";
import { problemOf } from "../sdk/errors.ts";
import { HOST_LIMITS } from "../sdk/limits.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { Agent, AgentPorts } from "./agent.ts";
import { scheduleRunLine } from "./agent-schedules.ts";
import { Attention, QuietTurns } from "./attention.ts";
import { type AgentAskFailure, Computers } from "./computers.ts";
import { finishedFrom } from "./finished-from.ts";
import { ForksInProgress } from "./forks-in-progress.ts";
import { Kit } from "./kit.ts";
import { MainNews } from "./main-news.ts";
import { OwnPorts } from "./own-ports.ts";
import {
  continuesAtReset,
  didntGo,
  helperReadiness,
  quarksReadiness,
  readinessOf,
  ScheduledQuarkNotInstalled,
  Scheduler,
  SchedulerPorts,
} from "./scheduler.ts";
import { ToldStates } from "./told-states.ts";

/** An ask of another computer the agent gave up on, ended here: its answer
 * tells the agent, which waits for it, that nothing of it is under way. */
class ComputerAskEnded extends matterFailure<ComputerAskEnded>()("COMPUTER_ASK_ENDED", {
  message: "Matter stopped asking that computer.",
}) {}

/** How long a removal or a turn waits for the helpers there to hear of it:
 * a stop sent there, and their rows written. */
const LEAVING_WAIT = Duration.seconds(20);

/** Matter's agent, in a process of its own, like a quark's, on the same
 * registry and the same endpoint every other agent uses: each session's
 * skills and reads are the quarks the host runs as it starts. */
export const agentLayer = (config: { readonly root: string; readonly node: string }) =>
  Layer.mergeAll(
    Layer.unwrap(
      Effect.map(Effect.all([Home, Kit]), ([{ path: home }, kit]) =>
        Agent.layer({
          node: config.node,
          entry: join(config.root, "dist", "agent", "agent-process.mjs"),
          home,
          // The agent looks for engines on the PATH Kit set, and says when
          // that is the app's own.
          pathUnread: kit.shellPath.unread !== undefined,
        }),
      ),
    ),
    ForksInProgress.layer,
  ).pipe(
    Layer.provide(
      Layer.effect(
        AgentPorts,
        Effect.gen(function* () {
          const states = yield* QuarkStates;
          const logs = yield* QuarkLogs;
          const devices = yield* Devices;
          const state = SubscriptionRef.get(states.state);
          const quarks = Effect.map(state, (now) => now.quarks);
          return AgentPorts.of({
            skills: Effect.map(quarks, sessionSkills),
            reads: Effect.map(state, ({ quarks: running }) => ({
              tools: readTools(running),
              asking: askingTools(running),
            })),
            person: (yield* Person).current,
            toolsMoved: listMoves(states.state),
            log: logs.agent,
            paired: Effect.map(devices.view, (view) =>
              view.ok ? view.devices.map((device) => device.id) : null,
            ),
            hold: (yield* OwnPorts).hold,
          });
        }),
      ),
    ),
  );

/** Each conversation's schedules, which run while Matter runs: what came due
 * while it was closed is skipped, saying so. */
export const schedulerLayer = Scheduler.layer.pipe(
  Layer.provideMerge(
    Layer.effect(
      SchedulerPorts,
      Effect.gen(function* () {
        const { path: home } = yield* Home;
        const files = yield* HomeFiles;
        const states = yield* QuarkStates;
        const agent = yield* Agent;
        const access = yield* EndpointAccess;
        const recordAt = (installation: string, key: string) =>
          loadRecord(home, installation, key).pipe(Effect.provideService(HomeFiles, files));
        const devices = yield* Devices;
        /** Whether a tree another computer started acts: its record kept, not
         * closed, and its device paired here. */
        const treeActs = (tree: ComputerTree) =>
          Effect.gen(function* () {
            const record = yield* loadTree(home, tree).pipe(
              Effect.provideService(HomeFiles, files),
            );
            const view = yield* devices.view;
            return (
              record !== undefined &&
              record.settled === undefined &&
              view.ok &&
              view.devices.some((device) => device.id === tree.device)
            );
          });
        return SchedulerPorts.of({
          zone: Effect.sync(computerZone),
          recordOf: (to) => Effect.map(recordAt(to.installation, to.key), (record) => record?.id),
          readiness: (to) => {
            if (to.kind === "matter") return Effect.succeed({ kind: "ready" as const });
            // A side question is gone with its panel: nothing is set on one.
            if (to.kind === "side") return Effect.succeed({ kind: "gone" as const });
            // A helper's lives while its files and its tree's life do.
            const tree = to.kind === "helper" ? to.parent : to;
            // A record that can't be read is a skip, never the schedule's end.
            return Effect.gen(function* () {
              const record =
                tree.kind === "quark"
                  ? (yield* recordAt(tree.installation, tree.key))?.id
                  : undefined;
              const state = yield* SubscriptionRef.get(states.state);
              if (to.kind === "quark") return readinessOf(to, record, state);
              const kept = yield* loadHelper(home, to).pipe(
                Effect.provideService(HomeFiles, files),
              );
              // A tree another computer started acts while it is open and its device paired.
              const acts = tree.kind === "computer" && (yield* treeActs(tree));
              return helperReadiness(to, kept !== undefined, record, state, acts);
            }).pipe(
              Effect.catch((error) =>
                Effect.succeed({
                  kind: "skip" as const,
                  reason: didntGo(problemOf(error).message),
                }),
              ),
            );
          },
          // A quark's agent is opened as its quark opens it, so Matter opens
          // it again if its agents restart: a helper's tree's too.
          prepare: (of) =>
            Effect.gen(function* () {
              const to = of.kind === "helper" ? of.parent : of;
              if (to.kind !== "quark") return;
              // Nothing waits between finding its quark installed and the open.
              const quark = (yield* Ref.get(states.installed)).find(
                (each) => each.installation === to.installation,
              );
              if (!quark) return yield* new ScheduledQuarkNotInstalled({});
              const key = { installation: to.installation, key: to.key };
              yield* agent.quarkAgent(
                { ...key, quark: { id: quark.manifest.id, title: quark.manifest.title } },
                { op: "get", token: yield* access.issue(key) },
              );
            }),
          submit: (to, run) =>
            Effect.asVoid(agent.toConversation(to, { kind: "schedule-run", run })),
          tell: (to, report) => Effect.asVoid(agent.toConversation(to, { kind: "report", report })),
          quarksReady: (ids) =>
            Effect.map(SubscriptionRef.get(states.state), (state) => quarksReadiness(ids, state)),
          nameOf: (to) =>
            to.kind === "quark"
              ? recordAt(to.installation, to.key).pipe(
                  Effect.map((record) =>
                    record?.id === to.record
                      ? [record.descriptor.place, record.descriptor.name]
                          .filter(Boolean)
                          .join(" · ")
                      : undefined,
                  ),
                  Effect.orElseSucceed(() => undefined),
                )
              : Effect.succeed(undefined),
          log: (text) => Effect.log(text),
        });
      }),
    ),
  ),
);

/**
 * What main does with what the agent says, for as long as Matter runs: its
 * view and end reach every connection and the Dock; each conversation's news
 * reaches every connection, the quark that owns it, and the notices of turns that
 * ended; a usage limit nothing took over continues at its reset; and a task
 * of an agent's that ends comes back to it as its own message.
 */
export const agentNewsLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const agent = yield* Agent;
    const { everyone } = yield* Connections;
    const news = yield* MainNews;
    const notice = yield* Attention;
    const going = yield* QuietTurns;
    const states = yield* QuarkStates;
    const tasks = yield* Tasks;
    // What a listener starts runs in this layer's scope.
    const run = yield* FiberSet.makeRuntime<never>();
    const router = yield* Router;
    const describeQuark = describeCall(states, router, yield* QuarkLogs);
    const scheduler = yield* Scheduler;
    const describe = describeFromSession(
      (tool, input, caller) =>
        tool === MATTER_TOOLS.scheduleRun
          ? Effect.gen(function* () {
              const by = yield* caller ?? Effect.succeed(Option.none());
              return Option.isSome(by)
                ? scheduleRunLine(input, by.value, yield* scheduler.views)
                : undefined;
            }).pipe(
              Effect.orElseSucceed(() => undefined),
              Effect.timeoutOption(HOST_LIMITS.describeMs),
              Effect.map(Option.getOrUndefined),
            )
          : describeQuark(tool, input, caller),
      yield* EndpointAccess,
      yield* OwnAgents,
    );
    yield* agent.describes.heard(({ token, tool, input, answer }) =>
      run(Effect.flatMap(describe(token, tool, input), answer)),
    );
    // The agent process's asks of another computer, as this one's device:
    // each answered apart, a follow held there for its wait, and one the
    // agent gave up on ended here too, so a computer has one at a time.
    const computers = yield* Computers;
    const asking = yield* FiberMap.make<string>();
    yield* agent.computerAsks.heard((heard) => {
      if ("cancel" in heard)
        return run(
          Effect.andThen(
            FiberMap.remove(asking, heard.cancel),
            heard.answer({ ok: false, problem: problemOf(new ComputerAskEnded()) }),
          ),
        );
      const { id, computer, ask, answer } = heard;
      const asked: Effect.Effect<ComputerToolAnswer | ComputerHelpersAnswer, AgentAskFailure> =
        ask.kind === "tool"
          ? computers.tool(computer, ask.call, Duration.millis(ask.withinMs))
          : computers.follow(computer, ask.truth);
      return run(
        FiberMap.run(
          asking,
          id,
          Effect.matchEffect(asked, {
            onFailure: (failure) => answer({ ok: false, problem: problemOf(failure) }),
            onSuccess: (answered) => answer({ ok: true, answer: answered }),
          }),
        ),
      );
    });
    // A quark's worktrees, each ask apart: a checkout and its setup may take
    // long, and one the agent gave up on ends in the quark too.
    const copying = yield* FiberMap.make<string>();
    yield* agent.copyAsks.heard((heard) => {
      if ("cancel" in heard) return run(FiberMap.remove(copying, heard.cancel));
      const { id, installation, ask, answer } = heard;
      const asked: Effect.Effect<CopyPlan | CopyOpened, Error> =
        ask.op === "plan"
          ? router.copies.plan(installation, ask.ask)
          : router.copies.open(installation, ask.copy);
      return run(
        FiberMap.run(
          copying,
          id,
          Effect.matchEffect(asked, {
            onFailure: (failure) => answer({ ok: false, problem: problemOf(failure) }),
            onSuccess: (answered) => answer({ ok: true, answer: answered }),
          }),
        ),
      );
    });
    // Remove says how many of this computer's agents work there, and stops
    // them first; Turn off ends their follow, and Turn on follows again.
    yield* agent.helpersElsewhere.heard((open) => run(computers.helpersOpen(open)));
    yield* computers.onLeaving((id, change) =>
      agent.computerHelpers(id, change).pipe(
        Effect.timeoutOption(LEAVING_WAIT),
        Effect.catchCause((cause) => Effect.logWarning("The helpers there didn't hear", cause)),
        Effect.asVoid,
      ),
    );
    const toldStates = yield* ToldStates;
    const told = (change: ConversationNews) => everyone("matterAgent.conversation.news", change);
    /** A conversation's change, with what of its state changed, and only the
     * rest of a text that grew: the whole, ten times a second, outgrows what
     * compression hides at 32 KB. */
    const toldChange = (
      address: ConversationAddress,
      { state, ...change }: Omit<AgentChange, "key">,
      { view, places, grown, feed }: Pick<MatterChange, "view" | "places" | "grown" | "feed">,
    ) => {
      const parts = state && toldStates.parts(address, change.seq, state);
      told({
        type: "change",
        address,
        change: {
          ...change,
          feed,
          ...(parts ? { state: parts } : {}),
          ...(places ? { places } : {}),
          ...(grown
            ? {
                grown,
                entries: change.entries?.map((entry) =>
                  entry.kind === "reply" || entry.kind === "thought"
                    ? { ...entry, text: entry.text.slice(grown[entry.id] ?? 0) }
                    : entry,
                ),
              }
            : {}),
        },
        ...(view ? { asks: asksOf(view) } : {}),
      });
    };
    yield* agent.events.heard((event) => {
      if (event.type === "ended") toldStates.clear();
      everyone("matterAgent.subscribe", event);
      // A mode switched: the quarks an agent called hear how it works now.
      if (event.type === "view") news.agentsChanged.tellNow(false);
      if (event.type === "view") run(notice.agent(event.view));
      if (event.type === "ended") run(notice.agent(null));
    });
    yield* continuesAtReset(agent.limited);
    yield* agent.quarkNews.heard((event) => {
      news.agentsChanged.tellNow(false);
      if (event.type === "change") {
        const { owner } = event.change;
        const { key, ...change } = publicChange(event.change);
        news.agentNews.tellNow(owner.installation, { type: "change", key, change });
        toldChange(owner, change, event.change);
      } else if (event.type === "reopened") {
        const { owner, snapshot } = event;
        const opened = publicSnapshot(snapshot);
        news.agentNews.tellNow(owner.installation, {
          type: "reopened",
          key: owner.key,
          snapshot: opened,
        });
        const address = { kind: "quark" as const, ...owner, record: snapshot.record };
        toldStates.forget(address);
        toldStates.read(address, opened.seq, opened.state);
        told({
          type: "reopened",
          address,
          snapshot: windowOf(snapshot),
          asks: asksOf(snapshot.view),
        });
      } else {
        const { owner, problem } = event;
        news.agentNews.tellNow(owner.installation, {
          type: "reopen-failed",
          key: owner.key,
          problem,
        });
        told({ type: "reopen-failed", conversation: { kind: "quark", ...owner }, problem });
        // One that couldn't open again runs nothing: it holds no notice back.
        run(going.state(owner.installation, owner.key, true));
        return;
      }
      // An agent opened again after the agent process ended reads whole: a
      // turn that ended just before is news once, and older ones aren't.
      const { owner } = event.type === "change" ? event.change : event;
      const conversation =
        event.type === "change"
          ? event.change.owner
          : { kind: "quark" as const, ...event.owner, record: event.snapshot.record };
      const entries = event.type === "change" ? event.change.entries : event.snapshot.entries;
      // The person hears an answer even while work it sent off runs on, and a
      // turn that said nothing (not `answered`) once nothing runs on.
      const { answered, settled } = event.type === "change" ? event.change : event.snapshot;
      run(
        going.heard(owner.installation, owner.key, entries ?? [], {
          from: finishedFrom(
            conversation,
            SubscriptionRef.getUnsafe(agent.activity),
            Ref.getUnsafe(states.installed),
          ),
          conversation,
        }),
      );
      if (answered !== undefined)
        run(going.state(owner.installation, owner.key, answered || settled === true));
    });
    yield* agent.helperAccessChanged.heard(() => {
      news.agentsChanged.tellNow(true);
    });
    yield* agent.ownNews.heard(({ conversation, change }) =>
      toldChange(conversation, publicNews(change), change),
    );
    yield* agent.matterNews.heard((change) => {
      toldChange({ kind: "matter" }, publicNews(change), change);
      run(
        going.heard("matter", "matter", change.entries ?? [], {
          from: "Matter's agent",
          conversation: { kind: "matter" },
        }),
      );
      const { view } = change;
      if (view) run(going.state("matter", "matter", !view.running && view.queued.length === 0));
    });
    // Live tasks keep their calling agent's standing Waiting until they end.
    yield* Stream.runForEach(SubscriptionRef.changes(tasks.working), (conversations) =>
      agent.tasksWorking(conversations),
    ).pipe(Effect.forkScoped);
    // A task of Matter's agent that ends comes back to it as Matter's own
    // message, which starts a turn when it is idle; one of a quark's agents,
    // or a side question, hears its own in its own journal.
    yield* tasks.heard((task) => {
      if (task.caller.kind !== "agent") return;
      const { conversation } = task.caller;
      const report = taskReport(task);
      if (conversation.kind === "matter") run(Effect.ignore(agent.tell(report)));
      else if (conversation.kind === "quark")
        run(
          // For the life that called: one made again under its key isn't told.
          Effect.ignore(
            agent.tellQuarkAgent(
              { installation: conversation.installation, key: conversation.key },
              { ...report, record: conversation.record },
            ),
          ),
        );
      else run(Effect.ignore(agent.toConversation(conversation, { kind: "report", report })));
    });
  }),
);
