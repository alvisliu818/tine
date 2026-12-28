import { afterEach, expect, it, vi, type Mock } from "vitest";
import { backend } from "./backend";
import {
  dismissMarkdownImportView,
  importingMarkdown,
  importMarkdownAutoNumberEnabled,
  importMarkdownFileFromPicker,
  importMarkdownFileWithName,
  importMarkdownFolderEntryWithName,
  importMarkdownFolderFromPicker,
  importNameFree,
  initImportMarkdownAutoNumberSetting,
  markdownImportView,
  nextImportPageName,
  resetImportMarkdownAutoNumberForTests,
  setImportMarkdownAutoNumber,
} from "./importMarkdown";
import { runGlobalCommand } from "./keybindings";
import { graphMeta, setGraphMeta } from "./graphSession";
import { pageIdentityKey } from "./pageIdentity";
import { journalTitle } from "./journal";
import { refreshPageIndex, resetPageIndex } from "./pageIndex";
import { setToasts, toasts } from "./toasts";
import { resetBlockTrimForTests } from "./blockTrimSettings";
import type { ImportMarkdownResult, MarkdownImportProgress } from "./backendTypes";

/** Both block-trim switches off: the device default every import starts with. */
const NO_TRIM = { blankLines: false, lineSpaces: false };

async function seedGraph() {
  const result = await backend().loadGraph("");
  if (result.kind === "focused_existing") throw new Error("mock graph unexpectedly focused another window");
  setGraphMeta(result.meta);
  setToasts([]);
}

/** List `names` as existing pages in the store's page inventory. */
async function listPages(...names: string[]) {
  vi.spyOn(backend(), "pageInventory").mockResolvedValue({ rev: "1", entries: names.map((name) => ({
    key: pageIdentityKey(name), name, is_journal: false, day: null, target: { kind: "existing", id: `pages/${name}.md`, others: [] },
  })) });
  await refreshPageIndex();
}

afterEach(() => {
  dismissMarkdownImportView();
  resetImportMarkdownAutoNumberForTests();
  setToasts([]);
  setGraphMeta(null);
  resetPageIndex();
  resetBlockTrimForTests({ blankLines: false, lineSpaces: false });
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
  expect(run).toHaveBeenCalledWith("C:/vault", undefined, NO_TRIM, false);
  expect(run.mock.contexts[0]).toBe(backend());
  expect(importingMarkdown()).toBe(false);
  expect(toasts().some((toast) => toast.kind === "success")).toBe(true);
});

it("hands the configured new-page template, variables expanded, to the native import", async () => {
  await seedGraph();
  setGraphMeta({ ...(graphMeta() ?? {}), default_page_template: "Pages" } as never);
  vi.spyOn(backend(), "pickFolder").mockResolvedValue("C:/vault");
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  // The usual template: the `template::` block has no text of its own.
  vi.spyOn(backend(), "listTemplates").mockResolvedValue([{
    name: "Pages", page: "Pages", kind: "page",
    blocks: [{ id: "t", raw: "", collapsed: false, children: [
      { id: "t", raw: "## 要点", collapsed: false, children: [{ id: "t", raw: "子项", collapsed: false, children: [] }] },
      { id: "t", raw: "<% imported content %>", collapsed: false, children: [] },
      { id: "t", raw: "创建于 <% current page %>", collapsed: false, children: [] },
    ] }],
  }] as never);
  const run = vi.spyOn(backend(), "importMarkdownFolder" as never).mockResolvedValue({
    pages_imported: 1, pages_skipped: 0, pages_failed: 0, assets_imported: 0, assets_reused: 0,
    images_missing: 0, warnings: [], conflicts: [],
  } as never);
  await importMarkdownFolderFromPicker();
  // Fresh blocks with the whole depth kept; `<% current page %>` is a link to
  // a stand-in page, which the backend names per imported page. The import
  // placeholder stays for the backend to expand.
  expect(run).toHaveBeenCalledWith("C:/vault", [{
    id: "", raw: "", collapsed: false, children: [
      { id: "", raw: "## 要点", collapsed: false, children: [{ id: "", raw: "子项", collapsed: false, children: [] }] },
      { id: "", raw: "<% imported content %>", collapsed: false, children: [] },
      { id: "", raw: "创建于 [[\u0000tine-import-page\u0000]]", collapsed: false, children: [] },
    ],
  }], NO_TRIM, false);
});

