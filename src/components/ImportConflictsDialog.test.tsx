import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { ImportConflictsDialog } from "./ImportConflictsDialog";
import { backend } from "../backend";
import { pageIdentityKey } from "../pageIdentity";
import { refreshPageIndex, resetPageIndex } from "../pageIndex";
import { setToasts } from "../toasts";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  setToasts([]);
  resetPageIndex();
  vi.restoreAllMocks();
});

const type = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

const summary = {
  pages_imported: 1,
  pages_skipped: 2,
  pages_failed: 0,
  assets_imported: 1,
  assets_reused: 0,
  images_missing: 0,
  warnings: [],
  conflicts: [
    { relative: "notes/README.md", page_name: "notes/README" },
    { relative: "other.md", page_name: "other" },
  ],
  pages: [{ relative: "Imported.md", page_name: "Imported" }],
};

it("lists each skipped duplicate with a rename field and per-row Import enabled after rename", async () => {
  // The skipped names and the first try exist; `notes/README-2` is free.
  vi.spyOn(backend(), "pageInventory").mockResolvedValue({ rev: "1", entries: ["notes/README", "other", "taken"].map((name) => ({
    key: pageIdentityKey(name), name, is_journal: false, day: null, target: { kind: "existing", id: `pages/${name}.md`, others: [] },
  })) });
  await refreshPageIndex();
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
  const close = vi.fn();
  dispose = render(
    () => <ImportConflictsDialog sourceRoot="C:/vault" result={summary} onClose={close} />,
    document.body,
  );
  const rows = [...document.querySelectorAll<HTMLElement>(".import-conflict-row")];
  expect(rows).toHaveLength(2);
  const input = rows[0].querySelector<HTMLInputElement>("input")!;
  const button = rows[0].querySelector<HTMLButtonElement>("button")!;
  expect(document.body.textContent).toContain("notes/README.md");
  expect(document.body.textContent).toContain("notes/README");
  expect(button.disabled).toBe(true);

  // Another existing name keeps that row's Import button disabled.
  type(input, "taken");
  await vi.waitFor(() => expect(rows[0].querySelector('[role="alert"]')?.textContent).toContain("already in use"));
  expect(button.disabled).toBe(true);

  // A free renamed page enables the row's button; clicking imports that file.
  type(input, "notes/README-2");
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  button.click();
  await vi.waitFor(() => expect(entry).toHaveBeenCalledWith("C:/vault", "notes/README.md", "notes/README-2", undefined));
  await vi.waitFor(() => expect(rows[0].textContent).toContain("Imported"));
  expect(button.disabled).toBe(true);
  // The second row still has its own disabled Import button.
  expect(rows[1].querySelector<HTMLButtonElement>("button")!.disabled).toBe(true);
  expect(close).not.toHaveBeenCalled();
});

it("chunks long conflict lists and reveals the rest on demand", () => {
  const conflicts = Array.from({ length: 130 }, (_, index) => ({
    relative: `notes/file-${index}.md`,
    page_name: `file-${index}`,
  }));
  dispose = render(
    () => <ImportConflictsDialog sourceRoot="C:/vault" result={{ ...summary, conflicts }} onClose={() => {}} />,
    document.body,
  );
  expect(document.querySelectorAll(".import-conflict-row")).toHaveLength(100);
  const more = document.querySelector<HTMLButtonElement>("[data-import-conflicts-show-more]")!;
  expect(more.textContent).toContain("30");
  more.click();
  expect(document.querySelectorAll(".import-conflict-row")).toHaveLength(130);
  expect(document.querySelector("[data-import-conflicts-show-more]")).toBeNull();
});
