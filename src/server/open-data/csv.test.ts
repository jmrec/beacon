import { expect, it } from "vitest";
import { toCsv } from "./csv.ts";

it("quotes commas, quotes and line breaks, and ends rows with CRLF", () => {
  expect(
    toCsv(
      ["a", "b"],
      [
        ['x, "y"', "line\nbreak"],
        [1, null],
      ],
    ),
  ).toBe('\uFEFFa,b\r\n"x, ""y""","line\nbreak"\r\n1,\r\n');
});

it("defuses text a spreadsheet would run, but not negative numbers", () => {
  const csv = toCsv(["v"], [["=1+1"], ["+1"], ["-1"], ["@a"], ["\tx"], [-5]]);
  expect(csv).toBe(
    "\uFEFFv\r\n'=1+1\r\n'+1\r\n'-1\r\n'@a\r\n\"'\tx\"\r\n-5\r\n".replace(
      '"\'\tx"',
      "'\tx",
    ),
  );
});
