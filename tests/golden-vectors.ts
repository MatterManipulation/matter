// Golden vectors, committed as literals: a key pair made for these tests
// alone, which no loader trusts, and a latest.json signed with it, with
// unknown fields nested in it. A change to how a manifest is signed or read
// (canonical JSON, the "matter latest.json\\n" prefix, the signatures map)
// fails these, as every shipped loader would refuse what it signs.

/** The test key's ID. */
export const GOLDEN_ID = "golden-1";
/** Its public half, as the trusted list holds a key. */
export const GOLDEN_PUBLIC = "axlX28eDozsW2UZYAI5jG2jiYyetvhpAJdtNI3Ta0Pg";
/** Its private half, made for these tests only and trusted by no loader. */
export const GOLDEN_PRIVATE =
  "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIC3JTbnQmbwW2Kn8QekCpfzuWI/+/GE1enzzDCFYU6dM\n-----END PRIVATE KEY-----\n";
/** latest.json as `pnpm release` writes it, signed by the test key. */
export const GOLDEN_LATEST =
  '{\n  "version": "2026.11.29.18",\n  "platform": "darwin-arm64",\n  "electron": 43,\n  "minLoader": 1,\n  "homeFormat": 8,\n  "minHomeFormat": 7,\n  "archive": {\n    "url": "https://mattermanipulation.com/updates/darwin-arm64/Matter-2026.11.29.18.tar.gz",\n    "size": 123456789,\n    "sha256": "8f14e45fceea167a5a36dedd4bea2543c6f3d8a4e0f5c3b2a1908f7e6d5c4b3a"\n  },\n  "app": {\n    "url": "https://mattermanipulation.com/updates/darwin-arm64/Matter-2026.11.29.18.dmg",\n    "size": 98765432,\n    "sha256": "1c2b3a4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809"\n  },\n  "later": {\n    "channel": "alpha",\n    "steps": [\n      {\n        "from": 7,\n        "to": 8,\n        "note": "ü ✓"\n      }\n    ],\n    "nested": {\n      "deep": [\n        1,\n        [\n          2,\n          {\n            "three": null\n          }\n        ]\n      ]\n    }\n  },\n  "signatures": {\n    "golden-1": "ljYxZXPmiUMzZ4Pjj0+6jf/BhD/ZBhCb8AX01rexJqTySqnu5is1GKrVx1y/7tVaYF1MP2SwUuE7k531xCioCw=="\n  }\n}\n';
