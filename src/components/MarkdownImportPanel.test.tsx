import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { MarkdownImportPanel, MarkdownImportTab } from "./MarkdownImportPanel";
import { dismissMarkdownImportView, markdownImportView, setMarkdownImportViewForTests } from "../importMarkdown";
import { setToasts } from "../toasts";
import { closeSimilarOverview, similarOverviewOpen, takeSimilarOverviewRequest } from "../similarOverviewState";

const openPage = vi.hoisted(() => vi.fn());
const openPageInNewTab = vi.hoisted(() => vi.fn());
const openInNewTab = vi.hoisted(() => vi.fn());
const openDuplicateAssetSettings = vi.hoisted(() => vi.fn());
vi.mock("../router", () => ({ openPage, openPageInNewTab, openInNewTab }));
vi.mock("../ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui")>()),
  openDuplicateAssetSettings,
}));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dismissMarkdownImportView();
  setMarkdownImportViewForTests(null);
  document.body.replaceChildren();
  setToasts([]);
  openPage.mockReset();
  openPageInNewTab.mockReset();
  openInNewTab.mockReset();
  openDuplicateAssetSettings.mockReset();
  closeSimilarOverview();
});

it("lists each file's state and opens an imported page on click", () => {
  setMarkdownImportViewForTests({
    source: "C:\\vault\\notes",
    total: 3,
    done: 1,
    running: true,
    items: [
      { relative: "notes/A.md", pageName: "notes/A", status: "imported", warning: null },
      { relative: "notes/B.md", pageName: "notes/B", status: "importing", warning: null },
      { relative: "notes/C.md", pageName: "notes/C", status: "skipped", warning: null },
    ],
    counts: { imported: 1, skipped: 1, failed: 0 },
  });
  dispose = render(() => <MarkdownImportPanel />, document.body);
  expect(document.querySelector(".markdown-import-title")?.textContent).toBe("Importing Markdown");
  expect(document.querySelector(".markdown-import-source")?.textContent).toBe("notes");
  expect(document.querySelector<HTMLProgressElement>("progress")?.value).toBe(1);
  expect(document.body.textContent).toContain("1 of 3 files");
  expect(document.body.textContent).toContain("Skipped (page exists)");
  const imported = document.querySelector<HTMLButtonElement>(".markdown-import-open")!;
  expect(imported.textContent).toBe("notes/A");
  imported.click();
  expect(openPage).toHaveBeenCalledWith("notes/A", "page");
  const rowTab = document.querySelector<HTMLButtonElement>(".markdown-import-row .markdown-import-tab")!;
  expect(rowTab.textContent).toBe("Tab");
  rowTab.click();
  expect(openPageInNewTab).toHaveBeenCalledWith("notes/A", "page", undefined, true);
  expect(document.querySelector(".markdown-import-panel")).not.toBeNull();
});

it("offers a cancel button while an import runs and marks it cancelling on click", async () => {
  setMarkdownImportViewForTests({
    source: "C:/vault",
    total: 10,
    done: 3,
    running: true,
    items: [{ relative: "A.md", pageName: "A", status: "importing", warning: null }],
    counts: { imported: 2, skipped: 1, failed: 0 },
  });
  dispose = render(() => <MarkdownImportPanel />, document.body);
  const cancel = document.querySelector<HTMLButtonElement>(".markdown-import-cancel")!;
  expect(cancel.textContent).toBe("Cancel import");
  cancel.click();
  await Promise.resolve();
  expect(cancel.disabled).toBe(true);
  expect(cancel.textContent).toBe("Cancelling…");
  expect(markdownImportView()?.cancelling).toBe(true);
});

it("shows the cancelled summary and hides the cancel action after a cancelled run", () => {
  setMarkdownImportViewForTests({
    source: "C:/vault",
    total: 10,
    done: 3,
    running: false,
    cancelled: true,
    items: [
      { relative: "A.md", pageName: "A", status: "imported", warning: null },
      { relative: "B.md", pageName: "B", status: "skipped", warning: null },
    ],
    counts: { imported: 2, skipped: 1, failed: 0 },
  });
  dispose = render(() => <MarkdownImportPanel />, document.body);
  expect(document.querySelector(".markdown-import-cancel")).toBeNull();
  expect(document.body.textContent).toContain("Cancelled: 2 imported, 0 merged, 1 skipped, 0 failed.");
});

it("opens the panel itself as a tab and keeps the floating panel", () => {
  setMarkdownImportViewForTests({
    source: "C:/vault",
    total: 1,
    done: 1,
    running: false,
    items: [{ relative: "A.md", pageName: "A", status: "imported", warning: null }],
    counts: { imported: 1, skipped: 0, failed: 0 },
  });
  dispose = render(() => <MarkdownImportPanel />, document.body);
  const headerTab = document.querySelector<HTMLButtonElement>(".markdown-import-header-tab")!;
  expect(headerTab.getAttribute("title")).toBe("Open this panel in a tab");
  headerTab.click();
  expect(openInNewTab).toHaveBeenCalledWith({ kind: "import" }, true);
  expect(document.querySelector(".markdown-import-panel")).not.toBeNull();
});

