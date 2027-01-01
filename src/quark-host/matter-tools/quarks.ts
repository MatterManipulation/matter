import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ON_FIELD, onComputerField } from "../../agent/subagents.ts";
import { yourSkillNameSchema } from "../../contract/skills.ts";
import { quarkDataDir } from "../../home/home-path.ts";
import { matterLogFile } from "../../home/matter-log-line.ts";
import { type CodedFailure, matterFailure } from "../../sdk/coded-error.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { GLUON_LIMITS, type GluonItem, type GluonRef, gluonSearchReach } from "../../sdk/gluons.ts";
import { QUARK_LIMITS } from "../../sdk/limits.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { jsonContent, textContent } from "../../sdk/mcp-results.ts";
import { skillByQuarkCall } from "../../sdk/quark-call.ts";
import { placeOf } from "../../sdk/setup.ts";
import { skillFile } from "../../sdk/skill-file.ts";
import { Gluons } from "../gluon-hub.ts";
import { MainRequests, type PortFailure } from "../ports.ts";
import { quarkGuide } from "../quark-guide.ts";
import { agentLogFile, logFile, pageOf, quarkOwnLog } from "../quark-log.ts";
import type { QuarksStarting } from "../quark-tools.ts";
import {
  AgentSkillsRoot,
  PersonalSkillUnavailable,
  personalSkill,
  personalSkillNames,
} from "./personal-skills.ts";
import { type FileUnreadable, listFolder, matterTool, publishedState, readText } from "./table.ts";
import { askedThere, computerNamed, quarkCallThere, thereResult } from "./there.ts";

/** An update Matter's check found for a quark: `update`, its marketplace's
 * newer version, which the person takes; `upstreamUpdate`, a changed quark's
 * original's, which an agent brings in; `updateNeedsNewerMatter`, one
 * written for a newer kit, which nobody takes until Matter is updated. */
export type QuarkOffer =
  | { update: { commit: string; version: string } }
  | { upstreamUpdate: { commit: string; version: string } }
  | { updateNeedsNewerMatter: { version: string } };

const quarksInput = Schema.Struct({
  quark: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1))).annotate({
    description: "One quark's id for its full detail and paths; omit for the compact list.",
  }),
  [ON_FIELD]: onComputerField,
});
const quarkOperationsInput = Schema.Struct({
  quark: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "The quark's id.",
  }),
  operation: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1))).annotate({
    description: "One, for its schema; omit for every name and description.",
  }),
  [ON_FIELD]: onComputerField,
});
const quarkCallInput = Schema.Struct({
  quark: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "The quark's id.",
  }),
  operation: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "As matter_quark_operations lists it.",
  }),
  input: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)).annotate({
    description: "Its input, in its schema; omit for none.",
  }),
  [ON_FIELD]: onComputerField,
});
const skillInput = Schema.Struct({
  personal: Schema.optionalKey(yourSkillNameSchema).annotate({
    description: "Personal skill's folder name alone, for agents in Matter.",
  }),
  quark: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1))).annotate({
    description: "The quark's id, with skill.",
  }),
  skill: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1))).annotate({
    description: "The skill's name, with quark.",
  }),
}).check(
  Schema.makeFilter(
    ({ personal, quark, skill }) =>
      (quark === undefined && skill === undefined) ||
      (personal === undefined && quark !== undefined && skill !== undefined),
    {
      message: "Give personal alone, quark and skill together, or no fields for the list",
    },
  ),
);
const logInput = Schema.Struct({
  quark: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1))).annotate({
    description: "An installed quark's ID, for its logs; omit for Matter's own.",
  }),
  log: Schema.optionalKey(Schema.Literals(["matter", "quark", "agent"])).annotate({
    description:
      "One of the two logs, for its older pages: matter or quark with a quark, matter or agent without.",
  }),
  before: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
    description: "A page's `before`, for the lines older than it; needs `log`.",
  }),
}).check(
  Schema.makeFilter(
    ({ quark, log, before }) =>
      (before === undefined || log !== undefined) &&
      (log === undefined || log === "matter" || (log === "quark") === (quark !== undefined)),
    {
      message: "before needs log; log is matter or quark with a quark, matter or agent without one",
    },
  ),
);
const gluonsInput = Schema.Struct({
  query: Schema.optionalKey(
    Schema.String.check(Schema.isMinCodePoints(1)).check(
      Schema.isMaxCodePoints(GLUON_LIMITS.query),
    ),
  ).annotate({ description: "What to look for; omit for each quark's recent gluons." }),
  quark: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1))).annotate({
    description: `Only this quark's, by its id, up to ${GLUON_LIMITS.page}; without, a few from each.`,
  }),
});
// The topics don't depend on where Matter is; the text does, and is read per call.
const guideInput = Schema.Struct(quarkGuide({ home: "" }).inputSchema);

