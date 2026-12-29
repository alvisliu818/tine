import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { closeSettings, openDuplicateAssetSettings, openSettings } from "../ui";
import { bumpGraphEpoch, setGraphMeta } from "../graphSession";
import { resetTabsToJournals, route } from "../router";
import { setToasts, toasts } from "../toasts";
import { duplicateGroupKeyForCopies, ignoreDuplicateGroup, unignoreAllDuplicateGroups } from "../duplicateAssetsIgnored";
import { ignoreBlankDuplicates, resetSimilarSettingsForTests, similarRowVisible } from "../similarSettings";
import type { DuplicateAssetGroup } from "../types";

const flush = vi.hoisted(() => vi.fn());
vi.mock("../document", async (importOriginal) => ({
  ...await importOriginal<typeof import("../document")>(), flushAll: flush,
}));

import { Settings } from "./Settings";

const EMPTY_TRASH = { count: 0, bytes: 0, pages: 0, journals: 0, conflicts: 0, other: 0 };

const REFERENCED_GROUP: DuplicateAssetGroup = {
  hash: "aa".repeat(32),
  size: 100,
  wasted_bytes: 100,
  copies: [
    { name: "photo.png", size: 100, modified: 1_700_000_000, referenced: true, referenced_by: [{ name: "Notes", kind: "page" }] },
    { name: "photo-copy.png", size: 100, modified: null, referenced: false, referenced_by: [] },
  ],
};

const UNREFERENCED_GROUP: DuplicateAssetGroup = {
  hash: "bb".repeat(32),
  size: 50,
  wasted_bytes: 100,
  copies: [
    { name: "a.png", size: 50, modified: null, referenced: false, referenced_by: [] },
    { name: "b.png", size: 50, modified: null, referenced: false, referenced_by: [] },
    { name: "c.png", size: 50, modified: null, referenced: false, referenced_by: [] },
  ],
};

const FULLY_REFERENCED_GROUP: DuplicateAssetGroup = {
  hash: "cc".repeat(32),
  size: 25,
  wasted_bytes: 25,
  copies: [
    { name: "ref-one.png", size: 25, modified: null, referenced: true, referenced_by: [{ name: "Notes", kind: "page" }] },
    { name: "ref-two.png", size: 25, modified: null, referenced: true, referenced_by: [{ name: "Other", kind: "page" }] },
  ],
};

const MANY_REFS_GROUP: DuplicateAssetGroup = {
  hash: "dd".repeat(32),
  size: 10,
  wasted_bytes: 10,
  copies: [
    {
      name: "many.png", size: 10, modified: null, referenced: true,
      referenced_by: Array.from({ length: 12 }, (_, index) => ({ name: `Page ${index + 1}`, kind: "page" as const })),
    },
    { name: "many-copy.png", size: 10, modified: null, referenced: false, referenced_by: [] },
  ],
};

afterEach(() => {
  closeSettings();
  unignoreAllDuplicateGroups();
  setGraphMeta(null);
  resetTabsToJournals();
  setToasts([]);
  vi.restoreAllMocks();
  localStorage.clear();
  document.body.innerHTML = "";
});

function mount() {
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  return { root, dispose };
}

function scanButton(root: HTMLElement) {
  return root.querySelector<HTMLButtonElement>('[data-setting-id="settings-duplicate-assets"] button');
}

async function scanGroups(root: HTMLElement, groups: DuplicateAssetGroup[]) {
  flush.mockResolvedValue(true);
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue(groups);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  openSettings("files");
  await vi.waitFor(() => expect(scanButton(root)).toBeDefined());
  scanButton(root)!.click();
  await vi.waitFor(() => expect(root.textContent).toContain(groups[0].copies[0].name));
}

it("merges a duplicate group into the chosen keeper with link rewriting", async () => {
  flush.mockResolvedValue(true);
  const scan = vi.spyOn(backend(), "listDuplicateAssets")
    .mockResolvedValueOnce([FULLY_REFERENCED_GROUP])
    .mockResolvedValue([]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const merge = vi.spyOn(backend(), "mergeDuplicateAssets").mockResolvedValue({
    keeper: "ref-two.png",
    rewrittenPages: 1,
    rewrittenLinks: 1,
    trashed: ["ref-one.png"],
    kept: [],
    failed: [],
  });
  const { root, dispose } = mount();
  try {
    openSettings("files");
    await vi.waitFor(() => expect(scanButton(root)).toBeDefined());
    scanButton(root)!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("ref-one.png"));
    const select = root.querySelector<HTMLSelectElement>(".settings-dup-merge-select")!;
    expect(select.value).toBe("ref-one.png");
    const rowFor = (name: string) => [...root.querySelectorAll<HTMLElement>(".settings-duplicate-row")]
      .find((row) => row.textContent?.includes(name))!;
    expect(rowFor("ref-one.png").textContent).toContain("Merge keeper");
    expect(rowFor("ref-one.png").classList.contains("merge-keeper")).toBe(true);
    expect(rowFor("ref-two.png").textContent).not.toContain("Merge keeper");
    select.value = "ref-two.png";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(rowFor("ref-two.png").textContent).toContain("Merge keeper"));
    expect(rowFor("ref-two.png").classList.contains("merge-keeper")).toBe(true);
    expect(rowFor("ref-one.png").textContent).not.toContain("Merge keeper");
    const button = root.querySelector<HTMLButtonElement>(".settings-dup-merge-btn")!;
    expect(button.textContent).toBe("Merge & rewrite links");
    button.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    const message = confirm.mock.calls[0][0];
    expect(message).toBe("Merge 1 duplicate copy into “ref-two.png” and rewrite links in 1 page?");
    expect(confirm.mock.calls[0][1]).toMatchObject({ okLabel: "Merge", cancelLabel: "Cancel" });
    await vi.waitFor(() => expect(merge).toHaveBeenCalledWith("ref-two.png", ["ref-one.png"], expect.any(Number)));
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(toasts().some((toast) => toast.message.includes("Kept ref-two.png"))).toBe(true));
    await vi.waitFor(() => expect(root.textContent).toContain("No duplicate media"));
  } finally { dispose(); }
});

