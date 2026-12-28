import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { initParser } from "../render/parse";
import { resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import { editingId } from "../editorController";
import { refreshDuplicateAssetIndex, resetBlockDuplicateAssetIndexForTest } from "../duplicateAssetIndex";
import { duplicateGroupKey, ignoreDuplicateGroup, ignoredDuplicateGroups, unignoreAllDuplicateGroups } from "../duplicateAssetsIgnored";
import type { DuplicateAssetGroup } from "../types";
import { closeSettings, settingsOpen, settingsTabRequest, takeDuplicateAssetGroupKeysRequest, takeDuplicateAssetScanRequest } from "../ui";
import { Block } from "./Block";
import { setToasts, toasts } from "../toasts";

beforeAll(initParser);
afterEach(() => {
  closeSettings();
  takeDuplicateAssetScanRequest();
  takeDuplicateAssetGroupKeysRequest();
  resetBlockDuplicateAssetIndexForTest();
  unignoreAllDuplicateGroups();
  resetStore();
  setToasts([]);
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const duplicateGroup = (): DuplicateAssetGroup => ({
  hash: "aa".repeat(32),
  size: 100,
  wasted_bytes: 200,
  copies: [
    { name: "photo.png", size: 100, modified: null, referenced: true, referenced_by: [{ name: "P", kind: "page" }] },
    { name: "photo-copy.png", size: 100, modified: null, referenced: false, referenced_by: [] },
    { name: "nested/photo-2.png", size: 100, modified: null, referenced: false, referenced_by: [] },
  ],
});

function mountBlock(raw: string) {
  loadSingle({
    name: "P", title: "P", kind: "page", format: "md", pre_block: null,
    blocks: [{ id: "b1", raw, collapsed: false, children: [] }],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <Block id="b1" />, host);
  return { host, dispose };
}

const chipNames = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLButtonElement>("[data-block-duplicate-assets] .block-duplicate-asset")]
    .map((button) => button.textContent);

it("shows the other copies of a block's resource directly under the block and opens one on click", async () => {
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([duplicateGroup()]);
  const open = vi.spyOn(backend(), "openAsset").mockResolvedValue(undefined);
  const { host, dispose } = mountBlock("![photo](../assets/photo.png)");
  try {
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["photo-copy.png", "nested/photo-2.png"]));
    const row = host.querySelector<HTMLElement>("[data-block-duplicate-assets='b1']")!;
    expect(row.textContent).toContain("Duplicate resources");
    expect(row.previousElementSibling?.classList.contains("block-content")).toBe(true);
    expect(chipNames(host)).not.toContain("photo.png");

    row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(editingId()).toBeNull();

    row.querySelector<HTMLButtonElement>('[data-duplicate-asset="photo-copy.png"]')!.click();
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("photo-copy.png", expect.anything()));

    const manage = row.querySelector<HTMLButtonElement>("[data-duplicate-assets-manage]")!;
    expect(manage.textContent).toBe("Manage");
    manage.click();
    expect(settingsOpen()).toBe(true);
    expect(settingsTabRequest()).toBe("files");
    expect(takeDuplicateAssetScanRequest()).toBe(true);
  } finally { dispose(); }
});

it("opens Settings scoped to the duplicate group from the block row", async () => {
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([duplicateGroup()]);
  const { host, dispose } = mountBlock("![photo](../assets/photo.png)");
  try {
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["photo-copy.png", "nested/photo-2.png"]));
    const view = host.querySelector<HTMLButtonElement>('[data-duplicate-assets-view="photo.png"]')!;
    expect(view.getAttribute("aria-label"))
      .toBe("Open Settings › Files filtered to the duplicate group for photo.png.");
    view.click();
    expect(settingsOpen()).toBe(true);
    expect(settingsTabRequest()).toBe("files");
    expect(takeDuplicateAssetScanRequest()).toBe(true);
    expect(takeDuplicateAssetGroupKeysRequest())
      .toEqual([duplicateGroupKey(["photo.png", "photo-copy.png", "nested/photo-2.png"])]);
  } finally { dispose(); }
});

