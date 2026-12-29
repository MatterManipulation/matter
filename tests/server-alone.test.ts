import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { serverAloneStart } from "../scripts/server-alone.ts";
import { serverStartSchema } from "../src/contract/server.ts";

test("the start values a script gives the server's program alone are ones its schema reads", () => {
  const values = serverAloneStart({
    home: "/home/someone/.matter",
    root: "/opt/Matter/resources/app",
    node: "/opt/Matter/matter",
    version: "2026.11.30.00",
  });
  const sent = JSON.parse(JSON.stringify(values));
  expect(Schema.decodeUnknownSync(serverStartSchema)(sent)).toEqual(values);
  expect(values.shell).toBe(false);
});