it("does not merge a single duplicate group when confirmation is cancelled", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(false);
    const merge = vi.spyOn(backend(), "mergeDuplicateAssets");
    root.querySelector<HTMLButtonElement>(".settings-dup-merge-btn")!.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0]).toContain("1 duplicate copy");
    expect(confirm.mock.calls[0][0]).toContain("photo.png");
    await Promise.resolve();
    expect(merge).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("uses trash wording when a single merge group has no referring pages", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [UNREFERENCED_GROUP]);
    const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
    const merge = vi.spyOn(backend(), "mergeDuplicateAssets").mockResolvedValue({
      keeper: "a.png", rewrittenPages: 0, rewrittenLinks: 0, trashed: ["b.png", "c.png"], kept: [], failed: [],
    });
    root.querySelector<HTMLButtonElement>(".settings-dup-merge-btn")!.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0]).toBe("Move 2 duplicate copies to trash and keep “a.png”?");
    await vi.waitFor(() => expect(merge).toHaveBeenCalledWith("a.png", ["b.png", "c.png"], expect.any(Number)));
  } finally { dispose(); }
});

it("merges every duplicate group in sequence and rescans after confirmation", async () => {
  flush.mockResolvedValue(true);
  const scan = vi.spyOn(backend(), "listDuplicateAssets")
    .mockResolvedValueOnce([REFERENCED_GROUP, FULLY_REFERENCED_GROUP])
    .mockResolvedValue([]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const merge = vi.spyOn(backend(), "mergeDuplicateAssets")
    .mockResolvedValueOnce({
      keeper: "photo.png", rewrittenPages: 1, rewrittenLinks: 1,
      trashed: ["photo-copy.png"], kept: [], failed: [],
    })
    .mockResolvedValueOnce({
      keeper: "ref-one.png", rewrittenPages: 1, rewrittenLinks: 1,
      trashed: ["ref-two.png"], kept: [], failed: [],
    });
  const { root, dispose } = mount();
  try {
    openSettings("files");
    await vi.waitFor(() => expect(scanButton(root)).toBeDefined());
    scanButton(root)!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("ref-two.png"));
    const mergeAll = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Merge all groups (2)")!;
    expect(mergeAll).toBeDefined();
    mergeAll.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0]).toContain("2 duplicate groups");
    await vi.waitFor(() => expect(merge).toHaveBeenCalledTimes(2));
    expect(merge.mock.calls[0]).toEqual(["photo.png", ["photo-copy.png"], expect.any(Number)]);
    expect(merge.mock.calls[1]).toEqual(["ref-one.png", ["ref-two.png"], expect.any(Number)]);
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(root.textContent).toContain("No duplicate media"));
    expect(toasts().some((toast) => toast.kind === "success" && toast.message.includes("Merged 2 duplicate groups"))).toBe(true);
  } finally { dispose(); }
});

