import { describe, expect, it } from "vitest";
import { BUILDS, offer, systemOf, uploadedOf } from "../site/platform.ts";
import { PLATFORMS } from "../src/platforms.ts";

const desktop = (userAgent: string, platform?: string) => ({ userAgent, platform, touch: false });

describe("the page's download section", () => {
  it("offers first the system the visitor's browser runs on", () => {
    expect(
      systemOf(
        desktop("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", "macOS"),
      ),
    ).toBe("macos");
    expect(systemOf(desktop("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Windows"))).toBe(
      "windows",
    );
    expect(systemOf(desktop("Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/131.0"))).toBe(
      "linux",
    );
  });

  it("recognises Android and offers none first on iOS, including an iPad that says it is a Mac", () => {
    expect(systemOf(desktop("Mozilla/5.0", "Android"))).toBe("android");
    expect(systemOf(desktop("Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari/537.36"))).toBe(
      "android",
    );
    expect(systemOf(desktop("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"))).toBe(
      undefined,
    );
    expect(
      systemOf({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", touch: true }),
    ).toBe(undefined);
  });

  it("lists a build for every machine Matter runs on, named by its chip and its files, Linux's .deb first", () => {
    expect(
      BUILDS.map(({ system, chip, downloads }) =>
        [system, chip, ...downloads.map(({ file, key }) => `${file}@${key}`)]
          .filter(Boolean)
          .join(" "),
      ),
    ).toEqual([
      "macos Apple silicon Matter-macos-arm64.dmg@darwin-arm64",
      "macos Intel Matter-macos-x64.dmg@darwin-x64",
      "linux Arm Matter-linux-arm64.deb@linux-arm64 Matter-linux-arm64.tar.gz@linux-arm64.tar.gz",
      "linux x64 Matter-linux-x64.deb@linux-x64 Matter-linux-x64.tar.gz@linux-x64.tar.gz",
      "windows Arm Matter-windows-arm64.exe@win32-arm64",
      "windows x64 Matter-windows-x64.exe@win32-x64",
      "android Matter-android.apk@android",
    ]);
  });

  it("offers the build for the chip the browser names, else the one most of its system's machines have", () => {
    const main = (system: Parameters<typeof offer>[1], architecture?: string) =>
      offer(PLATFORMS, system, architecture).main?.platform;
    expect(main("windows", "arm")).toBe("win32-arm64");
    expect(main("macos", "x86")).toBe("darwin-x64");
    expect(main("macos")).toBe("darwin-arm64");
    expect(main("linux")).toBe("linux-x64");
    expect(main(undefined)).toBe(undefined);
  });

  it("offers only the builds uploaded, the visitor's system first, and none as theirs when it isn't one", () => {
    const { main, systems } = offer(["darwin-x64", "win32-x64"], "windows", "arm");
    expect(main).toBe(undefined);
    expect(
      systems.map(({ system, builds }) => [system, builds.map((build) => build.chip)]),
    ).toEqual([
      ["windows", ["x64"]],
      ["macos", ["Intel"]],
    ]);
  });

  it("offers the same APK to Android visitors on either chip, only once uploaded", () => {
    const uploaded = ["darwin-arm64", "android"];
    for (const architecture of ["arm", "x86", undefined]) {
      const { main, systems } = offer(uploaded, "android", architecture);
      expect(main?.downloads).toEqual([
        { extension: "apk", file: "Matter-android.apk", key: "android" },
      ]);
      expect(systems.map(({ system }) => system)).toEqual(["android", "macos"]);
    }
    expect(offer(["darwin-arm64"], "android").main).toBeUndefined();
  });

  it("offers a Linux build by its .deb, with its tarball only where that is up too", () => {
    const { systems } = offer(["linux-x64", "linux-arm64", "linux-arm64.tar.gz"], "linux");
    expect(
      systems[0]?.builds.map(({ chip, others }) => [chip, others.map((other) => other.file)]),
    ).toEqual([
      ["Arm", ["Matter-linux-arm64.tar.gz"]],
      ["x64", []],
    ]);
    expect(offer(["linux-x64.tar.gz"], "linux").systems).toEqual([]);
  });

  it("reads which files are uploaded only from a list of the page's keys", () => {
    expect(
      uploadedOf([
        "win32-x64",
        "notes.txt",
        3,
        "darwin-arm64",
        "linux-x64.tar.gz",
        "win32-x64.zip",
      ]),
    ).toEqual(["darwin-arm64", "linux-x64.tar.gz", "win32-x64"]);
    expect(uploadedOf("<!doctype html>")).toEqual([]);
  });
});