/** How many gluons each quark answers when every quark is searched: a
 * glance, with `more` where there are more, which one quark's search pages. */
const SEARCH_SHARE = 5;
/** One quark's answer to an agent's search of gluons: the quark once, and
 * its items, each a reference with it. */
type FoundGluons = { quark: GluonRef["quark"] } & (
  | { gluons: GluonItem[]; more: boolean }
  | { problem: Problem }
);
/** The answer as an agent's may be: past `agentResultBytes`, the quark
 * answering most gives up its last gluon, and says it has more, until it fits. */
function fitted(answer: { quarks: FoundGluons[]; off?: string[] }) {
  const size = () => Buffer.byteLength(JSON.stringify(answer));
  while (size() > QUARK_LIMITS.agentResultBytes) {
    let fullest: Extract<FoundGluons, { gluons: GluonItem[] }> | undefined;
    for (const found of answer.quarks)
      if ("gluons" in found && found.gluons.length > (fullest?.gluons.length ?? 0)) fullest = found;
    if (!fullest) break;
    fullest.gluons.pop();
    fullest.more = true;
  }
  return answer;
}

/** Each skill of `running`, a line each: its quark, its name and when to use it. */
function skillLines(running: readonly QuarkDescriptor[]): string[] {
  return running.flatMap(({ manifest }) =>
    (manifest.skills ?? []).map((skill) => `- ${manifest.id}, ${skill.name}: ${skill.description}`),
  );
}

class GluonsNone extends matterFailure<GluonsNone>()("GLUONS_NONE", {
  fields: { quark: Schema.String },
  unsent: ["quark"],
  message: "That quark isn't installed or offers no gluons.",
  agentGuidance: ({ quark }) =>
    `Leave out \`quark\` to search every quark, or name one ${MATTER_TOOLS.quarks} lists.\nNo installed quark ${quark} offers gluons.`,
}) {}
/** No quark of that ID, asked for its log. */
class UnknownQuarkForLog extends matterFailure<UnknownQuarkForLog>()("UNKNOWN_QUARK", {
  fields: { quark: Schema.String },
  unsent: ["quark"],
  message: "That quark isn't installed.",
  agentGuidance: ({ quark }) =>
    `Name one of the quarks matter_quarks lists, or none for Matter's own logs.\nNo quark ${quark} is installed.`,
}) {}
/** No quark of that ID, asked for its skill. */
class UnknownQuark extends matterFailure<UnknownQuark>()("UNKNOWN_QUARK", {
  fields: { quark: Schema.String },
  unsent: ["quark"],
  message: "That quark isn't installed.",
  agentGuidance: ({ quark }) =>
    `Name one of the quarks ${MATTER_TOOLS.quarks} lists.\nNo quark ${quark} is installed.`,
}) {}
/** `names`: the skills it has. */
class UnknownSkill extends matterFailure<UnknownSkill>()("UNKNOWN_SKILL", {
  fields: { title: Schema.String, skill: Schema.String, names: Schema.Array(Schema.String) },
  unsent: ["title", "skill", "names"],
  message: ({ title, skill }) => `${title} has no skill ${skill}.`,
  guidance: ({ names }) => (names.length ? `Its skills: ${names.join(", ")}.` : "It has none."),
}) {}

/** What a quark's skill tells agents, its body, as `matter_skill` reads it,
 * and the folder it is in: only a skill the quark's manifest names, by its
 * exact name, never a path the asker names. */
