import { randomUUID } from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { Entry, MessageDraft } from "../../home/transcript.ts";
import {
  ownWords,
  picksOf,
  type QuestionAnswer,
  questionTitle,
  repliedOf,
} from "../../sdk/agent-questions.ts";
import { answerSchema } from "../../sdk/agent-questions-schema.ts";
import { agentWords, capitalized } from "../../sdk/agent-stamp.ts";
import { InvalidInput } from "../../sdk/failures.ts";
import { MATTER_SERVER, MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { quarkCallTool } from "../../sdk/quark-call.ts";
import { QuestionGone } from "../conversation-failures.ts";
import type {
  ApprovalAnswer,
  ApprovalRequest,
  QuestionReply,
  QuestionRequest,
} from "../drivers/engine.ts";
import { allowsNoMore, type EngineId } from "../engines.ts";
import { toolEntryId } from "../tool-calls.ts";
import type { ApprovalView, QuestionView, SessionView } from "../view.ts";
import { failure, type SessionError } from "./failures.ts";

interface Port {
  readonly live: Effect.Effect<{ link: { ended?: boolean }; session: { id: string } } | undefined>;
  spawn(work: Effect.Effect<void, SessionError>): Effect.Effect<void>;
  readonly turns: {
    turn: Effect.Effect<string | undefined>;
    underRunningSubagent(call: string | undefined): Effect.Effect<boolean>;
    requestWithdrawn(call: string, kind: "approval" | "question"): Effect.Effect<void>;
  };
  readonly deps: {
    engine: EngineId;
    driver: { declineNotes: boolean; questionNotes: boolean };
    /** A quark tool's line for a call of Matter's endpoint (`describe`), as
     * main answers it: none for a session that reaches no endpoint. */
    describe?(tool: string, input: string | undefined): Effect.Effect<string | undefined>;
    /** A helper's: the most it may run in now (`SessionDeps.bound`). */
    bound?(): Effect.Effect<string>;
  };
  policy(server: string | undefined, tool?: string): Effect.Effect<"allow" | "deny" | undefined>;
  /** The person's choice of the conversation's mode, as the Permissions chip makes it. */
  chooseMode(mode: string): Effect.Effect<void, SessionError>;
  latest(id: string): Effect.Effect<Entry | undefined>;
  /** The person allowed the call `call` whose approval read `line`: the
   * call's own record carries it once the call runs. */
  goneAhead(call: string, line: string): Effect.Effect<void>;
  /** The steps of a turn and subagent not finished yet, by record. */
  openSteps(turn: string | null, parent: string | undefined): Effect.Effect<ReadonlySet<string>>;
  record(entry: Entry, durable: boolean): Effect.Effect<boolean>;
  hold(draft: MessageDraft): Effect.Effect<void, SessionError>;
  /** Matter's message to the agent, as every message goes (`fromMatter`). */
  tell(draft: Extract<MessageDraft, { kind: "matter" }>): Effect.Effect<void, SessionError>;
  drain(): Effect.Effect<void, SessionError>;
  set(patch: Partial<SessionView>): Effect.Effect<void>;
}
type Ask = { link: object } & (
  | {
      kind: "approval";
      approval: ApprovalView;
      /** The mode each option that chooses one chooses, by the option's ID. */
      modes: ReadonlyMap<string, string>;
      result: Deferred.Deferred<ApprovalAnswer>;
    }
  | {
      kind: "question";
      question: QuestionView;
      /** The record of the call that asked, when the engine named it. */
      call?: string;
      /** Asked without waiting (`DriverHost.askAsync`): it outlives its
       * turn, and its answer goes to the agent as Matter's message. */
      later?: true;
      result: Deferred.Deferred<QuestionReply>;
    }
);
type QuestionAsk = Extract<Ask, { kind: "question" }>;
/** The engine's own question, the one kind an agent may answer: never an
 * approval, a server's form or a confirmation (`agentQuestion`). */
type AgentQuestion = QuestionAsk & { question: { kind: "agent" } };
/** Who answered, when not the person: a helper's parent agent by its
 * engine, or the agent behind a quark's call as Matter stamped it. */
type Answerer = NonNullable<Extract<Entry, { kind: "asked" }>["answeredBy"]>;

const isAgentQuestion = (ask: QuestionAsk): ask is AgentQuestion => ask.question.kind === "agent";

const withLine = (lines: ReadonlyMap<string, string>, approval: ApprovalView): ApprovalView => {
  const line = lines.get(approval.id);
  return line === undefined ? approval : { ...approval, described: line };
};

/** A question's card, by an ID of Matter's own. */
const viewOf = (request: QuestionRequest): QuestionView => ({
  id: randomUUID(),
  kind: request.kind,
  askedAt: Date.now(),
  ...(request.message === undefined ? {} : { message: request.message }),
  fields: request.fields,
});

/** An answer as the words an agent reads in a message: each field's question
 * over what was picked, by its titles, and said. */
function answerWords(fields: QuestionView["fields"], content: QuestionAnswer): string {
  return fields
    .flatMap((field) => {
      const value = content[field.key];
      if (value === undefined) return [];
      const options = "options" in field ? field.options : [];
      const words =
        typeof value === "boolean"
          ? [value ? "Yes" : "No"]
          : typeof value === "number"
            ? [String(value)]
            : [
                ...picksOf(value).map(
                  (pick) => options.find((option) => option.value === pick)?.title ?? pick,
                ),
                ...(ownWords(value) ? [ownWords(value)] : []),
              ];
      return [`${field.description ?? field.title}\n${words.join(", ")}`];
    })
    .join("\n\n");
}

export const makeSessionAsks = Effect.fn("SessionAsks.make")(function* (port: Port) {
  /** What waits for the person's answer, approval cards and questions, each
   * with what answers its request. Stop, the turn's or the connection's end
   * and quitting cancel them together. */
  const pendingAsks = yield* Ref.make<ReadonlyMap<string, Ask>>(new Map());
  const asks = Ref.get(pendingAsks);
  const add = (id: string, ask: Ask) =>
    Ref.update(pendingAsks, (current) => new Map(current).set(id, ask));
  /** What each approval's call would do, as its quark's tool described it
   * once that came: apart from its `Ask`, which an answer finds unchanged. */
  const described = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
  const remove = (id: string) =>
    Ref.modify(pendingAsks, (current) => {
      const next = new Map(current);
      next.delete(id);
      return [current.get(id), next];
    }).pipe(
      Effect.tap(
        Ref.update(described, (lines) => new Map([...lines].filter(([each]) => each !== id))),
      ),
    );
  /** Approvals whose answer's reason is being written: answered once. */
  const answering = new Set<string>();
  /** The batch a decline with words was a no to: the steps its turn had
   * announced and not yet asked about, which an engine asking one card at a
   * time (Claude) asks after it, declined with the same words. */
  const declinedBatch = yield* Ref.make<{ steps: ReadonlySet<string>; note: string } | undefined>(
    undefined,
  );
  /** The servers whose app waits on the person's card: one call at a time,
   * so no card like the one answered waits under the person's hand, and one
   * answer runs one call. */
  const appAsking = new Set<string>();
  /** A permission request, Matter's one place that decides it: from the
   * session's mode, Matter answers it itself (`policy`); otherwise the
   * person decides on an approval card. Interrupting the host request
   * removes its card in the awaiting effect's finalizer. `appOf` is the
   * record of the step whose app asks, about a call of its own. */
  const permission = Effect.fn("SessionAsks.permission")(function* (
    request: ApprovalRequest,
    appOf?: string,
  ) {
    const live = yield* port.live;
    if (!live) return { cancelled: true } as const;
    const batch = yield* Ref.get(declinedBatch);
    const step = request.call && toolEntryId(live.session.id, request.call);
    const no = request.options.find((entry) => entry.kind === "reject_once");
    if (step && no && batch?.steps.has(step)) {
      const place = yield* placed(step);
      yield* port.record(answerEntry({ askedAt: Date.now() }, place, no.kind, batch.note), true);
      return { option: no.id, ...(port.deps.driver.declineNotes ? { note: batch.note } : {}) };
    }
    const decided = yield* port.policy(request.server, yield* judged(request, step || undefined));
    if (decided) {
      const option = request.options.find(
        (entry) => entry.kind === (decided === "allow" ? "allow_once" : "reject_once"),
      );
      if (option && decided === "deny" && step)
        yield* port.record(
          answerEntry({ askedAt: Date.now() }, yield* placed(step), option.kind, undefined),
          true,
        );
      return option ? { option: option.id, unasked: true as const } : { cancelled: true as const };
    }
    // A helper is offered no choice of a mode past what it may run in: its
    // card leaves such an option out.
    const options = yield* withinCap(request.options);
    const approval: ApprovalView = {
      id: randomUUID(),
      askedAt: Date.now(),
      ...(appOf !== undefined
        ? { call: appOf, app: true as const }
        : request.call
          ? { call: toolEntryId(live.session.id, request.call) }
          : {}),
      title: request.title,
      ...(request.toolKind ? { toolKind: request.toolKind } : {}),
      ...(request.mcp ? { mcp: request.mcp } : {}),
      ...(request.input ? { input: request.input } : {}),
      ...(request.diffs ? { diffs: request.diffs } : {}),
      ...(request.outside ? { outside: request.outside } : {}),
      options: options.map(({ mode: _mode, ...option }) => option),
      ...(request.defaultToNo ? { defaultToNo: true } : {}),
    };
    const modes = new Map(options.flatMap(({ id, mode }) => (mode ? [[id, mode] as const] : [])));
    const result = yield* Deferred.make<ApprovalAnswer>();
    return yield* Effect.acquireUseRelease(
      add(approval.id, { kind: "approval", approval, modes, link: live.link, result }).pipe(
        Effect.andThen(showAsks()),
      ),
      () => Effect.andThen(describe(approval, step || undefined), Deferred.await(result)),
      () => withdraw(approval.id),
    );
  });

  /** The options of `options` whose mode a helper's bound allows, or all of
   * them in a conversation with no bound. */
  const withinCap = Effect.fn("SessionAsks.withinCap")(function* <O extends { mode?: string }>(
    options: readonly O[],
  ): Effect.fn.Return<readonly O[]> {
    if (!port.deps.bound) return options;
    const cap = yield* port.deps.bound();
    return options.filter(
      ({ mode }) => mode === undefined || allowsNoMore(port.deps.engine, mode, cap),
    );
  });

  /** Asks main what `approval`'s call of Matter's endpoint would do, apart
   * from the approval, which shows and is answered without it: a line that
   * comes while it still waits takes the place of the tool's title. */
  const describe = Effect.fn("SessionAsks.describe")(function* (
    approval: ApprovalView,
    step: string | undefined,
  ) {
    const ask = port.deps.describe;
    if (!ask || approval.mcp?.server !== MATTER_SERVER) return;
    const recorded = approval.input === undefined && step ? yield* port.latest(step) : undefined;
    const input = approval.input ?? (recorded?.kind === "tool" ? recorded.input : undefined);
    yield* port.spawn(
      Effect.gen(function* () {
        const line = yield* ask(approval.mcp?.tool ?? "", input);
        if (line === undefined || !(yield* asks).has(approval.id)) return;
        yield* Ref.update(described, (lines) => new Map(lines).set(approval.id, line));
        yield* showAsks();
      }),
    );
  });

  /** The tool of Matter's endpoint a request is judged as: Matter's quark
   * call as the operation its input names (its `quark` and `operation`
   * fields), in the request or, where the engine's request carries none
   * (OpenCode's), in its step's record, so a read or an asking operation
   * reached through it is asked about as when called by its own tool. */
  const judged = Effect.fn("SessionAsks.judged")(function* (
    request: ApprovalRequest,
    step: string | undefined,
  ) {
    const tool = request.mcp?.tool;
    if (request.server !== MATTER_SERVER || tool !== MATTER_TOOLS.quarkCall) return tool;
    const recorded = step === undefined ? undefined : yield* port.latest(step);
    return (
      quarkCallTool(request.input) ??
      quarkCallTool(recorded?.kind === "tool" ? recorded.input : undefined) ??
      tool
    );
  });

  /** Where the person's answer to what `call` asked is kept: in the call's
   * turn and subagent, as its record has them; one naming no call, or a call
   * not written yet, in the turn running now. */
  const placed = Effect.fn("SessionAsks.placed")(function* (call: string | undefined) {
    const step = call === undefined ? undefined : yield* port.latest(call);
    return {
      turn: step?.kind === "tool" ? step.turn : ((yield* port.turns.turn) ?? null),
      ...(step?.kind === "tool" && step.parent ? { parent: step.parent } : {}),
      ...(call ? { call } : {}),
    };
  });

  /** Claim a withdrawal once, and keep its words on the helper's exact
   * asking step before the card goes. An answered card was already removed. */
  const withdraw = Effect.fn("SessionAsks.withdraw")(function* (id: string) {
    const pending = yield* remove(id);
    const call = pending?.kind === "approval" ? pending.approval.call : pending?.call;
    if (pending && call !== undefined && !(pending.kind === "approval" && pending.approval.app))
      yield* port.turns.requestWithdrawn(call, pending.kind);
    yield* showAsks();
  });

  /** The record of the person's answer to `approval`, where `placed` keeps it. */
  const answerEntry = (
    approval: Pick<ApprovalView, "askedAt" | "app">,
    place: Effect.Success<ReturnType<typeof placed>>,
    decision: ApprovalView["options"][number]["kind"],
    note: string | undefined,
  ): Entry => ({
    kind: "answer",
    id: randomUUID(),
    at: Date.now(),
    ...place,
    ...(approval.app ? { app: approval.app } : {}),
    askedAt: approval.askedAt,
    decision,
    ...(note ? { note } : {}),
    engine: port.deps.engine,
  });

  /** A decline with words is the person's no to what the turn asks: every
   * other card still waiting in the same turn and subagent (`place`), an
   * app's aside, is declined with the same words, each answer kept. */
  const declineTheRest = Effect.fn("SessionAsks.declineTheRest")(function* (
    declined: Ask,
    place: Effect.Success<ReturnType<typeof placed>>,
    note: string,
  ) {
    const carries = port.deps.driver.declineNotes;
    for (const [id, other] of yield* asks) {
      if (other === declined || other.kind !== "approval" || other.link !== declined.link) continue;
      if (other.approval.app || answering.has(id)) continue;
      const there = yield* placed(other.approval.call);
      if (there.turn !== place.turn || there.parent !== place.parent) continue;
      const no =
        other.approval.options.find((entry) => entry.kind === "reject_once") ??
        other.approval.options.find((entry) => entry.kind.startsWith("reject"));
      if (!no) continue;
      yield* remove(id);
      yield* port.record(answerEntry(other.approval, there, no.kind, note), true);
      yield* Deferred.succeed(other.result, { option: no.id, ...(carries ? { note } : {}) });
    }
    yield* showAsks();
    const steps = yield* port.openSteps(place.turn, place.parent);
    yield* Ref.set(declinedBatch, { steps, note });
  });

  /** The person's answer to an approval card, from the trusted window. It is
   * taken once, only with an option the card offered, and only while the
   * session that asked is still the live one. */
  const answer = Effect.fn("SessionAsks.answer")(function* (
    id: string,
    optionId: string,
    note?: string,
  ): Effect.fn.Return<void, SessionError> {
    const pending = (yield* asks).get(id);
    if (pending?.kind !== "approval") return;
    const option = pending.approval.options.find((entry) => entry.id === optionId);
    if (!option) return;
    if (note !== undefined && !option.kind.startsWith("reject"))
      return yield* Effect.fail(
        failure("NOTE_WITHOUT_DECLINE", "A reason goes with Decline only."),
      );
    // Taken once: a second answer while a reason is written finds it gone.
    if (answering.has(id)) return;
    const live = yield* port.live;
    if (live?.link !== pending.link) {
      yield* remove(id);
      yield* showAsks();
      return;
    }
    const here = yield* placed(pending.approval.call);
    const answer = answerEntry(pending.approval, here, option.kind, note);
    // A reason is kept before the engine hears the decline, so it outlasts a
    // crash; one the journal can't keep leaves the card waiting, saying so.
    // The card stays while it is written: the engine may withdraw it meanwhile.
    if (note) {
      answering.add(id);
      const kept = yield* port
        .record(answer, true)
        .pipe(Effect.ensuring(Effect.sync(() => answering.delete(id))));
      if (!kept)
        return yield* Effect.fail(
          failure("ANSWER_NOT_KEPT", "Your answer couldn't be saved, so it wasn't sent.", {
            guidance: "Choose Try again in the conversation, then answer again.",
          }),
        );
      if ((yield* asks).get(id) !== pending) return;
    }
    // The person chose the mode with this press: theirs before the engine
    // moves to it, so its move is followed. One that can't be chosen leaves
    // the card waiting, with why.
    const mode = pending.modes.get(optionId);
    // Its agent may have narrowed it since the card came.
    if (mode && (yield* withinCap([{ mode }])).length === 0)
      return yield* Effect.fail(
        failure("ANSWER_PAST_BOUND", "This helper may no longer run in that mode.", {
          guidance: "Allow it once or decline.",
        }),
      );
    if (mode) {
      answering.add(id);
      yield* port.chooseMode(mode).pipe(Effect.ensuring(Effect.sync(() => answering.delete(id))));
      if ((yield* asks).get(id) !== pending) return;
    }
    // Allowed, its call may go ahead: its line goes to the call's own record
    // once the call runs (`goneAhead`). A no keeps the tool's title there.
    const line = (yield* Ref.get(described)).get(id);
    if (option.kind.startsWith("allow") && line && pending.approval.call)
      yield* port.goneAhead(pending.approval.call, line);
    yield* remove(id);
    yield* showAsks();
    const carries = port.deps.driver.declineNotes;
    yield* Deferred.succeed(pending.result, {
      option: optionId,
      ...(note && carries ? { note } : {}),
    });
    if (!note) {
      yield* port.record(answer, true);
      return;
    }
    yield* declineTheRest(pending, here, note);
    // An engine whose reply takes the decision alone hears the reason from
    // Matter right after it, once, as a turn of its own: its decline may end
    // the turn that asked (Codex's "Decline and stop"), which would never read it.
    if (!carries) {
      const reason: MessageDraft = {
        kind: "matter",
        id: randomUUID(),
        text: `The person declined "${pending.approval.title}" and said: ${note}`,
      };
      yield* port.hold(reason);
      yield* port.drain();
    }
  });

  /** A question the agent asks the person, on a card of its fields; one for
   * any session but the live one is cancelled, and so is one the engine
   * withdraws. */
  const question = Effect.fn("SessionAsks.question")(function* (request: QuestionRequest) {
    const live = yield* port.live;
    if (!live || live.link.ended) return { action: "cancel" } as const;
    // A read-only agent's plan hears no other server's questions.
    if (request.kind === "form" && (yield* port.policy(request.server)) === "deny")
      return { action: "decline" } as const;
    const view = viewOf(request);
    const asking: Ask = {
      kind: "question",
      question: view,
      ...(request.call ? { call: toolEntryId(live.session.id, request.call) } : {}),
      link: live.link,
      result: yield* Deferred.make<QuestionReply>(),
    };
    return yield* Effect.acquireUseRelease(
      add(view.id, asking).pipe(Effect.andThen(showAsks())),
      () => Deferred.await(asking.result),
      () => withdraw(view.id),
    );
  });

  /** A question the agent asked without waiting, on a card of its fields
   * that stays past its turn's end and Stop: the answer, the person's or
   * a starter's, goes to the agent as Matter's message, into its running
   * turn when it takes one, else as its next (`fromMatter`); the `asked`
   * row says it to the person, so the message draws nothing. A decline
   * sends nothing, as the agent waits for no answer. */
  const questionAsync = Effect.fn("SessionAsks.questionAsync")(function* (
    request: QuestionRequest,
  ) {
    const live = yield* port.live;
    if (!live || live.link.ended) return;
    const view = viewOf(request);
    const result = yield* Deferred.make<QuestionReply>();
    yield* add(view.id, {
      kind: "question",
      question: view,
      ...(request.call ? { call: toolEntryId(live.session.id, request.call) } : {}),
      later: true,
      link: live.link,
      result,
    });
    yield* showAsks();
    yield* port.spawn(
      Effect.gen(function* () {
        const reply = yield* Deferred.await(result);
        // Settled or withdrawn, its card goes, as a waiting one's does as it ends.
        yield* withdraw(view.id);
        if (reply.action !== "accept") return;
        yield* port.tell({
          kind: "matter",
          id: randomUUID(),
          text: [answerWords(view.fields, reply.content), reply.note].filter(Boolean).join("\n\n"),
          answering: view.id,
        });
      }),
    );
  });

  /** The person's reply to a question, from the trusted window: taken once,
   * as an answer that fits its fields or as Decline, and only while the
   * session that asked is still the live one. An answer that doesn't fit
   * leaves the card waiting. Once the engine has the reply, the conversation
   * keeps what was asked and answered, in the person's words: asked for as
   * the reply is given, so it is written ahead of anything the reply starts. */
  const reply = Effect.fn("SessionAsks.reply")(function* (
    id: string,
    reply: { action: "accept"; content: unknown } | { action: "decline" },
  ) {
    const pending = (yield* asks).get(id);
    if (pending?.kind !== "question") return;
    let response: QuestionReply = { action: "decline" };
    if (reply.action === "accept") {
      const answer = Schema.decodeUnknownResult(answerSchema(pending.question.fields), {
        onExcessProperty: "error",
      })(reply.content);
      if (!Result.isSuccess(answer)) return;
      response = { action: "accept", content: answer.success };
    }
    yield* settleQuestion(id, { pending, response });
  });

  /** The live question `id` an agent may answer: the engine's own, of the
   * session still live: forms, confirmations and approvals never enter. */
  const agentQuestion = Effect.fn("SessionAsks.agentQuestion")(function* (
    id: string,
  ): Effect.fn.Return<AgentQuestion | undefined> {
    const pending = (yield* asks).get(id);
    const live = yield* port.live;
    return pending?.kind === "question" &&
      isAgentQuestion(pending) &&
      live?.link === pending.link &&
      !live.link.ended
      ? pending
      : undefined;
  });

  /** Every answerer claims the same deferred once, after placement and the
   * live check. The atomic take refuses an answer claimed or withdrawn
   * meanwhile; the card goes only once its answer is shown. Only an agent question records who answered, when not the
   * person. Its record takes the question's ID, so the card the person was
   * answering can say who answered first. */
  const settleQuestion = Effect.fn("SessionAsks.settleQuestion")(function* (
    id: string,
    settled:
      | { pending: QuestionAsk; response: QuestionReply; by?: undefined }
      | { pending: AgentQuestion; response: QuestionReply; by: Answerer },
  ) {
    const { pending, response, by } = settled;
    const place = yield* placed(pending.call);
    const live = yield* port.live;
    if (live?.link !== pending.link || live.link.ended) {
      yield* remove(id);
      yield* showAsks();
      return false;
    }
    const taken = yield* Ref.modify(pendingAsks, (all) => {
      if (all.get(id) !== pending) return [false, all] as const;
      const next = new Map(all);
      next.delete(id);
      return [true, next] as const;
    });
    if (!taken) return false;
    const asked: Entry = {
      kind: "asked",
      id,
      at: Date.now(),
      ...place,
      ...(pending.question.message === undefined ? {} : { message: pending.question.message }),
      askedAt: pending.question.askedAt,
      reply: repliedOf(
        pending.question.fields,
        response.action === "accept" ? response.content : undefined,
      ),
      engine: port.deps.engine,
      ...(by ? { answeredBy: by } : {}),
    };
    // The answer is written, and shown, before the engine has it, whose card
    // goes as it does (`question`'s release): a window never sees the
    // question gone with no answer. The card stays meanwhile, and nothing
    // answers it twice: it was taken above.
    yield* port
      .record(asked, true)
      .pipe(Effect.ensuring(Deferred.succeed(pending.result, response)));
    return true;
  }, Effect.uninterruptible);

  /** An agent's answer to `pending`, checked against its fields and settled
   * as the person's would be: `invalid` leaves it waiting, `gone` means
   * another answer or a withdrawal came first. */
  const answerAsAgent = Effect.fn("SessionAsks.answerAsAgent")(function* (
    id: string,
    pending: AgentQuestion,
    answers: unknown,
    by: Answerer,
  ) {
    const decoded = Schema.decodeUnknownResult(answerSchema(pending.question.fields), {
      onExcessProperty: "error",
    })(answers);
    if (Result.isFailure(decoded)) return "invalid" as const;
    // The engine hears who answered beside the answer, where its reply has a
    // place for it; otherwise Matter tells it right after, as a turn of its own.
    const told =
      typeof by === "string"
        ? undefined
        : // Who answered, and that the answer stands: "not the person" read to a
          // model as "ask the person again".
          `${capitalized(agentWords(by))} answered your question "${questionTitle(pending.question)}"; the person sees the answer. Go on with it.`;
    // A question asked without waiting is answered by a message, which carries it.
    const notes = port.deps.driver.questionNotes || pending.later === true;
    const settled = yield* settleQuestion(id, {
      pending,
      by,
      response: {
        action: "accept",
        content: decoded.success,
        ...(told && notes ? { note: told } : {}),
      },
    });
    if (!settled) return "gone" as const;
    // The answer stands whether or not the line goes: a journal that can't
    // keep it says so where it fails.
    if (told && !notes)
      yield* port.hold({ kind: "matter", id: randomUUID(), text: told }).pipe(
        Effect.andThen(port.drain()),
        Effect.catch((error) =>
          Effect.logWarning("Matter couldn't tell the agent who answered its question", error),
        ),
      );
    return "answered" as const;
  });

  /** An agent's answer to this conversation's question: a quark's to its
   * own agent's, as the agent behind the call it serves (`by`, which Matter
   * stamped from that call), or a helper's parent agent's, by its engine.
   * Any of the engine's own questions in the live session, never an
   * approval, a form or a confirmation. */
  const answerQuestion = Effect.fn("SessionAsks.answerQuestion")(function* (
    id: string,
    answers: unknown,
    by: Answerer,
  ) {
    const pending = yield* agentQuestion(id);
    if (!pending) return yield* new QuestionGone({});
    const answered = yield* answerAsAgent(id, pending, answers, by);
    if (answered === "invalid")
      return yield* new InvalidInput({
        description:
          "The answer doesn't fit this question's fields. Use its field keys and offered values.",
      });
    if (answered === "gone") return yield* new QuestionGone({});
  });

  /** Cancels what waits on the person. A turn's end and Stop leave what isn't
   * that turn's: what a subagent working in the background asks, a
   * question asked without waiting, and an app's card, which goes when the
   * app closes. The connection's end takes it all. */
  const cancelAsks = Effect.fn("SessionAsks.cancel")(function* (all = true) {
    if ((yield* asks).size === 0) return;
    for (const [id, pending] of yield* asks) {
      if (
        !all &&
        ((pending.kind === "approval" && pending.approval.app) ||
          (pending.kind === "question" && pending.later) ||
          (yield* port.turns.underRunningSubagent(
            pending.kind === "approval" ? pending.approval.call : pending.call,
          )))
      )
        continue;
      yield* withdraw(id);
      if (pending.kind === "approval") yield* Deferred.succeed(pending.result, { cancelled: true });
      else yield* Deferred.succeed(pending.result, { action: "cancel" });
    }
    yield* showAsks();
  });

  const showAsks = Effect.fn("SessionAsks.show")(function* () {
    const waiting = [...(yield* asks).values()];
    const lines = yield* Ref.get(described);
    yield* port.set({
      approvals: waiting.flatMap((pending) =>
        pending.kind === "approval" ? [withLine(lines, pending.approval)] : [],
      ),
      questions: waiting.flatMap((pending) =>
        pending.kind === "question" ? [pending.question] : [],
      ),
    });
  });

  const appPermission = Effect.fn("SessionAsks.appPermission")(function* (
    server: string,
    request: ApprovalRequest,
    appOf: string,
  ): Effect.fn.Return<ApprovalAnswer, SessionError> {
    return yield* Effect.acquireUseRelease(
      Effect.suspend(() =>
        appAsking.has(server)
          ? Effect.fail(
              failure(
                "APP_ASKING",
                `${server}'s app already waits for the person to answer one of its calls.`,
                { guidance: "Call again once they have." },
              ),
            )
          : Effect.sync(() => {
              appAsking.add(server);
            }),
      ),
      () => permission(request, appOf),
      () =>
        Effect.sync(() => {
          appAsking.delete(server);
        }),
    );
  });
  return {
    permission,
    question,
    questionAsync,
    answer,
    reply,
    answerQuestion,
    cancelAsks,
    appPermission,
  };
});
