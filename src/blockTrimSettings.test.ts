import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initParser } from "./render/parse";
import { backend } from "./backend";
import { resetStore, setRaw } from "./document";
import { loadSingle } from "./document/workingSet";
import { pageToDto } from "./document/convert";
import {
  blockTrimOptions,
  initBlockTrimSettings,
  resetBlockTrimForTests,
  setTrimBlockBlankLines,
  setTrimBlockLineSpaces,
} from "./blockTrimSettings";

beforeAll(() => initParser());
afterEach(() => {
  resetBlockTrimForTests({ blankLines: false, lineSpaces: false });
  resetStore();
  vi.restoreAllMocks();
});

it("starts with both switches off and reads each from the device", async () => {
  const read = vi.spyOn(backend(), "getAppBool").mockResolvedValue(false);
  await initBlockTrimSettings();
  expect(read).toHaveBeenCalledWith("trim_block_blank_lines", false);
  expect(read).toHaveBeenCalledWith("trim_block_line_spaces", false);
  expect(blockTrimOptions()).toEqual({ blankLines: false, lineSpaces: false });
});

it("persists each switch as its own device preference", async () => {
  const write = vi.spyOn(backend(), "setAppBool").mockResolvedValue(undefined as never);
  setTrimBlockBlankLines(true);
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith("trim_block_blank_lines", true));
  setTrimBlockLineSpaces(true);
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith("trim_block_line_spaces", true));
  expect(blockTrimOptions()).toEqual({ blankLines: true, lineSpaces: true });
});

it("trims an edited block on save and leaves an unedited sibling byte for byte", () => {
  resetBlockTrimForTests({ blankLines: true, lineSpaces: true });
  loadSingle({ name: "Trim", title: "Trim", kind: "page", pre_block: null,
    blocks: [
      { id: "edited", raw: "plain", collapsed: false, children: [] },
      { id: "untouched", raw: "  untouched  ", collapsed: false, children: [] },
    ] });
  setRaw("edited", "\n  edited  \n");
  const dto = pageToDto("Trim")!;
  expect(dto.blocks[0].raw).toBe("edited");
  expect(dto.blocks[1].raw).toBe("  untouched  ");
});

it("keeps an edited block's code lines and structure as typed when the switches are off", () => {
  loadSingle({ name: "Keep", title: "Keep", kind: "page", pre_block: null,
    blocks: [{ id: "code", raw: "plain", collapsed: false, children: [] }] });
  setRaw("code", "```js\n  const x = 1;\n```\n\n\n  tail  ");
  // Only the save's ordinary absolute-end trim applies; no line is touched.
  expect(pageToDto("Keep")!.blocks[0].raw).toBe("```js\n  const x = 1;\n```\n\n\n  tail");
});
