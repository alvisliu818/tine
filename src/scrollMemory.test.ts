// Remembered reading positions persist in the note itself: a zoom level's
// offset on the block, the unfocused page's offset in the page header. Both
// write without an undo entry (view state, not an edit).

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { switcherPage } from "./document/convert";
import { createPage, flushPage, isDirty } from "./document/host/wiring";
import { bindTestHost } from "./document/host/wiring.test.support";
import { doc, pageByName } from "./document/model";
import { resetStore } from "./document/workingSet";
import { resetManualSaveForTests } from "./manualSave";
import { parseScrollOffset, readScrollMemory, writeScrollMemory } from "./scrollMemory";

beforeEach(async () => {
  resetStore();
  resetManualSaveForTests(false);
  await bindTestHost();
});
afterEach(() => {
  resetStore();
  resetManualSaveForTests(false);
  vi.restoreAllMocks();
});

it("keeps a zoom level's offset on its block, and removes it at the top", async () => {
  await createPage("Scroll", switcherPage("Scroll"));
  const root = pageByName("Scroll")!.roots[0]!;

  writeScrollMemory("Scroll", root, 640.4);
  expect(readScrollMemory("Scroll", root)).toBe(640);
  expect(doc.byId[root]!.raw).toContain("tine.scroll:: 640");

  // Same level scrolled back to the top: no memory, no leftover property line.
  writeScrollMemory("Scroll", root, 0);
  expect(readScrollMemory("Scroll", root)).toBe(0);
  expect(doc.byId[root]!.raw).not.toContain("tine.scroll");
  await flushPage("Scroll");
});

it("keeps the unfocused page offset in the page's own header property", async () => {
  await createPage("Scroll", switcherPage("Scroll"));

  writeScrollMemory("Scroll", null, 1200);
  expect(readScrollMemory("Scroll", null)).toBe(1200);
  expect(pageByName("Scroll")!.preBlock ?? "").toContain("tine.scroll:: 1200");

  writeScrollMemory("Scroll", null, 0);
  expect(readScrollMemory("Scroll", null)).toBe(0);
  expect(pageByName("Scroll")!.preBlock ?? "").not.toContain("tine.scroll");
  await flushPage("Scroll");
});

it("writes no scroll property when embedded in Obsidian", async () => {
  await createPage("Scroll", switcherPage("Scroll"));
  const g = globalThis as { window?: unknown };
  const previous = g.window;
  g.window = { location: { search: "?host=obsidian" } };
  try {
    writeScrollMemory("Scroll", null, 640);
    expect(pageByName("Scroll")!.preBlock ?? "").not.toContain("tine.scroll");
    expect(readScrollMemory("Scroll", null)).toBe(0);
    expect(doc.pages.some((p) => p.name === "Scroll")).toBe(true);
  } finally {
    if (previous === undefined) delete g.window;
    else g.window = previous;
  }
});

it("writes no scroll property while the window saves only on Ctrl/Cmd+S", async () => {
  await createPage("Scroll", switcherPage("Scroll"));
  resetManualSaveForTests(true);
  // Saving the session (a sidebar toggle, a tab switch) snapshots every open
  // route: a reading position must not dirty a note nobody edited.
  writeScrollMemory("Scroll", null, 640);
  expect(pageByName("Scroll")!.preBlock ?? "").not.toContain("tine.scroll");
  expect(isDirty("Scroll")).toBe(false);
  // An autosave window keeps the memory in the note.
  resetManualSaveForTests(false);
  writeScrollMemory("Scroll", null, 640);
  expect(pageByName("Scroll")!.preBlock ?? "").toContain("tine.scroll:: 640");
  await flushPage("Scroll");
});

it("reads a stored offset defensively", () => {
  expect(parseScrollOffset(null)).toBe(0);
  expect(parseScrollOffset("")).toBe(0);
  expect(parseScrollOffset("not a number")).toBe(0);
  expect(parseScrollOffset("-5")).toBe(0);
  expect(parseScrollOffset(" 912 ")).toBe(912);
});