const quarkSkill = (quarks: readonly QuarkDescriptor[], quark: string, skill: string) =>
  Effect.gen(function* () {
    const installed = quarks.find((entry) => entry.manifest.id === quark);
    if (!installed) return yield* Effect.fail(new UnknownQuark({ quark }));
    const names = (installed.manifest.skills ?? []).map((entry) => entry.name);
    if (!installed.skillsFolder || !names.includes(skill))
      return yield* Effect.fail(
        new UnknownSkill({ title: installed.manifest.title, skill, names }),
      );
    const folder = join(installed.skillsFolder, skill);
    const body = skillFile(yield* readText(join(folder, "SKILL.md"))).body.trim();
    return { body, folder };
  });

/** One quark's share of a search of gluons, or why it couldn't answer. */
const searchOne = (
  { quark: { manifest, installation }, down }: { quark: QuarkDescriptor; down?: string },
  query: string | undefined,
  limit: number,
) =>
  Effect.gen(function* () {
    const named = { quark: { id: manifest.id, installation, title: manifest.title } };
    if (down)
      return {
        ...named,
        problem: {
          message: down,
          guidance: `${MATTER_TOOLS.quarks}({ quark: "${manifest.id}" }) says why.`,
        },
      };
    const gluons = yield* Gluons;
    return yield* gluons.search(manifest.id, { ...(query ? { query } : {}), limit }).pipe(
      Effect.map(
        (page): FoundGluons => ({
          ...named,
          gluons: page.items.map(({ kind, id, title }) => ({ kind, id, title })),
          more: page.more,
        }),
      ),
      // A quark's own failure is its share of the answer.
      Effect.catch((error) => Effect.succeed<FoundGluons>({ ...named, problem: problemOf(error) })),
    );
  });

/** A quark's setup needs as an agent reads them. */
const setupOf = (quark: QuarkDescriptor) =>
  quark.setup?.map((need) => {
    // Where it is met, as Set up in Matter goes there.
    const place = placeOf(need, quark.manifest);
    return {
      label: need.label,
      page: place?.title ?? need.page ?? need.setting,
      ...(place?.rowTitle ? { setting: place.rowTitle } : {}),
      ...(need.holds ? { holds: need.holds } : {}),
    };
  });

/** A quark's compact row in `matter_quarks`'s default list. */
const compact = (quark: QuarkDescriptor, offer: QuarkOffer | undefined) => {
  const { manifest, status, error } = quark;
  const setup = setupOf(quark);
  return {
    id: manifest.id,
    title: manifest.title,
    description: manifest.description,
    status,
    ...(error ? { problem: error } : {}),
    ...(setup ? { setup } : {}),
    ...offer,
    ...(manifest.skills?.length ? { skills: manifest.skills.map((skill) => skill.name) } : {}),
  };
};

/** One quark's full detail in `matter_quarks({ quark })`, with Matter's live
 * paths for building and checking quarks. */
const detailed = (home: string, quark: QuarkDescriptor, offer: QuarkOffer | undefined) => {
  const { manifest, status, error, detail, rebuild, warnings, source, contractFolder } = quark;
  const setup = setupOf(quark);
  return {
    id: manifest.id,
    title: manifest.title,
    description: manifest.description,
    version: manifest.version,
    status,
    ...(error ? { problem: error } : {}),
    ...(detail ? { detail } : {}),
    ...(rebuild?.failed ? { buildProblem: rebuild.failed } : {}),
    ...(warnings?.length ? { warnings } : {}),
    ...(setup ? { setup } : {}),
    source,
    ...offer,
    dataDir: quarkDataDir(home, manifest.id),
    ...(manifest.skills?.length ? { skills: manifest.skills.map((skill) => skill.name) } : {}),
    ...(manifest.secrets
      ? {
          secrets: manifest.secrets.map((secret) =>
            "key" in secret ? secret.key : `${secret.prefix}*`,
          ),
        }
      : {}),
    ...(manifest.contract && contractFolder
      ? { contract: { package: manifest.contract, folder: contractFolder } }
      : {}),
    paths: {
      home,
      workshop: join(home, "workshop"),
      cli: join(home, "bin", "matter-quark"),
    },
  };
};

/** A page of a log as an agent reads it: the file, its text, and `before`
 * while there is older text. A log not written yet reads empty. */
const logPage = (log: string, before?: number) =>
  Effect.map(pageOf(log, before), (page) => ({ log, ...page }));

/** Matter's tools for the quarks it has: what each is, its logs and skills,
 * its tools, and the gluons the running ones offer. */
