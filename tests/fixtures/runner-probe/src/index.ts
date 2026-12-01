import {
  Agents,
  Call,
  defineQuark,
  implement,
  Palette,
  Person,
  Quark,
  State,
  Web,
} from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { Probe } from "./service.js";

const card = {
  title: "Continue?",
  confirmLabel: "Continue",
  summary: "A consequence",
  rows: [{ label: "Target", value: "One", warn: true }],
  declineLabel: "Stop",
  danger: true as const,
  deliberate: true as const,
  typeToConfirm: "CONTINUE",
  details: { label: "Details", items: [{ title: "Change", body: "Exact content", code: true }] },
  diffs: [{ path: "a.txt", before: null, after: "new" }],
};
export default defineQuark({
  services: [Probe],
  start: Effect.gen(function* () {
    const quark = yield* Quark;
    const scribe = yield* Agents.open({ key: "scribe", name: "Scribe", folder: quark.dataDir });
    const lastProject = yield* State.memory(Probe.lastProject, { title: "" });
    yield* Palette.publish([
      {
        id: "create-project",
        title: "Create project",
        kind: "Action",
        target: { kind: "operation", operation: "createProject", input: { title: "From palette" } },
      },
    ]);
    const held = yield* State.memory(Probe.held, { message: null });
    const delivery = yield* State.memory(Probe.delivery, { count: 0 });
    const event = yield* State.memory(Probe.event, { count: 0 });
    const jobs = yield* FiberMap.make<string>();
    const handle = yield* Web.create({
      id: "00000000-0000-4000-8000-000000000001",
      kind: "persistent",
    });
    yield* Web.events.pipe(
      Stream.runForEach(() =>
        event.change((draft) => {
          draft.count++;
        }),
      ),
      Effect.forkScoped,
    );
    return [
      implement(Probe, {
        lastProject,
        createProject: Effect.fn(function* ({ title }) {
          yield* lastProject.set({ title });
          return title;
        }),
        sendOwn: ({ text }) => scribe.tell(text),
        answerQuestion: ({ question, answers }) => scribe.answerQuestion(question, answers),
        dayOff: ({ day }) => Effect.succeed(day),
        scribeJournal: () =>
          Effect.map(scribe.read(0), (entries) => entries.map((entry) => entry.id)),
        held,
        sendAsPerson: Effect.fn(function* ({ message }) {
          yield* held.set({ message });
          const kept = (yield* held.get).message;
          if (kept) yield* scribe.send(kept);
        }),
        // One piece of work per key, on a module the quark shares with Matter.
        countOnce: ({ key }) =>
          FiberMap.run(
            jobs,
            key,
            event.change((draft) => {
              draft.count++;
            }),
            { onlyIfMissing: true },
          ).pipe(Effect.flatMap(Fiber.join)),
        delivery,
        deliver: Effect.fn(function* ({ addressed, text }) {
          yield* Agents.tell(
            addressed
              ? { kind: "matter", id: "matter-agent", name: "Matter", access: "asks" }
              : "matter",
            text,
          );
          yield* delivery.change((draft) => {
            draft.count++;
          });
        }),
        // An agent a call once carried, told by the id the quark kept.
        tellAt: ({ id, text }) =>
          Agents.tell(
            {
              kind: "quark",
              id,
              quark: { id: "runner-probe", title: "Runner probe" },
              name: "Scribe",
              access: "asks",
            },
            text,
          ),
        provenance: Effect.fn(function* () {
          const call = yield* Call;
          return {
            own: call.ownAgent ?? null,
            caller: call.caller.kind,
            agent: call.agent?.kind ?? null,
            id: call.agent?.id ?? null,
          };
        }),
        forkAgent: () =>
          scribe.fork({ key: "branch", turn: "ended" }).pipe(
            Effect.map((agent) => agent.key),
            Effect.scoped,
          ),
        openAgent: (descriptor) => Agents.open(descriptor).pipe(Effect.asVoid),
        event,
        code: Effect.fn(function* () {
          return Redacted.value(
            yield* Person.ask({ ...card, input: { label: "Code", pattern: "^\\d{6}$" } }),
          );
        }),
        pick: () => Person.pick({ ...card, alternative: { label: "Always" } }),
        decline: () => Person.confirm(card),
        page: Effect.fn(function* () {
          const response = yield* Web.dispatch(handle, {
            expectedRevision: "one",
            command: {
              kind: "cdp",
              method: "Runtime.evaluate",
              params: { expression: "document.title" },
            },
          });
          return response;
        }),
        identity: Effect.fn(function* () {
          const call = yield* Call;
          return call.ownAgent ?? call.agent?.kind ?? "none";
        }),
      }),
    ];
  }),
});