it("hides copies the block already references and shows nothing when no resource is duplicated", async () => {
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([duplicateGroup()]);
  const both = mountBlock("![a](../assets/photo.png) ![b](../assets/photo-copy.png) ![c](../assets/nested/photo-2.png)");
  try {
    await vi.waitFor(() => expect(backend().listDuplicateAssets).toHaveBeenCalled());
    expect(both.host.querySelector("[data-block-duplicate-assets]")).toBeNull();
  } finally { both.dispose(); }

  resetBlockDuplicateAssetIndexForTest();
  resetStore();
  document.body.innerHTML = "";
  const other = mountBlock("![other](../assets/other.png)");
  try {
    await vi.waitFor(() => expect(backend().listDuplicateAssets).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(other.host.querySelector("[data-block-duplicate-assets]")).toBeNull();
  } finally { other.dispose(); }
});

it("ignores the whole duplicate group even when the block references more than one copy", async () => {
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([duplicateGroup()]);
  const { host, dispose } = mountBlock("![photo](../assets/photo.png) ![copy](../assets/photo-copy.png)");
  try {
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["nested/photo-2.png"]));
    host.querySelector<HTMLButtonElement>('[data-duplicate-assets-ignore="photo.png"]')!.click();
    await vi.waitFor(() => expect(host.querySelector("[data-block-duplicate-assets]")).toBeNull());
    expect(ignoredDuplicateGroups()[0]?.names)
      .toEqual(["nested/photo-2.png", "photo-copy.png", "photo.png"]);
    expect(ignoredDuplicateGroups()[0]?.key)
      .toBe(duplicateGroupKey(["photo.png", "photo-copy.png", "nested/photo-2.png"]));
  } finally { dispose(); }
});

it("refreshes the displayed copies after asset changes", async () => {
  const scan = vi.spyOn(backend(), "listDuplicateAssets")
    .mockResolvedValueOnce([duplicateGroup()])
    .mockResolvedValueOnce([]);
  const { host, dispose } = mountBlock("![photo](../assets/photo.png)");
  try {
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["photo-copy.png", "nested/photo-2.png"]));
    refreshDuplicateAssetIndex();
    await vi.waitFor(() => expect(host.querySelector("[data-block-duplicate-assets]")).toBeNull());
    expect(scan).toHaveBeenCalledTimes(2);
  } finally { dispose(); }
});

it("ignores the duplicate group from the block row with undo", async () => {
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([duplicateGroup()]);
  const { host, dispose } = mountBlock("![photo](../assets/photo.png)");
  try {
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["photo-copy.png", "nested/photo-2.png"]));
    expect(host.querySelectorAll("[data-duplicate-assets-ignore]")).toHaveLength(1);
    const ignore = host.querySelector<HTMLButtonElement>('[data-duplicate-assets-ignore="photo.png"]')!;
    expect(ignore.getAttribute("aria-label")).toBe("Ignore the duplicate group for photo.png (hide it here and in Settings).");
    ignore.click();
    await vi.waitFor(() => expect(host.querySelector("[data-block-duplicate-assets]")).toBeNull());
    expect(ignoredDuplicateGroups().map((group) => group.names))
      .toEqual([["nested/photo-2.png", "photo-copy.png", "photo.png"]]);
    const toast = toasts().find((entry) => entry.action)!;
    expect(toast.message).toBe("Ignored the duplicate group for photo.png.");
    toast.action!.run();
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["photo-copy.png", "nested/photo-2.png"]));
  } finally { dispose(); }
});

