import { expect, test } from "vitest";
import { toolName } from "../src/sdk/tool-names.ts";

test.each([
  ["browser", "waitFor", "matter_browser_wait_for"],
  ["projects", "createProject", "matter_projects_create_project"],
  ["threads", "startThread", "matter_threads_start_thread"],
  ["agents", "messageMain", "matter_agents_message_main"],
  ["browser", "readURL2", "matter_browser_read_u_r_l2"],
])("%s's %s keeps its lowercase wire name", (quark, member, name) => {
  expect(toolName(quark, member)).toBe(name);
});

test("members round-trip without collisions, including adjacent capitals and digits", () => {
  const members = ["read", "readUrl", "readURL", "read2Url", "readUrl2", "aZ0Z", "a0z"];
  const names = members.map((member) => toolName("probe", member));
  expect(new Set(names).size).toBe(members.length);
  for (const [index, name] of names.entries()) {
    // Only a proof of the encoding: production dispatch reads manifest identity.
    const encoded = name.slice("matter_probe_".length);
    expect(encoded.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())).toBe(
      members[index],
    );
  }
});
