import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { MarkdownImportPanel } from "./MarkdownImportPanel";
import { dismissMarkdownImportView, setMarkdownImportViewForTests } from "../importMarkdown";
import { setToasts } from "../toasts";

const openPage = vi.hoisted(() => vi.fn());
const openPageInNewTab = vi.hoisted(() => vi.fn());
vi.mock("../router", () => ({ openPage, openPageInNewTab }));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dismissMarkdownImportView();
  document.body.replaceChildren();
  setToasts([]);
  openPage.mockReset();
  openPageInNewTab.mockReset();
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
  const tab = document.querySelector<HTMLButtonElement>(".markdown-import-tab")!;
  expect(tab.textContent).toBe("Tab");
  tab.click();
  expect(openPageInNewTab).toHaveBeenCalledWith("notes/A", "page");
  expect(document.querySelector(".markdown-import-panel")).not.toBeNull();
});

it("shows the summary when the import ends, and the close button dismisses it", () => {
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
