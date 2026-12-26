// View state (a reading position, a fold) is written to the note but is not an
// edit: it must not set the unsaved dot, and it lands at an automatic save
// boundary (leaving the page, closing the window) — unless the page holds an
// unsaved user edit, whose Ctrl/Cmd+S the view state never rides.

import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initParser } from "./render/parse";
import { backend } from "./backend";
import { bindTestHost, submittedPages } from "./document/host/wiring.test.support";
import { flushAll, flushViewStateWrites, isDirty, isPageWriting, loadFeed, resetStore } from "./document";
import { ensurePageLoaded, loadSingle, reloadDisposition } from "./document/workingSet";
import { doc } from "./document/model";
import { setRaw, toggleCollapse } from "./document/edits/blocks";
import { writeScrollMemory } from "./scrollMemory";
import { resetManualSaveForTests } from "./manualSave";

/** The file as the backend reads it: the parent is not folded on disk. */
function onDisk(): Parameters<typeof loadSingle>[0] {
  return {
    name: "Read", title: "Read", kind: "page", format: "md", pre_block: null,
    blocks: [
      { id: "p", raw: "parent", collapsed: false, children: [{ id: "c", raw: "child", collapsed: false, children: [] }] },
      { id: "b", raw: "body", collapsed: false, children: [] },
    ],
  };
}

function load() {
  loadSingle(onDisk());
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
  // Wait for the write itself: the unsaved mark never appears, so it cannot be what this waits on.
  await vi.waitFor(() => expect(submittedPages(submit, "Read").some((dto) => JSON.stringify(dto).includes("collapsed:: true"))).toBe(true));
  expect(isDirty("Read")).toBe(false);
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

it("the boundary write of view state never shows the unsaved mark, not even in flight", async () => {
  load();
  await bindTestHost();
  // The host takes its time with this write: the page stays in flight until the test answers.
  let answer!: () => void;
  const submit = vi.spyOn(backend(), "pageSubmit")
    .mockImplementation(() => new Promise((resolve) => { answer = () => resolve(null); }));
  writeScrollMemory("Read", null, 640);
  flushViewStateWrites();
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
  // Sent and not yet admitted.
  expect(isDirty("Read")).toBe(false);
  expect(isPageWriting("Read")).toBe(false);
  answer();
  await vi.waitFor(() => expect(submit.mock.results[0]?.value).resolves.toBe(null));
  // Admitted by the host, the write itself not yet answered.
  expect(isDirty("Read")).toBe(false);
  expect(isPageWriting("Read")).toBe(false);
  // A user edit during that write is still unsaved work, and shows.
  setRaw("b", "typed while the reading position was written");
  expect(isDirty("Read")).toBe(true);
});

it("a read of the page does not throw the queued fold away before the boundary writes it", async () => {
  resetManualSaveForTests(true);
  load();
  await bindTestHost();
  toggleCollapse("p");
  // The journals feed refreshes, a navigation re-reads the page, or a sidebar item loads it again: each
  // reads the file, which still holds the parent unfolded. The queued view state is local text.
  expect(loadFeed([onDisk()])).toBe("published");
  expect(doc.byId.p.raw).toContain("collapsed:: true");
  expect(loadSingle(onDisk())).toBeNull();
  expect(doc.byId.p.raw).toContain("collapsed:: true");
  expect(ensurePageLoaded({ ...onDisk(), rev: "moved" })).toBeNull();
  expect(doc.byId.p.raw).toContain("collapsed:: true");
  expect(reloadDisposition("Read")).toBe("skip");
});