it("keeps merging remaining duplicate groups when one group fails", async () => {
  flush.mockResolvedValue(true);
  vi.spyOn(backend(), "listDuplicateAssets")
    .mockResolvedValueOnce([REFERENCED_GROUP, FULLY_REFERENCED_GROUP])
    .mockResolvedValue([]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  const merge = vi.spyOn(backend(), "mergeDuplicateAssets")
    .mockRejectedValueOnce(new Error("disk busy"))
    .mockResolvedValueOnce({
      keeper: "ref-one.png", rewrittenPages: 0, rewrittenLinks: 0,
      trashed: ["ref-two.png"], kept: [], failed: [],
    });
  const { root, dispose } = mount();
  try {
    openSettings("files");
    await vi.waitFor(() => expect(scanButton(root)).toBeDefined());
    scanButton(root)!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("ref-two.png"));
    ([...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Merge all groups (2)")!).click();
    await vi.waitFor(() => expect(merge).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(toasts().some((toast) => toast.kind === "error" && toast.message.includes("Couldn't merge 1 duplicate copies"))).toBe(true));
  } finally { dispose(); }
});

it("shows merge-all progress and finishes after Settings closes", async () => {
  flush.mockResolvedValue(true);
  vi.spyOn(backend(), "listDuplicateAssets")
    .mockResolvedValueOnce([REFERENCED_GROUP, FULLY_REFERENCED_GROUP])
    .mockResolvedValue([]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  vi.spyOn(backend(), "confirm").mockResolvedValue(true);
  let finishFirst!: (value: {
    keeper: string; rewrittenPages: number; rewrittenLinks: number;
    trashed: string[]; kept: string[]; failed: string[];
  }) => void;
  const merge = vi.spyOn(backend(), "mergeDuplicateAssets")
    .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
    .mockResolvedValueOnce({
      keeper: "ref-one.png", rewrittenPages: 0, rewrittenLinks: 0,
      trashed: ["ref-two.png"], kept: [], failed: [],
    });
  const { root, dispose } = mount();
  try {
    openSettings("files");
    await vi.waitFor(() => expect(scanButton(root)).toBeDefined());
    scanButton(root)!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("ref-two.png"));
    ([...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Merge all groups (2)")!).click();
    await vi.waitFor(() => expect(merge).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(root.textContent).toContain("Merging duplicate groups… 0 / 2"));
    closeSettings();
    await vi.waitFor(() => expect(root.textContent).not.toContain("Merge all groups"));
    finishFirst({
      keeper: "photo.png", rewrittenPages: 1, rewrittenLinks: 1,
      trashed: ["photo-copy.png"], kept: [], failed: [],
    });
    await vi.waitFor(() => expect(merge).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(toasts().some((toast) => toast.kind === "success" && toast.message.includes("Merged 2 duplicate groups"))).toBe(true));
  } finally { dispose(); }
});

it("does not merge duplicate groups when the confirmation is cancelled", async () => {
  flush.mockResolvedValue(true);
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([REFERENCED_GROUP]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  const confirm = vi.spyOn(backend(), "confirm").mockResolvedValue(false);
  const merge = vi.spyOn(backend(), "mergeDuplicateAssets");
  const { root, dispose } = mount();
  try {
    openSettings("files");
    await vi.waitFor(() => expect(scanButton(root)).toBeDefined());
    scanButton(root)!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("photo-copy.png"));
    ([...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Merge all groups (1)")!).click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(merge).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("scans duplicate assets automatically when opened from a block duplicate row", async () => {
  flush.mockResolvedValue(true);
  const scan = vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([REFERENCED_GROUP]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  const { root, dispose } = mount();
  try {
    openDuplicateAssetSettings();
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(root.textContent).toContain("photo-copy.png"));
  } finally { dispose(); }
});

it("shows only the duplicate group requested from a block until the user shows all groups", async () => {
  flush.mockResolvedValue(true);
  const scan = vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([REFERENCED_GROUP, UNREFERENCED_GROUP]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  const { root, dispose } = mount();
  try {
    openDuplicateAssetSettings({ groupKeys: [duplicateGroupKeyForCopies(REFERENCED_GROUP.copies)] });
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1));
    expect(root.textContent).toContain("photo.png");
    expect(root.textContent).not.toContain("a.png");
    expect(root.querySelector("[data-dup-group-scope]")?.textContent)
      .toContain("Showing only the specified duplicate group");
    expect(root.querySelector("[data-dup-scope-hint]")).toBeNull();
    const buttons = () => [...root.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons().find((button) => button.textContent === "Merge all groups (1)")).toBeTruthy();
    const clear = root.querySelector<HTMLButtonElement>("[data-dup-group-scope-clear]")!;
    expect(clear.textContent).toBe("Show all duplicate groups");
    clear.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(2));
    expect(root.querySelector("[data-dup-group-scope]")).toBeNull();
    expect(buttons().find((button) => button.textContent === "Merge all groups (2)")).toBeTruthy();
  } finally { dispose(); }
});

it("focuses a single duplicate group from its header and clears active filters", async () => {
  flush.mockResolvedValue(true);
  const secondGroup: DuplicateAssetGroup = {
    hash: "ab".repeat(16),
    size: 20,
    wasted_bytes: 20,
    copies: [
      { name: "alpha.png", size: 20, modified: null, referenced: false, referenced_by: [] },
      { name: "alpha-copy.png", size: 20, modified: null, referenced: false, referenced_by: [] },
    ],
  };
  vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([REFERENCED_GROUP, secondGroup]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP, secondGroup]);
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(2);
    const search = root.querySelector<HTMLInputElement>(".settings-dup-search")!;
    search.value = "alpha";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1));
    const focusButton = root.querySelector<HTMLButtonElement>("[data-dup-group-focus]")!;
    expect(focusButton.textContent).toBe("Show only this group");
    focusButton.click();
    await vi.waitFor(() => expect(root.querySelector("[data-dup-group-scope]")).toBeTruthy());
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1);
    expect(root.textContent).toContain("alpha.png");
    expect(search.value).toBe("");
    expect(root.querySelector("[data-dup-clear-filters]")).toBeNull();
    expect(root.querySelector("[data-dup-group-focus]")).toBeNull();
    expect(root.querySelector("[data-dup-group-scope]")?.textContent)
      .toContain("Showing only the specified duplicate group");
    (root.querySelector("[data-dup-group-scope-clear]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(2));
    expect(root.querySelector("[data-dup-group-scope]")).toBeNull();
  } finally { dispose(); }
});

it("does not scan duplicate assets when pending edits fail to flush", async () => {
  flush.mockResolvedValue(false);
  const scan = vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([]);
  const { root, dispose } = mount();
  try {
    openSettings("files");
    await vi.waitFor(() => expect(scanButton(root)).toBeDefined());
    scanButton(root)!.click();
    await vi.waitFor(() => expect(flush).toHaveBeenCalled());
    expect(scan).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("lists duplicate groups with reference badges, referring page links and safe cleanup actions", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP, UNREFERENCED_GROUP]);
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(2);
    expect(root.textContent).toContain("3 cleanable copies");
    const referencedRow = [...root.querySelectorAll(".settings-duplicate-row")]
      .find((row) => row.textContent?.includes("photo.png"))!;
    expect(referencedRow.textContent).toContain("Referenced");
    expect(referencedRow.textContent).toContain("Notes");
    expect(referencedRow.querySelector(".settings-dup-page-link")).toBeTruthy();
    expect(referencedRow.querySelector("button.settings-btn")).toBeNull();

    const copyRow = [...root.querySelectorAll(".settings-duplicate-row")]
      .find((row) => row.textContent?.includes("photo-copy.png"))!;
    expect(copyRow.textContent).toContain("Unreferenced");
    expect(copyRow.querySelector<HTMLButtonElement>("button.settings-btn")?.textContent).toBe("Trash");

    const keepRow = [...root.querySelectorAll(".settings-duplicate-row")]
      .find((row) => row.textContent?.includes("a.png"))!;
    expect(keepRow.textContent).toContain("Keep");
    expect(keepRow.querySelector("button.settings-btn")).toBeNull();
    const bRow = [...root.querySelectorAll(".settings-duplicate-row")]
      .find((row) => row.textContent?.includes("b.png"))!;
    expect(bRow.querySelector<HTMLButtonElement>("button.settings-btn")?.textContent).toBe("Trash");
  } finally { dispose(); }
});

it("filters duplicate groups by file name and cleanup availability", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP, UNREFERENCED_GROUP, FULLY_REFERENCED_GROUP]);
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(3);
    expect(root.querySelector("[data-dup-filter='all']")?.textContent).toContain("(3)");
    expect(root.querySelector("[data-dup-filter='cleanable']")?.textContent).toContain("(2)");
    expect(root.querySelector("[data-dup-filter='referenced']")?.textContent).toContain("(1)");

    const search = root.querySelector<HTMLInputElement>(".settings-dup-search")!;
    search.value = "photo";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1));
    expect(root.textContent).toContain("photo-copy.png");
    expect(root.textContent).not.toContain("ref-one.png");
    expect(root.querySelector("[data-dup-filter='all']")?.textContent).toContain("(1)");
    expect(root.querySelector("[data-dup-filter='cleanable']")?.textContent).toContain("(1)");
    expect(root.querySelector("[data-dup-filter='referenced']")?.textContent).toContain("(0)");

    (root.querySelector("[data-dup-filter='referenced']") as HTMLElement).click();
    await vi.waitFor(() => expect(root.textContent).toContain("No duplicate groups match this filter."));
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(0);

    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1));
    expect(root.textContent).toContain("ref-one.png");

    (root.querySelector("[data-dup-filter='cleanable']") as HTMLElement).click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(2));
    expect(root.querySelector("[data-dup-filter='cleanable']")?.getAttribute("aria-pressed")).toBe("true");
  } finally { dispose(); }
});

