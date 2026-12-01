import { isCodedFailure, matterFailures } from "../sdk/coded-error.ts";

/** The most a secret's value may be: the store keeps the same rule. */
export const SECRET_VALUE_MAX_BYTES = 65_536;

/** Every way a secret request fails, and what its caller does next. A
 * failure crosses between processes as its code alone, so neither a path
 * nor a transport detail leaves main. */
const SECRET_FAILURES = {
  SECRET_INSTALLATION_REMOVED: {
    message: "This quark was removed.",
    guidance: "Open the current quark.",
    agentGuidance: "Use the newly installed quark; the removed installation cannot access secrets.",
  },
  SECRET_UNDECLARED: {
    message: "This quark doesn't declare that secret.",
    guidance: "Ask your agent to add it to the quark.",
    agentGuidance:
      "Declare its key in quark.json's secrets, with a title and description, then install the quark again.",
  },
  SECRET_INVALID_REQUEST: {
    message: "Matter couldn't read that request about a secret.",
    guidance: "Ask your agent to check the request.",
    agentGuidance:
      "A secret's key is up to 128 letters, digits and . _ : -, starting with a letter or digit, and its value is text of at most 64 KB.",
  },
  SECRET_STORE_UNAVAILABLE: {
    message: "Secret storage is unavailable",
    guidance: "Try again in a moment; if it keeps failing, restart Matter.",
  },
  SECRET_STORE_FAILED: {
    message: "Secret storage request failed",
    guidance: "Try again; if it keeps failing, set the secret again in Settings.",
  },
  SECRET_REQUEST_CANCELLED: {
    message: "Secret storage request was cancelled",
    guidance: "Call again if it's still needed.",
  },
  SECRET_REQUEST_TIMEOUT: {
    message: "Secret storage request timed out",
    guidance: "Try again.",
  },
} as const;
type SecretFailureCode = keyof typeof SECRET_FAILURES;

/** A class a code, each with the table's words. */
const secretFailures = matterFailures(
  Object.keys(SECRET_FAILURES) as SecretFailureCode[],
  {},
  (code) => SECRET_FAILURES[code],
);
export const secretFailure = <Code extends SecretFailureCode>(code: Code) =>
  new secretFailures[code]({});

const isSecretFailureCode = (code: unknown): code is SecretFailureCode =>
  typeof code === "string" && Object.hasOwn(SECRET_FAILURES, code);

/** The code a secret failure crosses to the quark as: its own when it is a
 * secret failure, `SECRET_STORE_FAILED` for anything else. */
export const secretFailureCode = (error: unknown): SecretFailureCode =>
  isCodedFailure(error) && isSecretFailureCode(error.code) ? error.code : "SECRET_STORE_FAILED";