it("shows the summary when the import ends, and the close button dismisses the panel", () => {
  setMarkdownImportViewForTests({
    source: "C:/vault",
    total: 2,
    done: 2,
    running: false,
    items: [
      { relative: "A.md", pageName: "A", status: "imported", warning: null },
      { relative: "B.md", pageName: "B", status: "skipped", warning: null },
    ],
    counts: { imported: 1, skipped: 1, failed: 0 },
  });
  dispose = render(() => <MarkdownImportPanel />, document.body);
  expect(document.body.textContent).toContain("Finished: 1 imported, 0 merged, 1 skipped, 0 failed.");
  document.querySelector<HTMLButtonElement>(".markdown-import-close")!.click();
  expect(document.querySelector(".markdown-import-panel")).toBeNull();
});

it("shows the same import in its tab, and an empty state before any import", () => {
  setMarkdownImportViewForTests({
    source: "C:/vault",
    total: 1,
    done: 1,
    running: false,
    items: [{ relative: "A.md", pageName: "A", status: "imported", warning: null }],
    counts: { imported: 1, skipped: 0, failed: 0 },
  });
  dispose = render(() => <MarkdownImportTab />, document.body);
  expect(document.querySelector(".markdown-import-page-title")?.textContent).toBe("Markdown import");
  expect(document.querySelector(".markdown-import-open")?.textContent).toBe("A");
  setMarkdownImportViewForTests(null);
  expect(document.body.textContent).toContain("No Markdown import has run yet.");
});

it("shows duplicate documents and resources found by the import with review links", () => {
  setMarkdownImportViewForTests({
    source: "C:/vault",
    total: 2,
    done: 2,
    running: false,
    items: [
      { relative: "A.md", pageName: "Imported A", status: "imported", warning: null },
      { relative: "B.md", pageName: "Imported B", status: "imported", warning: null },
    ],
    counts: { imported: 2, skipped: 0, failed: 0 },
    duplicates: {
      pages: [{ page: "Imported A", matches: [{ name: "Original A", kind: "page" }] }],
      assetGroups: 2,
    },
  });
  dispose = render(() => <MarkdownImportPanel />, document.body);
  expect(document.body.textContent).toContain("Imported pages with duplicate documents: 1.");
  expect(document.body.textContent).toContain("Imported A ↔ Original A");
  expect(document.body.textContent).toContain("Imported content touches duplicate resource groups: 2.");
  const pair = document.querySelector<HTMLButtonElement>(".markdown-import-duplicate-pair")!;
  expect(pair.getAttribute("title")).toBe('Compare and merge “Imported A” with “Original A”, keeping “Original A” by default');
  pair.click();
  expect(similarOverviewOpen()).toBe(true);
  expect(takeSimilarOverviewRequest()).toEqual({
    pair: { a: { name: "Original A", kind: "page" }, b: { name: "Imported A", kind: "page" } },
    mode: "merge",
  });
  closeSimilarOverview();
  const actions = [...document.querySelectorAll<HTMLButtonElement>(".markdown-import-duplicate-action")];
  expect(actions.map((button) => button.textContent)).toEqual([
    "View duplicate documents",
    "Manage duplicate resources",
  ]);
  actions[0].click();
  expect(similarOverviewOpen()).toBe(true);
  closeSimilarOverview();
  actions[1].click();
  expect(openDuplicateAssetSettings).toHaveBeenCalledOnce();
});

it("chunks long import item lists and keeps the newest rows visible", () => {
  const items = Array.from({ length: 260 }, (_, index) => ({
    relative: `F${index}.md`,
    pageName: `Page ${index}`,
    status: "imported" as const,
    warning: null,
  }));
  setMarkdownImportViewForTests({
    source: "C:/vault",
    total: items.length,
    done: items.length,
    running: false,
    items,
    counts: { imported: items.length, skipped: 0, failed: 0 },
  });
  dispose = render(() => <MarkdownImportPanel />, document.body);
  expect(document.querySelectorAll(".markdown-import-row")).toHaveLength(100);
  expect(document.querySelector(".markdown-import-row:first-child")?.textContent).toContain("Page 160");
  expect([...document.querySelectorAll(".markdown-import-row")].some((row) => row.textContent?.startsWith("Page 0"))).toBe(false);
  const more = document.querySelector<HTMLButtonElement>("[data-import-list-more]")!;
  expect(more.textContent).toContain("160");
  more.click();
  expect(document.querySelectorAll(".markdown-import-row")).toHaveLength(260);
  document.querySelector<HTMLButtonElement>("[data-import-list-less]")!.click();
  expect(document.querySelectorAll(".markdown-import-row")).toHaveLength(100);
});
