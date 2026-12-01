import { vi } from "vitest";

/** Each commit's count of components that rendered, as React's own DevTools
 * reads it: one mounted, or one whose render ran (`PerformedWork`), where a
 * subtree React left as it was isn't walked. Hooked before React loads. */
const commits = vi.hoisted(() => {
  type Fiber = {
    type?: { name?: string; displayName?: string };
    tag: number;
    flags: number;
    alternate: Fiber | null;
    child: Fiber | null;
    sibling: Fiber | null;
  };
  const PERFORMED_WORK = 1;
  // Function, class, forwardRef and simple memo components; a memo with its
  // own comparison renders as the function component under it.
  const COMPONENTS = new Set([0, 1, 11, 15]);
  const rendered = (root: Fiber) => {
    const count = { total: 0, bar: 0, composer: 0, rows: 0, names: {} as Record<string, number> };
    const stack: Fiber[] = [root];
    for (let fiber = stack.pop(); fiber; fiber = stack.pop()) {
      const before = fiber.alternate;
      if (COMPONENTS.has(fiber.tag) && (!before || fiber.flags & PERFORMED_WORK)) {
        count.total++;
        const name = fiber.type?.displayName ?? fiber.type?.name;
        if (name) count.names[name] = (count.names[name] ?? 0) + 1;
        if (["AgentPicker", "Usage", "Choice"].includes(name ?? "")) count.bar++;
        if (name === "ConversationComposer") count.composer++;
        if (
          ["AgentOutput", "UserMessage", "MatterMessage", "QuarkMessage", "AgentMessage"].includes(
            name ?? "",
          )
        )
          count.rows++;
      }
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.child && fiber.child !== before?.child) stack.push(fiber.child);
    }
    return count;
  };
  const counts: ReturnType<typeof rendered>[] = [];
  (globalThis as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    isDisabled: false,
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    checkDCE: () => {},
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
    onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
      counts.push(rendered(root.current));
    },
  };
  return counts;
});

export { commits };
