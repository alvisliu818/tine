import { beforeAll, describe, expect, it } from "vitest";
import { initParser } from "../render/parse";
import { trimBlockText, type BlockTrimOptions } from "./blockTrim";

beforeAll(() => initParser());

const OFF: BlockTrimOptions = { blankLines: false, lineSpaces: false };
const BLANK_ONLY: BlockTrimOptions = { blankLines: true, lineSpaces: false };
const SPACES_ONLY: BlockTrimOptions = { blankLines: false, lineSpaces: true };
const BOTH: BlockTrimOptions = { blankLines: true, lineSpaces: true };

describe("trimBlockText", () => {
  it("returns the text itself while both switches are off", () => {
    const text = "\n  indented  \n\n";
    expect(trimBlockText(text, OFF)).toBe(text);
  });

  it("drops blank lines at the start and the end of a block", () => {
    expect(trimBlockText("\n\nalpha\n\nbeta\n \n", BLANK_ONLY)).toBe("alpha\n\nbeta");
    expect(trimBlockText("alpha", BLANK_ONLY)).toBe("alpha");
  });

  it("drops edge spaces of prose lines, including indented ones", () => {
    expect(trimBlockText("  alpha   \n   beta\t", SPACES_ONLY)).toBe("alpha\nbeta");
  });

  it("keeps the indentation of list items, quotes, tables and headings", () => {
    expect(trimBlockText("  + nested   \n> quote  \n| a | b |\n## title  ", SPACES_ONLY))
      .toBe("  + nested\n> quote\n| a | b |\n## title");
  });

  it("keeps a list item's indented continuation lines", () => {
    expect(trimBlockText("+ item\n  continuation  \n    deeper  ", SPACES_ONLY))
      .toBe("+ item\n  continuation\n    deeper");
  });

  it("never touches a line inside a code fence", () => {
    const text = "```js\n  const  x = 1;   \n```\nafter   ";
    expect(trimBlockText(text, BOTH)).toBe("```js\n  const  x = 1;   \n```\nafter");
  });

  it("keeps the one space a bare list marker needs", () => {
    expect(trimBlockText("+ \n-  ", SPACES_ONLY)).toBe("+ \n- ");
  });

  it("applies both switches in one pass", () => {
    expect(trimBlockText("\n  one  \n\n  two  \n", BOTH)).toBe("one\n\ntwo");
  });
});