it("moves an unreferenced duplicate copy to the trash from the block row", async () => {
  let groups = [duplicateGroup()];
  vi.spyOn(backend(), "listDuplicateAssets").mockImplementation(async () => groups);
  const trash = vi.spyOn(backend(), "trashAsset").mockImplementation(async (name: string) => {
    groups = groups.map((group) => ({
      ...group,
      copies: group.copies.filter((copy) => copy.name !== name),
    }));
    return "trashed" as const;
  });
  const { host, dispose } = mountBlock("![photo](../assets/photo.png)");
  try {
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["photo-copy.png", "nested/photo-2.png"]));
    expect(host.querySelector('[data-duplicate-asset-remove="photo.png"]')).toBeNull();
    const remove = host.querySelector<HTMLButtonElement>('[data-duplicate-asset-remove="photo-copy.png"]')!;
    expect(remove).toBeTruthy();
    remove.click();
    await vi.waitFor(() => expect(trash).toHaveBeenCalledWith("photo-copy.png", expect.anything()));
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["nested/photo-2.png"]));
  } finally { dispose(); }
});

it("merges a still-referenced duplicate into the block's resource with link rewriting", async () => {
  let groups = [duplicateGroup()];
  groups = groups.map((group) => ({
    ...group,
    copies: group.copies.map((copy) => copy.name === "photo-copy.png"
      ? { ...copy, referenced: true, referenced_by: [{ name: "Other", kind: "page" as const }] }
      : copy),
  }));
  vi.spyOn(backend(), "listDuplicateAssets").mockImplementation(async () => groups);
  const merge = vi.spyOn(backend(), "mergeDuplicateAssets").mockImplementation(async (keeper, duplicates) => {
    groups = groups.map((group) => ({
      ...group,
      copies: group.copies.filter((copy) => !duplicates.includes(copy.name)),
    }));
    return {
      keeper,
      rewrittenPages: 1,
      rewrittenLinks: 2,
      trashed: duplicates,
      kept: [],
      failed: [],
    };
  });
  const { host, dispose } = mountBlock("![photo](../assets/photo.png)");
  try {
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["photo-copy.png", "nested/photo-2.png"]));
    expect(host.querySelector('[data-duplicate-asset-remove="photo-copy.png"]')).toBeNull();
    const button = host.querySelector<HTMLButtonElement>('[data-duplicate-asset-merge="photo-copy.png"]')!;
    expect(button).toBeTruthy();
    button.click();
    await vi.waitFor(() => expect(merge).toHaveBeenCalledWith("photo.png", ["photo-copy.png"], expect.any(Number)));
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["nested/photo-2.png"]));
    expect(host.querySelector('[data-duplicate-asset-merge="photo-copy.png"]')).toBeNull();
  } finally { dispose(); }
});

it("handles all duplicate copies under a block in one action", async () => {
  let groups = [duplicateGroup()].map((group) => ({
    ...group,
    copies: group.copies.map((copy) => copy.name === "photo-copy.png"
      ? { ...copy, referenced: true, referenced_by: [{ name: "Other", kind: "page" as const }] }
      : copy),
  }));
  vi.spyOn(backend(), "listDuplicateAssets").mockImplementation(async () => groups);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const trash = vi.spyOn(backend(), "trashAsset").mockImplementation(async (name: string) => {
    groups = groups.map((group) => ({
      ...group,
      copies: group.copies.filter((copy) => copy.name !== name),
    }));
    return "trashed" as const;
  });
  const merge = vi.spyOn(backend(), "mergeDuplicateAssets").mockImplementation(async (keeper, duplicates) => {
    groups = groups.map((group) => ({
      ...group,
      copies: group.copies.filter((copy) => !duplicates.includes(copy.name)),
    }));
    return {
      keeper,
      rewrittenPages: 1,
      rewrittenLinks: 2,
      trashed: duplicates,
      kept: [],
      failed: [],
    };
  });
  const { host, dispose } = mountBlock("![photo](../assets/photo.png)");
  try {
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["photo-copy.png", "nested/photo-2.png"]));
    const all = host.querySelector<HTMLButtonElement>("[data-duplicate-assets-process-all]")!;
    expect(all.textContent).toBe("Handle all");
    all.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0]).toBe(
      "Handle all 1 unreferenced copy and merge 1 referenced copy? Removed copies move to the recoverable trash and links in all pages are rewritten.",
    );
    expect(confirm.mock.calls[0][1]).toMatchObject({ okLabel: "Handle all", cancelLabel: "Cancel" });
    await vi.waitFor(() => expect(trash).toHaveBeenCalledWith("nested/photo-2.png", expect.anything()));
    await vi.waitFor(() => expect(merge).toHaveBeenCalledWith("photo.png", ["photo-copy.png"], expect.any(Number)));
    await vi.waitFor(() => expect(host.querySelector("[data-block-duplicate-assets]")).toBeNull());
    expect(toasts().some((toast) =>
      toast.kind === "success" && toast.message.includes("Handled 2 duplicate copies")
    )).toBe(true);
  } finally { dispose(); }
});