it("hands the two block-trim switches to the native import", async () => {
  await seedGraph();
  resetBlockTrimForTests({ blankLines: true, lineSpaces: true });
  vi.spyOn(backend(), "pickFolder").mockResolvedValue("C:/vault");
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const run = vi.spyOn(backend(), "importMarkdownFolder" as never).mockResolvedValue({
    pages_imported: 1, pages_skipped: 0, pages_failed: 0, assets_imported: 0, assets_reused: 0,
    images_missing: 0, warnings: [], conflicts: [],
  } as never);
  await importMarkdownFolderFromPicker();
  expect(run).toHaveBeenCalledWith("C:/vault", undefined, { blankLines: true, lineSpaces: true }, false);
});

it("imports without a template when the configured one is missing, and reports one it cannot read", async () => {
  await seedGraph();
  setGraphMeta({ ...(graphMeta() ?? {}), default_page_template: "Pages" } as never);
  vi.spyOn(backend(), "pickFile").mockResolvedValue("C:/vault/Note.md");
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const listTemplates = vi.spyOn(backend(), "listTemplates").mockResolvedValue([]);
  const run = vi.spyOn(backend(), "importMarkdownFile" as never).mockResolvedValue({
    pages_imported: 1, pages_skipped: 0, pages_failed: 0, assets_imported: 0, assets_reused: 0,
    images_missing: 0, warnings: [], conflicts: [],
  } as never);
  await importMarkdownFileFromPicker();
  expect(run).toHaveBeenLastCalledWith("C:/vault/Note.md", undefined, undefined, NO_TRIM, false);
  expect(toasts().some((toast) => toast.kind === "error")).toBe(false);

  listTemplates.mockRejectedValue(new Error("graph closed"));
  await importMarkdownFileFromPicker();
  // The pages are still imported, without the template; that is reported.
  expect(run).toHaveBeenLastCalledWith("C:/vault/Note.md", undefined, undefined, NO_TRIM, false);
  expect(toasts().some((toast) => toast.kind === "error")).toBe(true);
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
  expect(entry).toHaveBeenCalledWith("C:/vault", "notes/README.md", "notes/README-2", undefined, NO_TRIM);
  expect(entry.mock.contexts[0]).toBe(backend());
  expect(result?.pages_imported).toBe(1);
  expect(toasts().some((toast) => toast.kind === "success")).toBe(true);
});

