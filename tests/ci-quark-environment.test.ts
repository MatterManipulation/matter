import { delimiter, join } from "node:path";
import { expect, test } from "vitest";
import { anonymousGitEnvironment, quarkEnvironment } from "../scripts/ci/quark-environment.ts";

test("anonymous git clones strip ambient auth and disable prompts", () => {
  const env = anonymousGitEnvironment({
    PATH: "/usr/bin",
    GIT_ASKPASS: "/bin/askpass",
    SSH_ASKPASS: "/bin/ssh-askpass",
    GIT_CONFIG_PARAMETERS: "'credential.helper=store'",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic secret",
  });
  expect(env).toEqual({
    PATH: "/usr/bin",
    GIT_TERMINAL_PROMPT: "0",
  });
});

test("a quark runs on the check's home, with its kit's tools first", () => {
  expect(
    quarkEnvironment(
      { PATH: "/usr/bin" },
      { home: "/tmp/home", kitTools: "/tmp/home/kit/x/bin", npmCache: "/cache/npm" },
    ),
  ).toMatchObject({
    MATTER_HOME: "/tmp/home",
    PATH: [join("/tmp/home", "bin"), "/tmp/home/kit/x/bin", "/usr/bin"].join(delimiter),
    npm_config_cache: "/cache/npm",
  });
});