it("does not handle duplicate copies when the block confirmation is cancelled", async () => {
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([duplicateGroup()]);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(false);
  const trash = vi.spyOn(backend(), "trashAsset");
  const merge = vi.spyOn(backend(), "mergeDuplicateAssets");
  const { host, dispose } = mountBlock("![photo](../assets/photo.png)");
  try {
    await vi.waitFor(() => expect(chipNames(host)).toEqual(["photo-copy.png", "nested/photo-2.png"]));
    host.querySelector<HTMLButtonElement>("[data-duplicate-assets-process-all]")!.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0]).toBe("Move 2 unreferenced duplicate copies to the recoverable trash?");
    await Promise.resolve();
    expect(trash).not.toHaveBeenCalled();
    expect(merge).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLButtonElement>("[data-duplicate-assets-process-all]")?.textContent).toBe("Handle all");
  } finally { dispose(); }
});

it("shows the first 8 duplicate resources under a block and expands or collapses the rest", async () => {
  const group: DuplicateAssetGroup = {
    hash: "ee".repeat(32),
    size: 10,
    wasted_bytes: 90,
    copies: [
      { name: "many-source.png", size: 10, modified: null, referenced: true, referenced_by: [{ name: "P", kind: "page" }] },
      ...Array.from({ length: 9 }, (_, index) => ({
        name: `many-copy-${index + 1}.png`, size: 10, modified: null, referenced: false, referenced_by: [],
      })),
    ],
  };
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([group]);
  const { host, dispose } = mountBlock("![many](../assets/many-source.png)");
  try {
    await vi.waitFor(() => expect(chipNames(host)).toHaveLength(8));
    expect(chipNames(host)).toEqual(Array.from({ length: 8 }, (_, index) => `many-copy-${index + 1}.png`));
    const toggle = host.querySelector<HTMLButtonElement>("[data-duplicate-assets-toggle]")!;
    expect(toggle.textContent).toBe("Show 1 more");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await vi.waitFor(() => expect(chipNames(host)).toHaveLength(9));
    expect(toggle.textContent).toBe("Show less");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    toggle.click();
    await vi.waitFor(() => expect(chipNames(host)).toHaveLength(8));
    expect(toggle.textContent).toBe("Show 1 more");
    // "Handle all" still covers every copy, not only the visible eight.
    const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
    const trash = vi.spyOn(backend(), "trashAsset").mockResolvedValue("trashed" as const);
    host.querySelector<HTMLButtonElement>("[data-duplicate-assets-process-all]")!.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(9));
  } finally { dispose(); }
});

it("hides duplicate groups ignored in Settings", async () => {
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([duplicateGroup()]);
  ignoreDuplicateGroup(["photo.png", "photo-copy.png", "nested/photo-2.png"]);
  const { host, dispose } = mountBlock("![photo](../assets/photo.png)");
  try {
    await vi.waitFor(() => expect(backend().listDuplicateAssets).toHaveBeenCalled());
    await Promise.resolve();
    expect(host.querySelector("[data-block-duplicate-assets]")).toBeNull();
  } finally { dispose(); }
});