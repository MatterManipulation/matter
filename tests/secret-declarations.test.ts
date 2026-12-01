import { expect, onTestFinished, test } from "vitest";
import type { JsonValue } from "../src/sdk/json.ts";
import { fixture } from "./fixture.ts";
import { testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

test("a running quark asking for a secret it doesn't declare is refused, coded, before the store", async () => {
  const { home, installed } = await fixture(await tempFolder("undeclared-secret"));
  const asked: string[] = [];
  const host = testHost(installed, home, {
    async secrets(_identity, request) {
      asked.push(request.key);
      return request.action === "get" ? null : undefined;
    },
  });
  onTestFinished(() => host.dispose());
  await host.start();
  const secret = (member: string, input: JsonValue) =>
    callNow(host, "fixture", { service: "fixture.workspace", member, input });
  // Its quark.json declares database, token, and every key starting postgres:.
  await expect(secret("getSecret", { key: "token" })).resolves.toBeNull();
  await expect(secret("getSecret", { key: "postgres:main" })).resolves.toBeNull();
  await expect(secret("setSecret", { key: "undeclared", value: "v" })).rejects.toMatchObject({
    code: "SECRET_UNDECLARED",
  });
  await expect(secret("getSecret", { key: "undeclared" })).rejects.toMatchObject({
    code: "SECRET_UNDECLARED",
  });
  await expect(secret("getSecret", { key: "main:postgres:" })).rejects.toMatchObject({
    code: "SECRET_UNDECLARED",
  });
  expect(asked).toEqual(["token", "postgres:main"]);
});