it("filters duplicate groups by referring page name", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP, UNREFERENCED_GROUP, FULLY_REFERENCED_GROUP]);
    const search = root.querySelector<HTMLInputElement>(".settings-dup-search")!;
    search.value = "other";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1));
    expect(root.textContent).toContain("ref-one.png");
    expect(root.textContent).toContain("ref-two.png");
    expect(root.textContent).not.toContain("photo-copy.png");
  } finally { dispose(); }
});

it("filters duplicate groups by file type", async () => {
  const makeGroup = (hashChar: string, names: string[]): DuplicateAssetGroup => ({
    hash: hashChar.repeat(32),
    size: 10,
    wasted_bytes: 10,
    copies: names.map((name) => ({ name, size: 10, modified: null, referenced: false, referenced_by: [] })),
  });
  const groups = [
    REFERENCED_GROUP,
    makeGroup("11", ["doc.pdf", "doc-copy.pdf"]),
    makeGroup("22", ["voice.mp3", "voice-copy.wav"]),
    makeGroup("33", ["notes.txt", "notes-copy.txt"]),
  ];
  const { root, dispose } = mount();
  try {
    await scanGroups(root, groups);
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(4);
    const select = root.querySelector<HTMLSelectElement>("[data-dup-kind]")!;
    expect(select.getAttribute("aria-label")).toBe("Filter duplicate groups by file type");
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "All types", "Images", "Videos", "Audio", "PDF", "Other",
    ]);
    const choose = async (value: string) => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    };
    await choose("image");
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1));
    expect(root.textContent).toContain("photo.png");
    expect(root.querySelector("[data-dup-filter='all']")?.textContent).toContain("(1)");
    expect(root.querySelector("[data-dup-filter='cleanable']")?.textContent).toContain("(1)");
    expect(root.querySelector("[data-dup-filter='referenced']")?.textContent).toContain("(0)");
    expect(root.querySelector("[data-dup-scope-hint]")).toBeTruthy();
    await choose("pdf");
    await vi.waitFor(() => expect(root.textContent).toContain("doc.pdf"));
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1);
    await choose("audio");
    await vi.waitFor(() => expect(root.textContent).toContain("voice.mp3"));
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1);
    await choose("other");
    await vi.waitFor(() => expect(root.textContent).toContain("notes.txt"));
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1);
    await choose("video");
    await vi.waitFor(() => expect(root.textContent).toContain("No duplicate groups match this filter."));
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(0);
    expect(root.querySelector("[data-dup-filter='all']")?.textContent).toContain("(0)");
    expect(root.querySelector("[data-dup-filter='cleanable']")?.textContent).toContain("(0)");
    expect(root.querySelector("[data-dup-filter='referenced']")?.textContent).toContain("(0)");
    await choose("all");
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(4));
    expect(root.querySelector("[data-dup-filter='all']")?.textContent).toContain("(4)");
    expect(root.querySelector("[data-dup-scope-hint]")).toBeNull();

    const search = root.querySelector<HTMLInputElement>(".settings-dup-search")!;
    search.value = "voice";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await choose("audio");
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1));
    expect(root.querySelector("[data-dup-clear-filters]")).toBeTruthy();
    (root.querySelector("[data-dup-clear-filters]") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(4));
    expect(search.value).toBe("");
    expect(select.value).toBe("all");
    expect(root.querySelector("[data-dup-filter='all']")?.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector("[data-dup-scope-hint]")).toBeNull();
    expect(root.querySelector("[data-dup-clear-filters]")).toBeNull();
  } finally { dispose(); }
});

