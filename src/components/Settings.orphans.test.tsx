import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { closeSettings, openSettings } from "../ui";
import { bumpGraphEpoch } from "../graphSession";
import { setToasts, toasts } from "../toasts";

const flush = vi.hoisted(() => vi.fn());
vi.mock("../document", async (importOriginal) => ({
  ...await importOriginal<typeof import("../document")>(), flushAll: flush,
}));

import { Settings } from "./Settings";

afterEach(() => { closeSettings(); vi.restoreAllMocks(); document.body.innerHTML = ""; });

it("does not scan orphan assets when pending edits fail to flush", async () => {
  flush.mockResolvedValue(false);
  const scan = vi.spyOn(backend(), "listOrphanAssets").mockResolvedValue([]);
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  try {
    openSettings("files");
    const button = [...root.querySelectorAll("button")].find((node) => node.textContent?.includes("Scan for orphans"));
    expect(button).toBeDefined();
    button!.click();
    await vi.waitFor(() => expect(flush).toHaveBeenCalled());
    expect(scan).not.toHaveBeenCalled();
  } finally { dispose(); }
});

async function scanOne(root: HTMLElement) {
  flush.mockResolvedValue(true);
  vi.spyOn(backend(), "listOrphanAssets").mockResolvedValue([{ name: "shared.png", size: 12, modified: null }]);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue({ count: 0, bytes: 0, pages: 0, journals: 0, conflicts: 0, other: 0 });
  openSettings("files");
  const scan = () => [...root.querySelectorAll("button")].find((node) => node.textContent?.includes("Scan for orphans"));
  await vi.waitFor(() => expect(scan()).toBeDefined());
  scan()!.click();
  await vi.waitFor(() => expect(root.textContent).toContain("shared.png"));
  return () => [...root.querySelectorAll("button")].find((node) => node.textContent === "Trash");
}

it("trashes a scanned orphan in the graph it was scanned in", async () => {
  const trash = vi.spyOn(backend(), "trashAsset").mockResolvedValue("trashed");
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  try {
    const trashButton = await scanOne(root);
    trashButton()!.click();
    await vi.waitFor(() => expect(trash).toHaveBeenCalledWith("shared.png", expect.anything()));
  } finally { dispose(); }
});

it("keeps a scanned orphan that a page started using, and says so instead of reporting a failure (GH #623)", async () => {
  setToasts([]);
  const trash = vi.spyOn(backend(), "trashAsset").mockResolvedValue("referenced");
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  try {
    const trashButton = await scanOne(root);
    trashButton()!.click();
    await vi.waitFor(() => expect(trash).toHaveBeenCalled());
    await vi.waitFor(() => expect(toasts().some((toast) => toast.kind === "info" && toast.message.includes("was kept"))).toBe(true));
    expect(toasts().some((toast) => toast.kind === "error")).toBe(false);
  } finally { dispose(); }
});

it("hides a scan once its graph is gone, and refuses a Trash click that outlived the binding (I-20)", async () => {
  setToasts([]);
  let generation = 1;
  const api = backend() as unknown as { graphBindingGeneration?: () => number };
  const previous = api.graphBindingGeneration;
  api.graphBindingGeneration = () => generation;
  const trash = vi.spyOn(backend(), "trashAsset").mockResolvedValue("trashed");
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  try {
    const trashButton = await scanOne(root);
    // A native binding change that has not yet re-rendered the list: the click is refused.
    generation = 2;
    trashButton()!.click();
    await vi.waitFor(() => expect(toasts().some((toast) => toast.kind === "error" && toast.message.includes("no longer open"))).toBe(true));
    expect(trash).not.toHaveBeenCalled();
    // A graph switch retires the list from the screen.
    bumpGraphEpoch();
    await vi.waitFor(() => expect(root.textContent).not.toContain("shared.png"));
  } finally { dispose(); api.graphBindingGeneration = previous; }
});

it("moves every scanned orphan to trash with Trash all in one background job", async () => {
  flush.mockResolvedValue(true);
  setToasts([]);
  vi.spyOn(backend(), "listOrphanAssets").mockResolvedValueOnce([
    { name: "top.png", size: 10, modified: null },
    { name: "ppt/nested.png", size: 20, modified: null },
  ]).mockResolvedValue([]);
  vi.spyOn(backend(), "onAssetTrashProgress").mockResolvedValue(() => {});
  const trash = vi.spyOn(backend(), "trashOrphanAssets").mockImplementation(async (names) => ({
    moved: names.length, kept: 0, failed: 0, processed: names.length,
  }));
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue({ count: 0, bytes: 0, pages: 0, journals: 0, conflicts: 0, other: 0 });
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  try {
    openSettings("files");
    const scan = () => [...root.querySelectorAll("button")].find((node) => node.textContent?.includes("Scan for orphans"));
    await vi.waitFor(() => expect(scan()).toBeDefined());
    scan()!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("ppt/nested.png"));
    const all = [...root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent === "Trash all")!;
    expect(all).toBeDefined();
    all.click();
    await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(1));
    expect(trash.mock.calls[0].slice(0, 1)).toEqual([["top.png", "ppt/nested.png"]]);
    expect(typeof trash.mock.calls[0][1]).toBe("string");
    await vi.waitFor(() => expect(root.textContent).not.toContain("ppt/nested.png"));
    await vi.waitFor(() => expect(toasts().some((toast) => toast.kind === "success" && toast.message.includes("Moved 2 orphaned files"))).toBe(true));
  } finally { dispose(); }
});

