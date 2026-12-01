import { expect, test } from "vitest";
import { commandRunning } from "../src/agent/sign-in-command.ts";

test("the command that runs an engine's binary names it by its full path, quoted as that platform's shell needs", () => {
  expect(commandRunning("/home/sam/.matter/engines/pi/1.5.0/pi/pi", "linux-arm64")).toEqual({
    language: "sh",
    code: "/home/sam/.matter/engines/pi/1.5.0/pi/pi",
  });
  expect(
    commandRunning(
      "/Users/sam/Library/Application Support/Matter/engines/pi/1.5.0/pi/pi",
      "darwin-arm64",
    ),
  ).toEqual({
    language: "sh",
    code: "'/Users/sam/Library/Application Support/Matter/engines/pi/1.5.0/pi/pi'",
  });
  expect(commandRunning("/home/o'neil/pi", "linux-x64").code).toBe("'/home/o'\\''neil/pi'");
  expect(commandRunning("C:\\Users\\sam\\Matter\\engines\\pi\\1.5.0\\pi.exe", "win32-x64")).toEqual(
    {
      language: "powershell",
      code: "C:\\Users\\sam\\Matter\\engines\\pi\\1.5.0\\pi.exe",
    },
  );
  expect(commandRunning("C:\\Users\\Sam O'Neil\\Matter\\pi.exe", "win32-arm64").code).toBe(
    "& 'C:\\Users\\Sam O''Neil\\Matter\\pi.exe'",
  );
});