it("checks imported pages and resources for duplicates and reports them", async () => {
  await seedGraph();
  vi.spyOn(backend(), "pickFile").mockResolvedValue("C:/vault/Note.md");
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  vi.spyOn(backend(), "importMarkdownFile" as never).mockResolvedValue({
    pages_imported: 1,
    pages_skipped: 0,
    pages_failed: 0,
    assets_imported: 1,
    assets_reused: 0,
    assets_touched: ["photo.png"],
    images_missing: 0,
    warnings: [],
    conflicts: [],
    pages: [{ relative: "Note.md", page_name: "Imported" }],
  } as never);
  const similar = vi.spyOn(backend(), "similarPagesBatch" as never) as unknown as Mock;
  similar.mockImplementation(async (names: string[]) => names.map((name) => ({
    name,
    items: [
      { name: "Existing", kind: "page", relation: "near", score: 0.82 },
      { name: "Related Topic", kind: "page", relation: "topic", score: 0.4 },
    ],
  })));
  const assets = vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([
    {
      hash: "e".repeat(64),
      size: 10,
      wasted_bytes: 10,
      copies: [
        { name: "photo.png", size: 10, modified: 1, referenced: true,
          referenced_by: [{ name: "Imported", kind: "page" }] },
        { name: "photo-copy.png", size: 10, modified: 2, referenced: false, referenced_by: [] },
      ],
    },
    {
      hash: "f".repeat(64),
      size: 12,
      wasted_bytes: 12,
      copies: [
        { name: "other.png", size: 12, modified: 1, referenced: true,
          referenced_by: [{ name: "Unrelated", kind: "page" }] },
        { name: "other-copy.png", size: 12, modified: 2, referenced: false, referenced_by: [] },
      ],
    },
  ]);

  await importMarkdownFileFromPicker();

  expect(similar).toHaveBeenCalledWith(["Imported"], true);
  expect(assets).toHaveBeenCalledWith(["photo.png"]);
  expect(markdownImportView()?.duplicates).toEqual({
    pages: [{ page: "Imported", matches: [{ name: "Existing", kind: "page" }] }],
    assetGroups: 1,
  });
  expect(toasts().some((toast) =>
    toast.kind === "warn" && toast.message.includes("imported pages with duplicate documents: 1")
  )).toBe(true);
  expect(toasts().some((toast) =>
    toast.kind === "warn" && toast.message.includes("duplicate resource groups found: 1")
  )).toBe(true);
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
  expect(run).toHaveBeenCalledWith("C:/vault/Note.md", undefined, undefined, NO_TRIM, false);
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
  await listPages("Note");
  const confirm = vi.spyOn(backend(), "confirm");
  const run = vi.spyOn(backend(), "importMarkdownFile" as never);
  const duplicate = vi.fn();
  await importMarkdownFileFromPicker(duplicate);
  expect(duplicate).toHaveBeenCalledWith({ path: "C:\\vault\\Note.md", originalName: "Note" });
  expect(confirm).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(toasts()).toEqual([]);
});

it("recognizes an existing journal day as a duplicate date-named import", async () => {
  await seedGraph();
  const day = journalTitle(new Date(2026, 11, 18));
  vi.spyOn(backend(), "pageInventory").mockResolvedValue({ rev: "1", entries: [{
    key: pageIdentityKey(day), name: day, is_journal: true, day: 20261218,
    target: { kind: "existing", id: "journals/2026_12_18.md", others: [] },
  }] });
  await refreshPageIndex();
  expect(day).toBe("Dec 18th, 2026");
  expect(importNameFree("2026-12-18")).toBe(false);
  expect(importNameFree("2026_12_18")).toBe(false);
  expect(importNameFree("2026-12-19")).toBe(true);

  vi.spyOn(backend(), "pickFile").mockResolvedValue("C:\\vault\\2026-12-18.md");
  const duplicate = vi.fn();
  await importMarkdownFileFromPicker(duplicate);
  expect(duplicate).toHaveBeenCalledWith({
    path: "C:\\vault\\2026-12-18.md",
    originalName: "2026-12-18",
  });
});

it("auto-numbers a duplicate single file when the switch is on instead of opening the rename dialog", async () => {
  await seedGraph();
  vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  vi.spyOn(backend(), "pickFile").mockResolvedValue("C:\\vault\\Note.md");
  await listPages("Note", "Note 2");
  expect(nextImportPageName("Note")).toBe("Note 3");
  expect(nextImportPageName("Other")).toBe("Other");
  setImportMarkdownAutoNumber(true);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const run = vi.spyOn(backend(), "importMarkdownFile" as never).mockResolvedValue({
    pages_imported: 1, pages_skipped: 0, pages_failed: 0, assets_imported: 0, assets_reused: 0,
    images_missing: 0, warnings: [], conflicts: [],
  } as never);
  const duplicate = vi.fn();
  await importMarkdownFileFromPicker(duplicate);
  expect(duplicate).not.toHaveBeenCalled();
  expect(confirm).toHaveBeenCalledOnce();
  expect(String(confirm.mock.calls[0]![0])).toContain("auto-numbered");
  expect(run).toHaveBeenCalledWith("C:\\vault\\Note.md", undefined, undefined, NO_TRIM, true);
  expect(markdownImportView()?.items).toEqual([{
    relative: "Note.md",
    pageName: "Note 3",
    status: "imported",
    warning: null,
  }]);
  expect(toasts().some((toast) => toast.kind === "success")).toBe(true);
});

