import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { MarkdownImportPanel, MarkdownImportTab } from "./MarkdownImportPanel";
import { dismissMarkdownImportView, setMarkdownImportViewForTests } from "../importMarkdown";
import { setToasts } from "../toasts";

const openPage = vi.hoisted(() => vi.fn());
const openPageInNewTab = vi.hoisted(() => vi.fn());
const openInNewTab = vi.hoisted(() => vi.fn());
vi.mock("../router", () => ({ openPage, openPageInNewTab, openInNewTab }));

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
  expect(document.body.textContent).toContain("Finished: 1 imported, 1 skipped, 0 failed.");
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
