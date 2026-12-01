import { expect, test } from "vitest";
import { sizeWords } from "../src/renderer/FileSheet.tsx";

test("a size reads as a person writes it", () => {
  expect(sizeWords(1)).toBe("1 byte");
  expect(sizeWords(143)).toBe("143 bytes");
  expect(sizeWords(1_234)).toBe("1.2 kB");
  expect(sizeWords(3_400_000)).toBe("3.4 MB");
  expect(sizeWords(5_000_000_000)).toBe("5 GB");
});
