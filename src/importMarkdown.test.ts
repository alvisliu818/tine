import { afterEach, expect, it, vi } from "vitest";
import { backend } from "./backend";
import { importingMarkdown, importMarkdownFileFromPicker, importMarkdownFileWithName, importMarkdownFolderEntryWithName, importMarkdownFolderFromPicker } from "./importMarkdown";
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
    conflicts: [],
  } as never);
  await importMarkdownFolderFromPicker();
  expect(confirm).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledWith("C:/vault");
  expect(run.mock.contexts[0]).toBe(backend());
  expect(importingMarkdown()).toBe(false);
  expect(toasts().some((toast) => toast.kind === "success")).toBe(true);
});

it("reports skipped folder duplicates to the result dialog, then imports one under a renamed page", async () => {
  await seedGraph();
  vi.spyOn(backend(), "pickFolder").mockResolvedValue("C:/vault");
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const skipped = {
    relative: "notes/README.md",
    page_name: "notes/README",
  };
  vi.spyOn(backend(), "importMarkdownFolder" as never).mockResolvedValue({
    pages_imported: 2,
    pages_skipped: 1,
    pages_failed: 0,
    assets_imported: 1,
    assets_reused: 0,
    images_missing: 0,
    warnings: [],
    conflicts: [skipped],
  } as never);
  const onConflicts = vi.fn();
  await importMarkdownFolderFromPicker(onConflicts);
  expect(onConflicts).toHaveBeenCalledWith({
    sourceRoot: "C:/vault",
    result: expect.objectContaining({ pages_imported: 2, conflicts: [skipped] }),
  });
  const entry = vi.spyOn(backend(), "importMarkdownFolderEntry" as never).mockResolvedValue({
    pages_imported: 1,
    pages_skipped: 0,
    pages_failed: 0,
    assets_imported: 0,
    assets_reused: 1,
    images_missing: 0,
    warnings: [],
    conflicts: [],
  } as never);
  const result = await importMarkdownFolderEntryWithName("C:/vault", "notes/README.md", "notes/README-2");
  expect(entry).toHaveBeenCalledWith("C:/vault", "notes/README.md", "notes/README-2");
  expect(entry.mock.contexts[0]).toBe(backend());
  expect(result?.pages_imported).toBe(1);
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

it("picks one Markdown file, confirms, imports it and reports the summary", async () => {
  await seedGraph();
  const pick = vi.spyOn(backend(), "pickFile").mockResolvedValue("C:/vault/Note.md");
  vi.spyOn(backend(), "resolvePage").mockResolvedValue({ kind: "absent", id: "pages/Note.md" });
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const run = vi.spyOn(backend(), "importMarkdownFile" as never).mockResolvedValue({
    pages_imported: 1,
    pages_skipped: 0,
    pages_failed: 0,
    assets_imported: 2,
    assets_reused: 0,
    images_missing: 0,
    warnings: [],
    conflicts: [],
  } as never);
  await importMarkdownFileFromPicker();
  expect(pick).toHaveBeenCalledWith(
    [{ name: "Markdown files", extensions: ["md", "markdown"] }],
    "Choose a Markdown file to import",
  );
  expect(confirm).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledWith("C:/vault/Note.md");
  expect(run.mock.contexts[0]).toBe(backend());
  expect(importingMarkdown()).toBe(false);
  expect(toasts().some((toast) => toast.kind === "success")).toBe(true);
});

it("does nothing when the single-file picker is cancelled", async () => {
  await seedGraph();
  vi.spyOn(backend(), "pickFile").mockResolvedValue(null);
  const run = vi.spyOn(backend(), "importMarkdownFile" as never);
  await importMarkdownFileFromPicker();
  expect(run).not.toHaveBeenCalled();
  expect(toasts()).toEqual([]);
});

it("hands a duplicate default page name to the rename dialog instead of importing", async () => {
  await seedGraph();
  vi.spyOn(backend(), "pickFile").mockResolvedValue("C:\\vault\\Note.md");
  vi.spyOn(backend(), "resolvePage").mockResolvedValue({ kind: "existing", id: "pages/Note.md", others: [] });
  const confirm = vi.spyOn(backend(), "confirm");
  const run = vi.spyOn(backend(), "importMarkdownFile" as never);
  const duplicate = vi.fn();
  await importMarkdownFileFromPicker(duplicate);
  expect(duplicate).toHaveBeenCalledWith({ path: "C:\\vault\\Note.md", originalName: "Note" });
  expect(confirm).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(toasts()).toEqual([]);
});

it("imports a picked file under a renamed page", async () => {
  await seedGraph();
  const run = vi.spyOn(backend(), "importMarkdownFile" as never).mockResolvedValue({
    pages_imported: 1,
    pages_skipped: 0,
    pages_failed: 0,
    assets_imported: 1,
    assets_reused: 0,
    images_missing: 0,
    warnings: [],
    conflicts: [],
  } as never);
  expect(await importMarkdownFileWithName("C:/vault/Note.md", "Note 2")).toBe(true);
  expect(run).toHaveBeenCalledWith("C:/vault/Note.md", "Note 2");
  expect(toasts().some((toast) => toast.kind === "success")).toBe(true);
});
