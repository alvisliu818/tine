import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import { importingMarkdown, importMarkdownFolderFromPicker } from "./importMarkdown";
import { setGraphMeta } from "./graphSession";
import { setToasts, toasts } from "./toasts";

async function seedGraph() {
  const result = await backend().loadGraph("");
  if (result.kind === "focused_existing") throw new Error("mock graph unexpectedly focused another window");
  setGraphMeta(result.meta);
  setToasts([]);
}

afterEach(() => {
  setToasts([]);
  setGraphMeta(null);
  vi.restoreAllMocks();
});

it("picks a folder, confirms, calls the native import and reports the summary", async () => {
  await seedGraph();
  vi.spyOn(backend(), "pickFolder").mockResolvedValue("C:/vault");
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const run = vi.spyOn(backend(), "importMarkdownFolder" as never).mockResolvedValue({
    pages_imported: 3,
    pages_skipped: 1,
    pages_failed: 0,
    assets_imported: 2,
    assets_reused: 1,
    images_missing: 0,
    warnings: [],
  } as never);
  await importMarkdownFolderFromPicker();
  expect(confirm).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledWith("C:/vault");
  expect(importingMarkdown()).toBe(false);
  expect(toasts().some((toast) => toast.kind === "success")).toBe(true);
});

it("does nothing when the folder picker is cancelled", async () => {
  await seedGraph();
  vi.spyOn(backend(), "pickFolder").mockResolvedValue(null);
  const run = vi.spyOn(backend(), "importMarkdownFolder" as never);
  await importMarkdownFolderFromPicker();
  expect(run).not.toHaveBeenCalled();
  expect(toasts()).toEqual([]);
});
