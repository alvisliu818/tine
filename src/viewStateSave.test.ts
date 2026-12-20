// View state (a reading position, a fold) is written to the note but is not an
// edit: it must not set the unsaved dot, and it lands at an automatic save
// boundary (leaving the page, closing the window) — unless the page holds an
// unsaved user edit, whose Ctrl/Cmd+S the view state never rides.

import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initParser } from "./render/parse";
import { backend } from "./backend";
import { bindTestHost, submittedPages } from "./document/host/wiring.test.support";
import { flushAll, flushViewStateWrites, isDirty, resetStore } from "./document";
import { loadSingle } from "./document/workingSet";
import { doc } from "./document/model";
import { setRaw, toggleCollapse } from "./document/edits/blocks";
import { writeScrollMemory } from "./scrollMemory";
import { resetManualSaveForTests } from "./manualSave";

function load() {
  loadSingle({
    name: "Read", title: "Read", kind: "page", format: "md", pre_block: null,
    blocks: [
      { id: "p", raw: "parent", collapsed: false, children: [{ id: "c", raw: "child", collapsed: false, children: [] }] },
      { id: "b", raw: "body", collapsed: false, children: [] },
    ],
  });
}

beforeAll(() => initParser());
afterEach(() => {
  resetManualSaveForTests(false);
  resetStore();
  vi.restoreAllMocks();
});

it("a fold writes collapsed:: without dirtying, then saves at the boundary", async () => {
  resetManualSaveForTests(true);
  load();
  await bindTestHost();
  const submit = vi.spyOn(backend(), "pageSubmit");
  toggleCollapse("p");
  expect(doc.byId.p.raw).toContain("collapsed:: true");
  expect(isDirty("Read")).toBe(false);
  expect(submit).not.toHaveBeenCalled();
  flushViewStateWrites();
  await vi.waitFor(() => expect(isDirty("Read")).toBe(false));
  expect(submittedPages(submit, "Read").some((dto) => JSON.stringify(dto).includes("collapsed:: true"))).toBe(true);
});

it("a reading position writes its property without dirtying", async () => {
  resetManualSaveForTests(true);
  load();
  await bindTestHost();
  const submit = vi.spyOn(backend(), "pageSubmit");
  writeScrollMemory("Read", null, 640);
  expect(doc.pages.find((p) => p.name === "Read")!.preBlock ?? "").toContain("tine.scroll:: 640");
  expect(isDirty("Read")).toBe(false);
  expect(submit).not.toHaveBeenCalled();
  flushViewStateWrites();
  await vi.waitFor(() => expect(submit).toHaveBeenCalled());
  expect(isDirty("Read")).toBe(false);
});

it("an unsaved user edit keeps the queued fold out of the boundary save", async () => {
  resetManualSaveForTests(true);
  load();
  await bindTestHost();
  const submit = vi.spyOn(backend(), "pageSubmit");
  setRaw("b", "edited");
  toggleCollapse("p");
  flushViewStateWrites();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(submit).not.toHaveBeenCalled();
  expect(isDirty("Read")).toBe(true);
  // Ctrl+S (or closing the app) saves the edit and the view state together.
  expect(await flushAll()).toBe(true);
  expect(isDirty("Read")).toBe(false);
  expect(submittedPages(submit, "Read").some((dto) => JSON.stringify(dto).includes("collapsed:: true"))).toBe(true);
});