it("passes the auto-number switch to a folder import and explains it in the confirm text", async () => {
  await seedGraph();
  vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  vi.spyOn(backend(), "pickFolder").mockResolvedValue("C:/vault");
  setImportMarkdownAutoNumber(true);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const run = vi.spyOn(backend(), "importMarkdownFolder" as never).mockResolvedValue({
    pages_imported: 1, pages_skipped: 0, pages_failed: 0, assets_imported: 0, assets_reused: 0,
    images_missing: 0, warnings: [], conflicts: [],
  } as never);
  await importMarkdownFolderFromPicker();
  expect(String(confirm.mock.calls[0]![0])).toContain("auto-numbered");
  expect(run).toHaveBeenCalledWith("C:/vault", undefined, NO_TRIM, true);
});

it("toggles import auto-numbering through the command and persists the preference", async () => {
  await seedGraph();
  const save = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  expect(importMarkdownAutoNumberEnabled()).toBe(false);
  expect(runGlobalCommand("ui/toggle-import-auto-number")).toBe(true);
  expect(importMarkdownAutoNumberEnabled()).toBe(true);
  await vi.waitFor(() => expect(save).toHaveBeenCalledWith("import_markdown_auto_number", true));
  expect(runGlobalCommand("ui/toggle-import-auto-number")).toBe(true);
  expect(importMarkdownAutoNumberEnabled()).toBe(false);
  await vi.waitFor(() => expect(save).toHaveBeenLastCalledWith("import_markdown_auto_number", false));
});

it("loads the saved import auto-number switch on startup", async () => {
  const read = vi.spyOn(backend(), "getAppBool").mockResolvedValue(true);
  await initImportMarkdownAutoNumberSetting();
  expect(read).toHaveBeenCalledWith("import_markdown_auto_number", false);
  expect(importMarkdownAutoNumberEnabled()).toBe(true);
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
  expect(run).toHaveBeenCalledWith("C:/vault/Note.md", "Note 2", undefined, NO_TRIM);
  expect(markdownImportView()?.items[0]).toMatchObject({ pageName: "Note 2", status: "imported" });
  expect(toasts().some((toast) => toast.kind === "success")).toBe(true);
});

it("shows each file in the import panel and settles the summary from the result", async () => {
  await seedGraph();
  vi.spyOn(backend(), "pickFolder").mockResolvedValue("C:/vault");
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  let deliver: ((progress: MarkdownImportProgress) => void) | undefined;
  vi.spyOn(backend(), "onMarkdownImportProgress").mockImplementation(async (cb) => {
    deliver = cb;
    return () => {};
  });
  let finish!: (result: ImportMarkdownResult) => void;
  vi.spyOn(backend(), "importMarkdownFolder" as never).mockImplementation((() =>
    new Promise((resolve) => { finish = resolve; })) as never);
  const running = importMarkdownFolderFromPicker();
  await vi.waitFor(() => expect(deliver).toBeDefined());
  deliver!({ index: 1, total: 2, relative: "notes/A.md", page_name: "notes/A", status: "importing", warning: null });
  await vi.waitFor(() => expect(markdownImportView()?.items).toHaveLength(1));
  expect(markdownImportView()?.items[0]).toMatchObject({ pageName: "notes/A", status: "importing" });
  expect(markdownImportView()?.total).toBe(2);
  deliver!({ index: 1, total: 2, relative: "notes/A.md", page_name: "notes/A", status: "imported", warning: null });
  deliver!({ index: 2, total: 2, relative: "notes/B.md", page_name: "notes/B", status: "failed", warning: "notes/B.md: unreadable" });
  await vi.waitFor(() => expect(markdownImportView()?.counts).toEqual({ imported: 1, skipped: 0, failed: 1 }));
  finish({
    pages_imported: 1, pages_skipped: 0, pages_failed: 1, assets_imported: 0, assets_reused: 0,
    images_missing: 0, warnings: ["notes/B.md: unreadable"], conflicts: [],
    pages: [{ relative: "notes/A.md", page_name: "notes/A" }],
  });
  await running;
  const view = markdownImportView();
  expect(view?.running).toBe(false);
  expect(view?.done).toBe(2);
  expect(view?.source).toBe("C:/vault");
});