it("scopes bulk duplicate actions to the groups shown by the current search and filter", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP, UNREFERENCED_GROUP, FULLY_REFERENCED_GROUP]);
    vi.spyOn(backend(), "onAssetTrashProgress").mockResolvedValue(() => {});
    const trash = vi.spyOn(backend(), "trashOrphanAssets").mockResolvedValue({
      moved: 1, kept: 0, failed: 0, processed: 1,
    });
    const search = root.querySelector<HTMLInputElement>(".settings-dup-search")!;
    search.value = "photo";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1));
    expect(root.querySelector("[data-dup-scope-hint]")?.textContent)
      .toBe("Bulk actions apply to the 1 duplicate groups shown by the current search and filter.");
    const buttons = () => [...root.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons().find((button) => button.textContent === "Merge all groups (1)")).toBeTruthy();
    const clean = buttons().find((button) => button.textContent === "Clean redundant copies (1)")!;
    clean.click();
    await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(1));
    expect(trash.mock.calls[0][0]).toEqual(["photo-copy.png"]);
  } finally { dispose(); }
});

it("shows 20 ignored duplicate groups at first and restores all with undo", async () => {
  for (let i = 0; i < 21; i++) {
    ignoreDuplicateGroup([`dup-${i}-a.png`, `dup-${i}-b.png`]);
  }
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    const openIgnored = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Ignored duplicate groups (21)")!;
    openIgnored.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(20));
    const toggle = root.querySelector<HTMLButtonElement>("[data-dup-ignored-toggle]")!;
    expect(toggle.textContent).toBe("Show remaining 1");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(21));
    expect(toggle.textContent).toBe("Show less");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(20));

    expect(root.textContent).toContain("Ignored duplicate groups (21)");
    const restoreAll = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Restore all (21)")!;
    expect(restoreAll).toBeTruthy();
    restoreAll.click();
    await vi.waitFor(() => expect(root.textContent).not.toContain("Ignored duplicate groups"));
    const toast = toasts().find((entry) => entry.action)!;
    expect(toast.message).toBe("Restored 21 ignored duplicate groups.");
    toast.action!.run();
    await vi.waitFor(() => expect(root.textContent).toContain("Ignored duplicate groups (21)"));
  } finally { dispose(); }
});

it("searches ignored duplicate groups by file name and shows an empty state", async () => {
  for (let i = 0; i < 21; i++) {
    ignoreDuplicateGroup([`dup-${i}-a.png`, `dup-${i}-b.png`]);
  }
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    const openIgnored = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Ignored duplicate groups (21)")!;
    openIgnored.click();
    const search = root.querySelector<HTMLInputElement>("[data-dup-ignored-search]")!;
    expect(search.placeholder).toBe("Search ignored duplicate groups by file name");
    expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(20);
    expect(root.querySelector<HTMLButtonElement>("[data-dup-ignored-toggle]")?.textContent).toBe("Show remaining 1");
    // Expand first, then confirm search resets expansion back to the first page.
    root.querySelector<HTMLButtonElement>("[data-dup-ignored-toggle]")!.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(21));
    search.value = "DUP-20-B";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(1));
    expect(root.querySelector(".settings-duplicate-ignored-row")?.textContent).toContain("dup-20-b.png");
    expect(root.querySelector("[data-dup-ignored-toggle]")).toBeNull();
    search.value = "missing-file";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(0));
    expect(root.querySelector(".settings-dup-ignored-empty")?.textContent).toBe("No ignored duplicate groups match this search.");
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(20));
    expect(root.querySelector<HTMLButtonElement>("[data-dup-ignored-toggle]")?.textContent).toBe("Show remaining 1");
  } finally { dispose(); }
});

it("restores only ignored duplicate groups matching the search and supports undo", async () => {
  for (let i = 0; i < 3; i++) {
    ignoreDuplicateGroup([`match-${i}-a.png`, `match-${i}-b.png`]);
  }
  for (let i = 0; i < 18; i++) {
    ignoreDuplicateGroup([`keep-${i}-a.png`, `keep-${i}-b.png`]);
  }
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    const openIgnored = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Ignored duplicate groups (21)")!;
    openIgnored.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(20));
    expect(root.querySelector("[data-dup-ignored-restore-shown]")).toBeNull();
    const search = root.querySelector<HTMLInputElement>("[data-dup-ignored-search]")!;
    search.value = "match";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(3));
    const restoreShown = root.querySelector<HTMLButtonElement>("[data-dup-ignored-restore-shown]")!;
    expect(restoreShown.textContent).toBe("Restore shown (3)");
    restoreShown.click();
    await vi.waitFor(() => expect(root.textContent).toContain("Ignored duplicate groups (18)"));
    expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(18);
    expect(root.querySelector("[data-dup-ignored-restore-shown]")).toBeNull();
    expect(root.querySelector("[data-dup-ignored-search]")).toBeNull();
    const saved = JSON.parse(localStorage.getItem("tine.duplicateAssetsIgnored")!);
    const rows = Object.values(saved)[0] as { names: string[] }[];
    expect(rows).toHaveLength(18);
    expect(rows.some((row) => row.names.some((name) => name.startsWith("match-")))).toBe(false);
    const toast = toasts().find((entry) => entry.action)!;
    expect(toast.message).toBe("Restored 3 ignored duplicate groups.");
    toast.action!.run();
    await vi.waitFor(() => expect(root.textContent).toContain("Ignored duplicate groups (21)"));
    expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(20);
    expect(root.querySelector<HTMLInputElement>("[data-dup-ignored-search]")?.value).toBe("");
  } finally { dispose(); }
});

