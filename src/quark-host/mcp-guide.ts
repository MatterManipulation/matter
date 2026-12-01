import * as Schema from "effect/Schema";

/**
 * A guide an agent reads through one tool, a topic at a time. The topics'
 * names make both the tool's input and the index it prints, so the two
 * can't disagree.
 */
export function defineGuide<const Topic extends string>(
  tool: string,
  /** What the guide is, the index's first line. */
  what: string,
  topics: Record<Topic, { when: string; text: string }>,
) {
  const every = Object.keys(topics) as Topic[];
  // Built on each read, from the topics as they are then.
  const index = () =>
    [
      `${what} Read a topic with ${tool}({topic:"<name>"}):`,
      ...every.map((name) => `- ${name}: ${topics[name].when}`),
    ].join("\n");
  const topic = Schema.optionalKey(Schema.Literals(every)).annotate({
    description: "A topic from the index; omit for the index.",
  });
  return {
    tool,
    topics,
    inputSchema: { topic },
    /** The index of topics, each with when to read it; a topic on its own,
     * as the index sent the agent there. */
    read: (name?: Topic): string =>
      name === undefined ? `${index()}\n` : `${topics[name].text.trim()}\n`,
  };
}