it("keeps a file another page started using during Trash all and reports the totals", async () => {
  flush.mockResolvedValue(true);
  setToasts([]);
  vi.spyOn(backend(), "listOrphanAssets").mockResolvedValue([
    { name: "kept.png", size: 10, modified: null },
    { name: "unused.png", size: 20, modified: null },
  ]);
  vi.spyOn(backend(), "onAssetTrashProgress").mockResolvedValue(() => {});
  const trash = vi.spyOn(backend(), "trashOrphanAssets").mockResolvedValue({ moved: 1, kept: 1, failed: 0, processed: 2 });
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue({ count: 0, bytes: 0, pages: 0, journals: 0, conflicts: 0, other: 0 });
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  try {
    openSettings("files");
    const scan = () => [...root.querySelectorAll("button")].find((node) => node.textContent?.includes("Scan for orphans"));
    await vi.waitFor(() => expect(scan()).toBeDefined());
    scan()!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("unused.png"));
    [...root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent === "Trash all")!.click();
    await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(toasts().some((toast) => toast.kind === "info" && toast.message.includes("Kept 1 file"))).toBe(true));
    expect(toasts().some((toast) => toast.kind === "success" && toast.message.includes("Moved 1 orphaned file"))).toBe(true);
    expect(toasts().some((toast) => toast.kind === "error")).toBe(false);
  } finally { dispose(); }
});

it("shows Trash all progress and completes in the background after Settings closes", async () => {
  flush.mockResolvedValue(true);
  setToasts([]);
  let scans = 0;
  vi.spyOn(backend(), "listOrphanAssets").mockImplementation(async () => scans++ === 0 ? [
    { name: "a.png", size: 1, modified: null },
    { name: "b.png", size: 2, modified: null },
  ] : []);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue({ count: 0, bytes: 0, pages: 0, journals: 0, conflicts: 0, other: 0 });
  let report: ((progress: { operationId: string; processed: number; total: number; moved: number; kept: number; failed: number }) => void) | undefined;
  vi.spyOn(backend(), "onAssetTrashProgress").mockImplementation(async (cb) => { report = cb; return () => {}; });
  let finish!: (value: { moved: number; kept: number; failed: number; processed: number }) => void;
  const trash = vi.spyOn(backend(), "trashOrphanAssets").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  try {
    openSettings("files");
    const scan = () => [...root.querySelectorAll("button")].find((node) => node.textContent?.includes("Scan for orphans"));
    await vi.waitFor(() => expect(scan()).toBeDefined());
    scan()!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("b.png"));
    [...root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent === "Trash all")!.click();
    await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(1));
    const operationId = trash.mock.calls[0][1];
    report!({ operationId, processed: 1, total: 2, moved: 1, kept: 0, failed: 0 });
    await vi.waitFor(() => expect(root.textContent).toContain("Moving to trash… 1 / 2"));
    closeSettings();
    await vi.waitFor(() => expect(root.textContent).not.toContain("Trash all"));
    report!({ operationId, processed: 2, total: 2, moved: 2, kept: 0, failed: 0 });
    finish({ moved: 2, kept: 0, failed: 0, processed: 2 });
    await vi.waitFor(() => expect(toasts().some((toast) => toast.kind === "success" && toast.message.includes("Moved 2 orphaned files"))).toBe(true));
    openSettings("files");
    await vi.waitFor(() => expect(root.textContent).toContain("No orphaned media"));
  } finally { dispose(); }
});

it("caps the orphan list at 200 rows and reveals the rest on demand", async () => {
  flush.mockResolvedValue(true);
  const many = Array.from({ length: 250 }, (_, index) => ({
    name: `f${String(index).padStart(3, "0")}.png`, size: 1, modified: null,
  }));
  vi.spyOn(backend(), "listOrphanAssets").mockResolvedValue(many);
  vi.spyOn(backend(), "assetTrashStats").mockResolvedValue({ count: 0, bytes: 0, pages: 0, journals: 0, conflicts: 0, other: 0 });
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Settings />, root);
  try {
    openSettings("files");
    const scan = () => [...root.querySelectorAll("button")].find((node) => node.textContent?.includes("Scan for orphans"));
    await vi.waitFor(() => expect(scan()).toBeDefined());
    scan()!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("f000.png"));
    expect(root.querySelectorAll(".settings-asset-row")).toHaveLength(200);
    expect(root.textContent).not.toContain("f249.png");
    const more = [...root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.includes("Show 50 more"))!;
    expect(more).toBeDefined();
    more.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".settings-asset-row")).toHaveLength(250));
    expect(root.textContent).toContain("f249.png");
  } finally { dispose(); }
});