it("shows 50 duplicate groups at first and expands or collapses the rest", async () => {
  const groups: DuplicateAssetGroup[] = Array.from({ length: 51 }, (_, index) => ({
    hash: index.toString(16).padStart(64, "0"),
    size: 10,
    wasted_bytes: 10,
    copies: [
      { name: `group-${index}-a.png`, size: 10, modified: null, referenced: false, referenced_by: [] },
      { name: `group-${index}-b.png`, size: 10, modified: null, referenced: false, referenced_by: [] },
    ],
  }));
  const { root, dispose } = mount();
  try {
    await scanGroups(root, groups);
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(50);
    const toggle = root.querySelector<HTMLButtonElement>("[data-dup-groups-toggle]")!;
    expect(toggle.textContent).toBe("Show 1 more duplicate groups");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(51));
    expect(toggle.textContent).toBe("Show less");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(50));
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(51));
    (root.querySelector("[data-dup-filter='cleanable']") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(50));
    expect(toggle.textContent).toBe("Show 1 more duplicate groups");
  } finally { dispose(); }
});

it("reveals large duplicate group lists in batches of 50 before collapsing", async () => {
  const groups: DuplicateAssetGroup[] = Array.from({ length: 130 }, (_, index) => ({
    hash: index.toString(16).padStart(64, "0"),
    size: 10,
    wasted_bytes: 10,
    copies: [
      { name: `batch-${index}-a.png`, size: 10, modified: null, referenced: false, referenced_by: [] },
      { name: `batch-${index}-b.png`, size: 10, modified: null, referenced: false, referenced_by: [] },
    ],
  }));
  const { root, dispose } = mount();
  try {
    await scanGroups(root, groups);
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(50);
    const toggle = root.querySelector<HTMLButtonElement>("[data-dup-groups-toggle]")!;
    expect(toggle.textContent).toBe("Show 50 more duplicate groups");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(100));
    expect(toggle.textContent).toBe("Show 30 more duplicate groups");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(130));
    expect(toggle.textContent).toBe("Show less");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(50));
    expect(toggle.textContent).toBe("Show 50 more duplicate groups");
  } finally { dispose(); }
});

it("shows the first 8 copies of a duplicate group and expands the rest", async () => {
  const copies = Array.from({ length: 12 }, (_, index) => ({
    name: `copy-${index + 1}.png`, size: 10, modified: null, referenced: false, referenced_by: [],
  }));
  const group: DuplicateAssetGroup = {
    hash: "ee".repeat(32),
    size: 10,
    wasted_bytes: 110,
    copies,
  };
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [group]);
    expect(root.querySelectorAll(".settings-duplicate-row")).toHaveLength(8);
    expect(root.textContent).toContain("Clean redundant copies (11)");
    const toggle = root.querySelector<HTMLButtonElement>("[data-dup-copies-toggle]")!;
    expect(toggle.textContent).toBe("Show 4 more copies");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-row")).toHaveLength(12));
    expect(toggle.textContent).toBe("Show less");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-row")).toHaveLength(8));
    expect(toggle.textContent).toBe("Show 4 more copies");
  } finally { dispose(); }
});

it("shows the first 8 referring pages of a duplicate copy and expands the rest", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [MANY_REFS_GROUP]);
    expect(root.querySelectorAll(".settings-dup-page-link")).toHaveLength(8);
    const toggle = root.querySelector<HTMLButtonElement>("[data-dup-ref-toggle]")!;
    expect(toggle.textContent).toBe("Show 4 more pages");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-dup-page-link")).toHaveLength(12));
    expect(toggle.textContent).toBe("Show less");
    toggle.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-dup-page-link")).toHaveLength(8));
  } finally { dispose(); }
});

it("reveals a duplicate asset in the file manager", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    const reveal = vi.spyOn(backend(), "revealAsset").mockResolvedValue();
    const row = [...root.querySelectorAll(".settings-duplicate-row")]
      .find((item) => item.textContent?.includes("photo-copy.png"))!;
    const button = row.querySelector<HTMLButtonElement>(".settings-dup-reveal")!;
    expect(button.getAttribute("aria-label")).toBe("Show in file manager");
    button.click();
    await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith("photo-copy.png", expect.any(Number)));
  } finally { dispose(); }
});

it("sorts duplicate groups by file size, copy count or name", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP, UNREFERENCED_GROUP, FULLY_REFERENCED_GROUP]);
    const sort = root.querySelector<HTMLSelectElement>(".settings-dup-sort")!;
    expect(sort.getAttribute("aria-label")).toBe("Sort duplicate groups");
    const firstGroup = () => root.querySelector(".settings-duplicate-group")!.textContent ?? "";
    sort.value = "size";
    sort.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(firstGroup()).toContain("photo.png"));
    sort.value = "copies";
    sort.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(firstGroup()).toContain("a.png"));
    sort.value = "name";
    sort.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(firstGroup()).toContain("a.png"));
    expect([...root.querySelectorAll(".settings-duplicate-group")].map((group) => group.textContent).join("\n"))
      .toMatch(/a\.png[\s\S]*photo\.png[\s\S]*ref-one\.png/);
    sort.value = "default";
    sort.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(firstGroup()).toContain("photo.png"));
  } finally { dispose(); }
});

it("ignores the duplicate groups shown by the filter with one undo", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP, FULLY_REFERENCED_GROUP, UNREFERENCED_GROUP]);
    const search = root.querySelector<HTMLInputElement>(".settings-dup-search")!;
    search.value = "notes";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(2));
    const ignore = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Ignore shown (2)")!;
    ignore.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(0));
    expect(root.textContent).toContain("Ignored duplicate groups (2)");
    const toast = toasts().find((entry) => entry.action)!;
    expect(toast.message).toBe("Ignored 2 duplicate groups.");
    toast.action!.run();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(2));
  } finally { dispose(); }
});

