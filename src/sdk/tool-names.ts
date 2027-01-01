/** What Matter names a quark's tools, in a module of their own, which a
 * card's app and Matter's page take without the MCP SDK. */

/** The service a quark's tools are served on, `<id>.agent`: Matter's, so no
 * quark names it, and no service of a quark may take its name. */
export const TOOLS_SERVICE = "agent";

/** What every tool of a quark's is named from: `matter_<id>_`. IDs hold no
 * `_`, so no two quarks' prefixes overlap and their tools can't share a name. */
export const toolPrefix = (quark: string) => `matter_${quark}_`;

/** A member's wire name. Each capital becomes an underscore and its lowercase
 * letter; digits stay. This is one-to-one because members have no underscores.
 * Dispatch reads the member from the manifest, never by reversing this name. */
export const toolName = (quark: string, member: string) =>
  `${toolPrefix(quark)}${member.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`;

/** An operation as an agent names it apart from its quark: what follows the
 * quark's prefix in its tool's name (`wait_for` of `matter_browser_wait_for`).
 * The member (`waitFor`) is the author's name, in code alone. */
export const operationName = (quark: string, tool: string) => tool.slice(toolPrefix(quark).length);
/** The tool that name means, back again: how the endpoint finds the tool an
 * agent calls by it, and Matter's page the tool such a call was of. */
export const operationTool = (quark: string, named: string) => `${toolPrefix(quark)}${named}`;

/** Registration metadata carried by an operation. */
export const PERMISSION_META = "matter/permission";
export const TIMEOUT_META = "matter/timeoutMs";

/** The endpoint's exact tool identity, carried in its parameter schema for
 * clients such as Pi that rename tools but preserve their schemas. */
export const TOOL_NAME_META = "x-matter-tool";

/** Requests exact-name annotations in MCP listings, without changing access. */
export const TOOL_NAME_HEADER = { name: "x-matter-tool-identity", value: "1" } as const;

/** A random word of the client's own, which the endpoint says back as the last
 * line of its instructions; anything of another form is ignored. Pi keeps the
 * instructions with each tool and puts only their first line in its prompt, so
 * Pi's gate knows Matter's tools by a word no other server has heard. A word
 * about the client, never a grant. */
export const ECHO_HEADER = { name: "x-matter-echo", word: /^[a-f0-9]{32}$/ } as const;

/** Says the engine behind the requests lists Matter's tools again once they
 * move, as every engine Matter ships does: an install's answer then says a
 * new quark's tools are listed from the next turn. A word about the client,
 * never a grant. */
export const TOOLS_FOLLOW_HEADER = { name: "x-matter-tools-follow", value: "1" } as const;

/** Says the engine behind the requests keeps only the tools that fit a budget
 * of its own and drops the rest unsaid, as Antigravity does: its listing has
 * Matter's own tools alone, which fit (`tests/mcp-budget.test.ts`), and a
 * quark's are reached by matter_quark_operations and matter_quark_call. A word
 * about the client, never a grant: a quark's tool called by name still runs. */
export const OWN_TOOLS_HEADER = { name: "x-matter-own-tools", value: "1" } as const;

/** Says the engine behind the requests cuts a server's instructions or says
 * them again with every tool, as Codex, Pi and Antigravity do: it gets one
 * line (`MATTER_BRIEF`), and Matter tells its agent the whole once, before its
 * first prompt (`EngineDriver.hearsBrief`). A word about the client, never a
 * grant. */
export const BRIEF_HEADER = { name: "x-matter-brief", value: "1" } as const;
