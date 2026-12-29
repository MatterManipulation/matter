import { expect, onTestFinished, test } from "vitest";
import { addressOf } from "../src/quark-host/agent-address-format.ts";
import { MATTER_AGENT, outsideCaller, quarkCaller } from "../src/quark-host/callers.ts";
import { fixture } from "./fixture.ts";
import { loadInstalledQuarks } from "./home.ts";
import { testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

test("the receiving installation owns a direct or relayed agent, not a colliding key", async () => {
  const root = await tempFolder("own-agent");
  await fixture(root, {
    id: "relay",
    dependency: { quark: "owner", service: "owner.workspace" },
    operationMember: "askAuthority",
  });
  const { home } = await fixture(root, { id: "owner", operationMember: "authorityHere" });
  const installed = await loadInstalledQuarks(home);
  const installationOf = (id: string) => {
    const quark = installed.find((quark) => quark.manifest.id === id);
    if (!quark) throw new Error(`No fixture ${id}`);
    return quark.installation;
  };
  const owner = { installation: installationOf("owner"), key: "shared" };
  const foreign = { installation: installationOf("relay"), key: "shared" };
  const record = "a".repeat(32);
  const host = testHost(installed, home, {
    describeAgent: async ({ installation }) => ({
      record,
      quark: {
        id: installation === owner.installation ? "owner" : "relay",
        title: "Fixture agent",
      },
      name: "Shared",
    }),
  });
  onTestFinished(() => host.dispose());
  await host.start();
  const call = async (quark: string, caller: Parameters<typeof host.runTool>[5]) => {
    const result = await host.runTool(
      quark,
      `matter_${quark}_get`,
      {},
      undefined,
      undefined,
      caller,
    );
    const text = result.content.find((part) => part.type === "text")?.text;
    return JSON.parse(text ?? "null");
  };
  const own = await call("owner", quarkCaller(owner, record));
  // All a quark hears of an agent, by the keys it arrived with: no
  // installation and no key but its own.
  const heard = ["access", "id", "kind", "name", "quark"];
  expect(own).toEqual({
    heard,
    ownAgent: "shared",
    caller: "agent",
    agent: {
      id: addressOf({ kind: "quark", ...owner, record }),
      kind: "quark",
      quark: { id: "owner", title: "Fixture agent" },
      name: "Shared",
      access: "asks",
    },
  });
  const other = await call("owner", quarkCaller(foreign, record));
  expect(other).toEqual({
    heard,
    ownAgent: null,
    caller: "agent",
    agent: {
      id: addressOf({ kind: "quark", ...foreign, record }),
      kind: "quark",
      quark: { id: "relay", title: "Fixture agent" },
      name: "Shared",
      access: "asks",
    },
  });
  // An agent made again under the key has another record: the life that called
  // is gone, and no quark hears the new one named as the caller.
  await expect(call("owner", quarkCaller(owner, "b".repeat(32)))).rejects.toMatchObject({
    code: "AGENT_GONE",
  });
  const relayed = await call("relay", quarkCaller(owner, record));
  expect(relayed).toMatchObject({ ownAgent: "shared", caller: "quark" });
  expect(relayed.agent).toEqual(own.agent);
  expect(await call("owner", MATTER_AGENT)).toMatchObject({
    ownAgent: null,
    caller: "agent",
    agent: { kind: "matter", id: addressOf({ kind: "matter" }) },
  });
  expect(await call("owner", outsideCaller("client", "Outside"))).toMatchObject({
    ownAgent: null,
    caller: "agent",
    agent: { kind: "outside", session: "client", name: "Outside" },
  });
  expect(
    await callNow(host, "owner", { service: "owner.workspace", member: "callAuthority" }),
  ).toEqual({ ownAgent: null, caller: "window", agent: null, heard: [] });
});