export const quarkTools = {
  [MATTER_TOOLS.quarkGuide]: matterTool<never>()({
    description:
      "The guide to building quarks: its index of topics, or one topic. Read it before building, changing or fixing a quark or a theme.",
    input: guideInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ topic }, _request, kit) => Effect.succeed(textContent(kit.guide.read(topic))),
  }),
  [MATTER_TOOLS.quarks]: matterTool<PortFailure | UnknownQuark>()({
    description: `Installed quarks: compact list (status, problems, setup, updates, skills, failed installs), or pass \`quark\` for detail (source, data, secrets, contract, paths). An update is the person's to take in Matter: tell them, never install it.`,
    input: quarksInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ quark: asked, on }, _request, kit) =>
      Effect.gen(function* () {
        // Another computer's are read there, as its own agents read them.
        const computer = yield* computerNamed(on);
        if (computer)
          return thereResult(
            yield* askedThere(
              computer,
              MATTER_TOOLS.quarks,
              asked === undefined ? {} : { quark: asked },
            ),
          );
        const main = yield* MainRequests;
        const { quarks } = yield* publishedState;
        if (asked !== undefined) {
          const found = quarks.find((entry) => entry.manifest.id === asked);
          if (!found) return yield* Effect.fail(new UnknownQuark({ quark: asked }));
          const offer = yield* main.updateOf(found.manifest.id);
          return jsonContent(detailed(kit.home, found, offer));
        }
        // A rebuild's failure is its installed quark's `buildProblem`.
        const failedInstalls = (yield* main.installFailures)
          .filter((failure) => failure.kind !== "rebuild")
          .map(({ quark, title, kind, problem }) => ({ quark, title, kind, problem }));
        const each = yield* Effect.forEach(quarks, (quark) =>
          Effect.map(main.updateOf(quark.manifest.id), (offer) => compact(quark, offer)),
        );
        // Said only while it isn't ready, which is every ordinary day.
        const { kit: tools, workshopProblem } = yield* main.kit;
        return jsonContent({
          ...(failedInstalls.length ? { failedInstalls } : {}),
          ...(tools.status === "ready" ? {} : { kit: tools }),
          ...(workshopProblem ? { workshopProblem } : {}),
          quarks: each,
        });
      }),
  }),
  [MATTER_TOOLS.log]: matterTool<UnknownQuark>()({
    description: `Matter's logs, newest first: a quark's two (Matter's lines about it, and its own), or without one Matter's own (main's failures, and its agents'). For a failure the person handed you that ${MATTER_TOOLS.quarks}({ quark }) doesn't explain.`,
    input: logInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ quark, log, before }, _request, { home }) =>
      Effect.gen(function* () {
        if (quark === undefined) {
          if (log !== undefined)
            return jsonContent({
              [log]: yield* logPage(
                log === "agent" ? agentLogFile(home) : matterLogFile(home),
                before,
              ),
            });
          const [matter, agent] = yield* Effect.all(
            [logPage(matterLogFile(home)), logPage(agentLogFile(home))],
            { concurrency: 2 },
          );
          return jsonContent({ matter, agent });
        }
        // Only an installed quark's log, by its exact ID: never a path an agent names.
        const { quarks } = yield* publishedState;
        if (!quarks.some((entry) => entry.manifest.id === quark))
          return yield* Effect.fail(new UnknownQuarkForLog({ quark }));
        if (log !== undefined)
          return jsonContent({
            [log]: yield* logPage(
              log === "quark" ? quarkOwnLog(home, quark) : logFile(home, quark),
              before,
            ),
          });
        const [matter, own] = yield* Effect.all(
          [logPage(logFile(home, quark)), logPage(quarkOwnLog(home, quark))],
          { concurrency: 2 },
        );
        return jsonContent({ matter, quark: own });
      }),
  }),
  [MATTER_TOOLS.quarkOperations]: matterTool<CodedFailure | QuarksStarting | PortFailure>()({
    description: `A running quark's operations, where this session hasn't listed its tools; call one with ${MATTER_TOOLS.quarkCall}.`,
    input: quarkOperationsInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ on, ...asked }, { quarks }) =>
      Effect.gen(function* () {
        const computer = yield* computerNamed(on);
        if (computer)
          return thereResult(yield* askedThere(computer, MATTER_TOOLS.quarkOperations, asked));
        const { quark, operation } = asked;
        return operation === undefined
          ? yield* Effect.map(quarks.list(quark), (operations) =>
              jsonContent({
                schema: "Give operation for one's input schema.",
                operations: operations.map(({ name, description }) => ({ name, description })),
              }),
            )
          : yield* Effect.map(quarks.one(quark, operation), (one) =>
              jsonContent({ operations: [one] }),
            );
      }),
  }),
  [MATTER_TOOLS.quarkCall]: matterTool<PortFailure>()({
    description:
      "Call a quark's operation as its own tool would be, for a quark whose tools this session hasn't listed: its name apart from the quark's (`wait_for` of `matter_<id>_wait_for`).",
    input: quarkCallInput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    // The operation's own answer, unchanged: its result or its failure;
    // there, a task of this computer's where it goes on as one of that one's.
    run: ({ on, quark, operation, input = {} }, { quarks, caller }) =>
      Effect.gen(function* () {
        const computer = yield* computerNamed(on);
        if (computer) return yield* quarkCallThere(computer, { quark, operation, input }, caller);
        return yield* quarks.call(quark, operation, input);
      }),
  }),
  [MATTER_TOOLS.skill]: matterTool<
    UnknownQuark | UnknownSkill | FileUnreadable | PersonalSkillUnavailable
  >()({
    description:
      "Read a matching skill with quark and skill, or in Matter pass personal alone with the folder name when you can't open its file. Omit all fields to list skills.",
    input: skillInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ personal, quark, skill }, { caller, ownOnly }) =>
      Effect.gen(function* () {
        if (personal !== undefined) {
          if (caller.kind !== "agent") return yield* new PersonalSkillUnavailable();
          return textContent(yield* AgentSkillsRoot.use((root) => personalSkill(root, personal)));
        }
        const { quarks } = yield* publishedState;
        // A session's instructions list some of the skills as it began: these are all of now's.
        if (quark === undefined || skill === undefined) {
          const skills = skillLines(quarks.filter((entry) => entry.status === "ready"));
          const listed = skills.length
            ? `The skills, by quark and name:\n${skills.join("\n")}`
            : "No running quark has a skill.";
          if (caller.kind !== "agent") return textContent(listed);
          const names = yield* AgentSkillsRoot.use(personalSkillNames).pipe(
            Effect.map((names) =>
              names.length ? `\nPersonal skills (personal): ${JSON.stringify(names)}` : "",
            ),
            Effect.catch(() => Effect.succeed("\nPersonal skills couldn't be listed.")),
          );
          return textContent(listed + names);
        }
        const { body: own, folder } = yield* quarkSkill(quarks, quark, skill);
        const body = ownOnly ? skillByQuarkCall(quark, own) : own;
        // Files beside SKILL.md are the skill's too; say where, once there are any.
        const files = (yield* listFolder(folder)).filter((name) => name !== "SKILL.md");
        return textContent(files.length ? `${body}\n\nIts files are in ${folder}.` : body);
      }),
  }),
  [MATTER_TOOLS.gluons]: matterTool<GluonsNone>()({
    description: `Find gluons, the live items quarks offer, by a query or the newest, in every quark or one. Run one search at a time; read an item with its own quark's tools, by its id.`,
    input: gluonsInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ query, quark }) =>
      Effect.gen(function* () {
        const { quarks } = yield* publishedState;
        const { on, off } = gluonSearchReach(
          quarks,
          (each) => quark === undefined || each.manifest.id === quark,
        );
        if (quark !== undefined && !on.length && !off.length)
          return yield* Effect.fail(new GluonsNone({ quark }));
        // One quark alone may answer a whole page; across all, each a share of the answer.
        const limit = quark === undefined ? SEARCH_SHARE : GLUON_LIMITS.page;
        const answers = yield* Effect.forEach(on, (each) => searchOne(each, query, limit), {
          concurrency: "unbounded",
        });
        const found = fitted({
          quarks: answers,
          ...(off.length ? { off: off.map((each) => each.manifest.id) } : {}),
        });
        // What the tool answers, plain data: it stringifies.
        // @effect-diagnostics-next-line globalJsonInEffect:off
        return textContent(JSON.stringify(found));
      }),
  }),
};