it("opens a referring page and closes Settings", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    root.querySelector<HTMLButtonElement>(".settings-dup-page-link")!.click();
    await vi.waitFor(() => expect(route()).toMatchObject({ kind: "page", name: "Notes" }));
    await vi.waitFor(() => expect(root.textContent).not.toContain("Duplicate assets"));
  } finally { dispose(); }
});

it("trashes one unreferenced copy and removes a group that drops below two copies", async () => {
  const trash = vi.spyOn(backend(), "trashAsset").mockResolvedValue("trashed");
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    const copyRow = [...root.querySelectorAll(".settings-duplicate-row")]
      .find((row) => row.textContent?.includes("photo-copy.png"))!;
    copyRow.querySelector<HTMLButtonElement>("button.settings-btn")!.click();
    await vi.waitFor(() => expect(trash).toHaveBeenCalledWith("photo-copy.png", expect.anything()));
    await vi.waitFor(() => expect(root.textContent).not.toContain("photo-copy.png"));
    expect(root.textContent).not.toContain("photo.png");
    expect(toasts().some((toast) => toast.kind === "success" && toast.message.includes("Moved photo-copy.png to trash"))).toBe(true);
  } finally { dispose(); }
});

it("cleans only safe redundant copies in one background job and rescans both inventories", async () => {
  flush.mockResolvedValue(true);
  vi.spyOn(backend(), "listDuplicateAssets")
    .mockResolvedValueOnce([REFERENCED_GROUP, UNREFERENCED_GROUP])
    .mockResolvedValue([]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  vi.spyOn(backend(), "onAssetTrashProgress").mockResolvedValue(() => {});
  const trash = vi.spyOn(backend(), "trashOrphanAssets").mockImplementation(async (names) => ({
    moved: names.length, kept: 0, failed: 0, processed: names.length,
  }));
  const { root, dispose } = mount();
  try {
    openSettings("files");
    await vi.waitFor(() => expect(scanButton(root)).toBeDefined());
    scanButton(root)!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("photo-copy.png"));
    const cleanAll = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent?.includes("Clean redundant copies (3)"))!;
    expect(cleanAll).toBeDefined();
    cleanAll.click();
    await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(1));
    expect(trash.mock.calls[0].slice(0, 1)).toEqual([["photo-copy.png", "b.png", "c.png"]]);
    expect(typeof trash.mock.calls[0][1]).toBe("string");
    await vi.waitFor(() => expect(root.textContent).toContain("No duplicate media"));
    await vi.waitFor(() => expect(toasts().some((toast) => toast.kind === "success" && toast.message.includes("Moved 3 duplicate copies"))).toBe(true));
  } finally { dispose(); }
});

it("shows duplicate cleanup progress and completes after Settings closes", async () => {
  flush.mockResolvedValue(true);
  vi.spyOn(backend(), "listDuplicateAssets")
    .mockResolvedValueOnce([UNREFERENCED_GROUP])
    .mockResolvedValue([]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue(EMPTY_TRASH);
  let report: ((progress: { operationId: string; processed: number; total: number; moved: number; kept: number; failed: number }) => void) | undefined;
  vi.spyOn(backend(), "onAssetTrashProgress").mockImplementation(async (cb) => { report = cb; return () => {}; });
  let finish!: (value: { moved: number; kept: number; failed: number; processed: number }) => void;
  const trash = vi.spyOn(backend(), "trashOrphanAssets").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const { root, dispose } = mount();
  try {
    openSettings("files");
    await vi.waitFor(() => expect(scanButton(root)).toBeDefined());
    scanButton(root)!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("b.png"));
    const cleanGroup = [...root.querySelectorAll<HTMLButtonElement>(".settings-duplicate-group button")]
      .find((node) => node.textContent === "Clean redundant copies")!;
    cleanGroup.click();
    await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(1));
    const operationId = trash.mock.calls[0][1];
    report!({ operationId, processed: 1, total: 2, moved: 1, kept: 0, failed: 0 });
    await vi.waitFor(() => expect(root.textContent).toContain("Moving to trash… 1 / 2"));
    closeSettings();
    await vi.waitFor(() => expect(root.textContent).not.toContain("Clean redundant copies"));
    report!({ operationId, processed: 2, total: 2, moved: 2, kept: 0, failed: 0 });
    finish({ moved: 2, kept: 0, failed: 0, processed: 2 });
    await vi.waitFor(() => expect(toasts().some((toast) => toast.kind === "success" && toast.message.includes("Moved 2 duplicate copies"))).toBe(true));
  } finally { dispose(); }
});

it("hides a duplicate scan once its graph is gone (I-20)", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    bumpGraphEpoch();
    await vi.waitFor(() => expect(root.textContent).not.toContain("photo-copy.png"));
  } finally { dispose(); }
});

it("ignores and restores a duplicate group, and says when every group is ignored", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    const ignore = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Ignore group")!;
    ignore.click();
    await vi.waitFor(() => expect(root.textContent).toContain("All detected duplicate groups are ignored."));
    expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(0);
    const ignoredToast = toasts().find((toast) => toast.action);
    expect(ignoredToast?.message).toContain("Ignored a duplicate group of 2 files.");
    ignoredToast!.action!.run();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1));
    const ignoreAgain = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Ignore group")!;
    ignoreAgain.click();
    await vi.waitFor(() => expect(root.textContent).toContain("All detected duplicate groups are ignored."));
    const ignoredToggle = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Ignored duplicate groups (1)")!;
    ignoredToggle.click();
    await vi.waitFor(() => expect(root.querySelector(".settings-duplicate-ignored-row")?.textContent).toContain("photo-copy.png"));
    const restore = [...root.querySelectorAll<HTMLButtonElement>(".settings-duplicate-ignored-row button")]
      .find((node) => node.textContent === "Restore")!;
    restore.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-group")).toHaveLength(1));
    expect(root.textContent).not.toContain("Ignored duplicate groups");
  } finally { dispose(); }
});