it("fills the panel from the result when no progress event arrived", async () => {
  await seedGraph();
  vi.spyOn(backend(), "pickFile").mockResolvedValue("C:\\vault\\Customer Service 项目总结与面试指南.md");
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  vi.spyOn(backend(), "importMarkdownFile" as never).mockResolvedValue({
    pages_imported: 1, pages_skipped: 0, pages_failed: 0, assets_imported: 0, assets_reused: 0,
    images_missing: 0, warnings: [], conflicts: [],
    pages: [{ relative: "Customer Service 项目总结与面试指南.md", page_name: "Customer Service 项目总结与面试指南" }],
  } as never);
  await importMarkdownFileFromPicker();
  const view = markdownImportView();
  expect(view?.running).toBe(false);
  expect(view?.items).toEqual([{
    relative: "Customer Service 项目总结与面试指南.md",
    pageName: "Customer Service 项目总结与面试指南",
    status: "imported",
    warning: null,
  }]);
  expect(view?.counts).toEqual({ imported: 1, skipped: 0, failed: 0 });
});

it("lists a single-file import's page when the host reports counts alone", async () => {
  await seedGraph();
  vi.spyOn(backend(), "pickFile").mockResolvedValue("C:\\vault\\day05 项目.md");
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  vi.spyOn(backend(), "importMarkdownFile" as never).mockResolvedValue({
    pages_imported: 1, pages_skipped: 0, pages_failed: 0, assets_imported: 0, assets_reused: 0,
    images_missing: 0, warnings: [], conflicts: [],
  } as never);
  await importMarkdownFileFromPicker();
  expect(markdownImportView()?.items).toEqual([{
    relative: "day05 项目.md",
    pageName: "day05 项目",
    status: "imported",
    warning: null,
  }]);
});

it("lists a folder import's new pages from the inventory when the host reports counts alone", async () => {
  await seedGraph();
  const inventory = (names: string[], rev: string) => ({
    rev,
    entries: names.map((name) => ({
      key: pageIdentityKey(name), name, is_journal: false, day: null,
      target: { kind: "existing" as const, id: `pages/${name}.md`, others: [] },
    })),
  });
  const pageInventory = vi.spyOn(backend(), "pageInventory").mockResolvedValueOnce(inventory(["Existing"], "1"));
  pageInventory.mockResolvedValue(inventory(["Existing", "notes/A", "notes/B"], "2"));
  await refreshPageIndex();
  vi.spyOn(backend(), "pickFolder").mockResolvedValue("C:/vault");
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  vi.spyOn(backend(), "importMarkdownFolder" as never).mockResolvedValue({
    pages_imported: 2, pages_skipped: 0, pages_failed: 0, assets_imported: 0, assets_reused: 0,
    images_missing: 0, warnings: [], conflicts: [],
  } as never);
  await importMarkdownFolderFromPicker();
  const view = markdownImportView();
  expect(view?.items.map((item) => item.pageName)).toEqual(["notes/A", "notes/B"]);
  expect(view?.counts).toEqual({ imported: 2, skipped: 0, failed: 0 });
});
