// What a quark's backend (`src/`, and every file it imports, outside its
// tests) may not do with time and runtimes, as `matter-quark check` and the
// build refuse it: its own schedule, a timer, or an Effect run outside
// Matter's runtime. Each finding is read from the syntax alone, by name: a
// module imported (`effect/Schedule`, `node:timers`), a global's name called
// (`setTimeout`), a member of an Effect module or a runtime
// (`Effect.runPromise`, `.runPromise`). So it guards against the ordinary
// mistake, and is no wall: a name passed around (`const later = setTimeout`)
// isn't followed. A sleep is allowed: a debounce, a delay or a bounded wait
// reads as a poll loop's pace does, and syntax can't tell them apart.
import {
  isCallExpression,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isNamespaceImport,
  isPropertyAccessExpression,
  isStringLiteral,
  type Node,
  type SourceFile,
} from "typescript/unstable/ast";

/** One thing the rule refuses, where it is, in the author's words. */
export interface BackendFinding {
  readonly node: Node;
  readonly code: number;
  readonly text: string;
}

const PACE =
  "pace a check with Poller.every, which Matter paces and pauses while none of the quark's windows shows";

const SCHEDULE_REFUSAL = `A quark's backend doesn't schedule its own work: ${PACE}.`;
const TIMER_REFUSAL = (name: string) =>
  `${name} runs outside every scope, so nothing ends it with its call or the quark: wait in an Effect on the Clock, in the scope the work belongs to, and ${PACE}.`;
const RUN_REFUSAL = (name: string) =>
  `${name} runs an Effect outside Matter's runtime, where its quark's scope and services don't reach: return the Effect from the handler or start, or fork it: in start with Effect.forkScoped, from a handler, for work that outlives its call, with Quark.background.`;
const NODE_TIMERS_REFUSAL = (module: string) =>
  `${module} starts timers outside every scope, so nothing ends them with their call or the quark: wait in an Effect on the Clock (Effect.sleep), in the scope the work belongs to, and ${PACE}.`;

/** Node's own timers, which a backend imports. */
const NODE_TIMERS = new Set(["node:timers", "node:timers/promises", "timers", "timers/promises"]);

/** Globals that start a timer. */
const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate"]);
/** What runs an Effect outside the runtime it was given, on `Effect` or a runtime. */
const RUNS = new Set([
  "runPromise",
  "runPromiseExit",
  "runSync",
  "runSyncExit",
  "runFork",
  "runCallback",
  // With a context of their own: still outside the quark's.
  "runPromiseWith",
  "runPromiseExitWith",
  "runSyncWith",
  "runSyncExitWith",
  "runForkWith",
  "runCallbackWith",
]);
/** The global objects a timer is also reached through. */
const GLOBALS = new Set(["globalThis", "window", "self"]);

/** Whether `path`, relative to the quark's folder with `/` between folders,
 * is its backend's own code: `src/`, and not a test. A file elsewhere that
 * the backend imports is its code too (`type-check.ts`). */
export const isBackendSource = (path: string) => path.startsWith("src/") && !isTestSource(path);

/** Whether `path`, as `isBackendSource` reads one, is one of the quark's tests. */
export const isTestSource = (path: string) =>
  /\.test\.tsx?$/.test(path) || path.startsWith("test/") || path.includes("/test/");

/** What `file`, a quark's backend source, does that the rule refuses. */
export function backendFindings(file: SourceFile): BackendFinding[] {
  const found: BackendFinding[] = [];
  /** The names `effect/Effect` is bound to here, and its members imported by name. */
  const effectNamespaces = new Set<string>();
  const imported = new Map<string, string>();
  for (const statement of file.statements) {
    if (!isImportDeclaration(statement) || !isStringLiteral(statement.moduleSpecifier)) continue;
    const from = statement.moduleSpecifier.text;
    if (from === "effect/Schedule") {
      found.push({ node: statement.moduleSpecifier, code: 90004, text: SCHEDULE_REFUSAL });
      continue;
    }
    if (NODE_TIMERS.has(from)) {
      found.push({ node: statement.moduleSpecifier, code: 90005, text: NODE_TIMERS_REFUSAL(from) });
      continue;
    }
    if (from !== "effect/Effect") continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && isNamespaceImport(bindings)) effectNamespaces.add(bindings.name.text);
    if (bindings && isNamedImports(bindings))
      for (const element of bindings.elements)
        imported.set(element.name.text, (element.propertyName ?? element.name).text);
  }
  const inspect = (node: Node): undefined => {
    // `setTimeout(…)`, or `globalThis.setTimeout(…)`.
    if (isCallExpression(node)) {
      const callee = node.expression;
      const name = isIdentifier(callee)
        ? callee.text
        : isPropertyAccessExpression(callee) &&
            isIdentifier(callee.expression) &&
            GLOBALS.has(callee.expression.text)
          ? callee.name.text
          : undefined;
      if (name && TIMERS.has(name))
        found.push({ node: callee, code: 90005, text: TIMER_REFUSAL(name) });
    }
    if (isPropertyAccessExpression(node)) {
      const member = node.name.text;
      const onEffect = isIdentifier(node.expression) && effectNamespaces.has(node.expression.text);
      // `Effect.runPromise`, and a runtime's `runtime.runPromise`.
      if (RUNS.has(member))
        found.push({
          node,
          code: 90007,
          text: RUN_REFUSAL(onEffect ? `Effect.${member}` : member),
        });
    }
    // `runPromise` imported by name from effect/Effect, where used.
    if (isIdentifier(node) && !isPropertyAccessExpression(node.parent)) {
      const original = imported.get(node.text);
      if (original && RUNS.has(original))
        found.push({ node, code: 90007, text: RUN_REFUSAL(`Effect.${original}`) });
    }
    node.forEachChild(inspect);
  };
  for (const statement of file.statements) if (!isImportDeclaration(statement)) inspect(statement);
  return found;
}