it("offers one-click undo after restoring a single ignored duplicate group", async () => {
  ignoreDuplicateGroup(["a.png", "b.png"]);
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    const openIgnored = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Ignored duplicate groups (1)")!;
    openIgnored.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-duplicate-ignored-row")).toHaveLength(1));
    root.querySelector<HTMLButtonElement>(".settings-duplicate-ignored-row button")!.click();
    await vi.waitFor(() => expect(root.textContent).not.toContain("Ignored duplicate groups"));
    const toast = toasts().find((entry) => entry.action)!;
    expect(toast.message).toBe("Restored ignored duplicate group: a.png · b.png");
    toast.action!.run();
    await vi.waitFor(() => expect(root.textContent).toContain("Ignored duplicate groups (1)"));
    await vi.waitFor(() => expect(root.querySelector(".settings-duplicate-ignored-row")?.textContent).toContain("a.png"));
  } finally { dispose(); }
});

it("toggles whether blank pages count as duplicate documents from Files settings", async () => {
  resetSimilarSettingsForTests(true);
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const { root, dispose } = mount();
  try {
    openSettings("files");
    const field = () => root.querySelector<HTMLElement>('[data-setting-id="settings-similar-ignore-blank"]');
    await vi.waitFor(() => expect(field()).not.toBeNull());
    expect(root.textContent).toContain("Duplicate documents");
    expect(root.textContent).toContain("Blank pages are not duplicates");
    expect(ignoreBlankDuplicates()).toBe(true);
    field()!.querySelector<HTMLButtonElement>("button")!.click();
    expect(ignoreBlankDuplicates()).toBe(false);
    await vi.waitFor(() => expect(saved).toHaveBeenCalledWith("similar_ignore_blank", false));
    field()!.querySelector<HTMLButtonElement>("button")!.click();
    expect(ignoreBlankDuplicates()).toBe(true);
  } finally {
    dispose();
    resetSimilarSettingsForTests(true);
  }
});

it("toggles each page-title similar row from Files settings", async () => {
  resetSimilarSettingsForTests(true);
  const saved = vi.spyOn(backend(), "setAppBool").mockResolvedValue();
  const { root, dispose } = mount();
  try {
    openSettings("files");
    const field = (id: string) => root.querySelector<HTMLElement>(`[data-setting-id="settings-similar-row-${id}"]`);
    await vi.waitFor(() => expect(field("exact")).not.toBeNull());
    expect(root.textContent).toContain("Similar documents under the page title");
    for (const [id, label] of [
      ["exact", "Show exact duplicates"],
      ["near", "Show nearly identical pages"],
      ["name", "Show similar-name pages"],
      ["topic", "Show related-topic pages"],
    ] as const) {
      expect(field(id)!.textContent).toContain(label);
      expect(field(id)!.querySelector<HTMLButtonElement>('button[role="switch"]')!.getAttribute("aria-checked")).toBe("true");
      expect(similarRowVisible(id)).toBe(true);
    }
    field("near")!.querySelector<HTMLButtonElement>('button[role="switch"]')!.click();
    expect(similarRowVisible("near")).toBe(false);
    expect(similarRowVisible("exact")).toBe(true);
    await vi.waitFor(() => expect(saved).toHaveBeenCalledWith("similar_show_near", false));
    field("near")!.querySelector<HTMLButtonElement>('button[role="switch"]')!.click();
    expect(similarRowVisible("near")).toBe(true);
  } finally {
    dispose();
    resetSimilarSettingsForTests(true);
  }
});

it("marks referenced and unreferenced copies in the merge keeper selector", async () => {
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    const labels = [...root.querySelectorAll<HTMLSelectElement>(".settings-dup-merge-select option")]
      .map((option) => option.textContent);
    expect(labels).toContain("photo.png · Referenced");
    expect(labels).toContain("photo-copy.png · Unreferenced");
  } finally { dispose(); }
});

it("saves pending edits before trashing a single duplicate copy or a clean batch", async () => {
  const trashAsset = vi.spyOn(backend(), "trashAsset").mockResolvedValue("trashed");
  const trashMany = vi.spyOn(backend(), "trashOrphanAssets").mockResolvedValue({
    moved: 1, kept: 0, failed: 0, processed: 1,
  });
  const { root, dispose } = mount();
  try {
    await scanGroups(root, [REFERENCED_GROUP]);
    flush.mockResolvedValue(false);
    const copyRow = [...root.querySelectorAll(".settings-duplicate-row")]
      .find((row) => row.textContent?.includes("photo-copy.png"))!;
    copyRow.querySelector<HTMLButtonElement>("button.settings-btn")!.click();
    await vi.waitFor(() => expect(toasts().some((toast) =>
      toast.kind === "error" && toast.message.includes("Some pages couldn't be saved"))).toBe(true));
    expect(trashAsset).not.toHaveBeenCalled();
    const cleanAll = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent?.includes("Clean redundant copies (1)"))!;
    cleanAll.click();
    await vi.waitFor(() => expect(flush.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(trashMany).not.toHaveBeenCalled();
  } finally { dispose(); }
});