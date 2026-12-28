import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { backend } from "./backend";
import { setGraphMeta } from "./graphSession";
import {
  checkImportedDuplicates,
  checkPastedAssetDuplicates,
  checkPastedBlockDuplicates,
  notifyImportDuplicates,
  notifyPastedBlockDuplicates,
  outlineBlockTexts,
} from "./duplicateChecks";
import { ignoreDuplicateGroup, unignoreAllDuplicateGroups } from "./duplicateAssetsIgnored";
import { ignoreSimilarPair, unignoreAllSimilarPairs } from "./similarIgnored";
import { closeSimilarOverview, similarOverviewOpen } from "./similarOverviewState";
import { setToasts, toasts } from "./toasts";

const openDuplicateAssetSettings = vi.hoisted(() => vi.fn());
vi.mock("./ui", () => ({ openDuplicateAssetSettings }));
const mockOf = (spy: unknown): Mock => spy as Mock;

const copy = (name: string, referencedBy: { name: string; kind: "page" | "journal" }[] = []) => ({
  name,
  size: 10,
  modified: 1,
  referenced: referencedBy.length > 0,
  referenced_by: referencedBy,
});

const group = (hash: string, copies: ReturnType<typeof copy>[]) => ({
  hash: hash.repeat(64),
  size: 10,
  wasted_bytes: 10 * (copies.length - 1),
  copies,
});

async function seedGraph() {
  const result = await backend().loadGraph("");
  if (result.kind === "focused_existing") throw new Error("mock graph unexpectedly focused another window");
  setGraphMeta(result.meta);
  setToasts([]);
}

afterEach(() => {
  vi.restoreAllMocks();
  unignoreAllSimilarPairs();
  unignoreAllDuplicateGroups();
  closeSimilarOverview();
  setToasts([]);
  setGraphMeta(null);
});

describe("import duplicate checks", () => {
  it("reports content-duplicate similar pages and asset groups touched by imported pages", async () => {
    await seedGraph();
    ignoreSimilarPair({ name: "Imported A", kind: "page" }, { name: "Ignored X", kind: "page" });
    ignoreDuplicateGroup(["skip-a.png", "skip-b.png"]);
    const similar = mockOf(vi.spyOn(backend(), "similarPagesBatch" as never)).mockImplementation((async (names: string[]) =>
      names.map((name) => ({
        name,
        items: name === "Imported A"
          ? [
              { name: "Existing", kind: "page", relation: "exact", score: 1 },
              { name: "Ignored X", kind: "page", relation: "near", score: 0.8 },
              { name: "Topic Only", kind: "page", relation: "topic", score: 0.4 },
              { name: "Title Twin", kind: "page", relation: "name", score: 1 },
            ]
          : [{ name: "Imported A", kind: "page", relation: "near", score: 0.9 }],
      }))));
    const assets = vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([
      group("a", [copy("photo.png", [{ name: "Imported A", kind: "page" }]), copy("photo-2.png")]),
      group("b", [copy("skip-a.png", [{ name: "Imported A", kind: "page" }]), copy("skip-b.png")]),
      group("c", [copy("other.png", [{ name: "Unrelated", kind: "page" }]), copy("other-2.png")]),
    ]);

    const result = await checkImportedDuplicates(() => true, ["Imported A", " imported a ", "", "Imported B"]);

    expect(result).toEqual({
      pages: [
        { page: "Imported A", matches: [{ name: "Existing", kind: "page" }] },
        { page: "Imported B", matches: [{ name: "Imported A", kind: "page" }] },
      ],
      assetGroups: 1,
    });
    expect(similar).toHaveBeenCalledTimes(1);
    expect(similar).toHaveBeenCalledWith(["Imported A", "Imported B"], true);
    expect(assets).toHaveBeenCalled();
  });

  it("uses one batched similar lookup and scans only assets touched by the import", async () => {
    await seedGraph();
    const batch = vi.spyOn(backend(), "similarPagesBatch" as never).mockResolvedValue([
      { name: "Imported A", items: [{ name: "Existing", kind: "page", relation: "near", score: 0.8 }] },
      { name: "Imported B", items: [] },
    ] as never);
    const single = vi.spyOn(backend(), "similarPages" as never);
    const assets = vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([
      group("a", [copy("photo.png", [{ name: "Imported A", kind: "page" }]), copy("photo-copy.png")]),
    ]);

    const result = await checkImportedDuplicates(
      () => true,
      ["Imported A", " imported a ", "Imported B"],
      ["photo.png", "assets/photo.png", " "],
    );

    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch).toHaveBeenCalledWith(["Imported A", "Imported B"], true);
    expect(single).not.toHaveBeenCalled();
    expect(assets).toHaveBeenCalledWith(["photo.png"]);
    expect(result).toEqual({
      pages: [{ page: "Imported A", matches: [{ name: "Existing", kind: "page" }] }],
      assetGroups: 1,
    });
  });

  it("falls back to per-page similar lookups when the batch command is unavailable", async () => {
    await seedGraph();
    vi.spyOn(backend(), "similarPagesBatch" as never).mockRejectedValue(new Error("unknown command"));
    const single = vi.spyOn(backend(), "similarPages" as never).mockResolvedValue({
      name: "Imported",
      items: [{ name: "Existing", kind: "page", relation: "exact", score: 1 }],
    } as never);
    const assets = vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([]);

    expect(await checkImportedDuplicates(() => true, ["Imported"], [])).toEqual({
      pages: [{ page: "Imported", matches: [{ name: "Existing", kind: "page" }] }],
      assetGroups: 0,
    });
    expect(single).toHaveBeenCalledWith("Imported", true);
    // An explicit empty touched list needs no whole-graph asset scan.
    expect(assets).not.toHaveBeenCalled();
  });

  it("returns null for a stale owner and tolerates backend failures", async () => {
    await seedGraph();
    const batch = mockOf(vi.spyOn(backend(), "similarPagesBatch" as never));
    expect(await checkImportedDuplicates(() => false, ["Imported"])).toBeNull();
    expect(batch).not.toHaveBeenCalled();
    batch.mockRejectedValue(new Error("offline"));
    vi.spyOn(backend(), "similarPages" as never).mockRejectedValue(new Error("offline"));
    vi.spyOn(backend(), "listDuplicateAssets").mockRejectedValue(new Error("offline"));
    expect(await checkImportedDuplicates(() => true, ["Imported"])).toEqual({ pages: [], assetGroups: 0 });
  });
});

describe("pasted duplicate checks", () => {
  it("asks only for newly saved asset names and ignores ignored or unrelated groups", async () => {
    await seedGraph();
    ignoreDuplicateGroup(["ignored-a.png", "ignored-b.png"]);
    const assets = vi.spyOn(backend(), "listDuplicateAssets").mockResolvedValue([
      group("a", [copy("New.png", [{ name: "Note", kind: "page" }]), copy("old.png")]),
      group("b", [copy("ignored-a.png"), copy("ignored-b.png")]),
      group("c", [copy("untouched.png"), copy("untouched-2.png")]),
    ]);

    expect(await checkPastedAssetDuplicates(() => true, ["assets/NEW.png", "new.png", "  "])).toBe(1);
    expect(assets).toHaveBeenCalledWith(["NEW.png", "new.png"]);
    expect(await checkPastedAssetDuplicates(() => true, [])).toBe(0);
    expect(await checkPastedAssetDuplicates(() => false, ["new.png"])).toBeNull();
  });

  it("matches pasted block runs and strips ignored page pairs", async () => {
    await seedGraph();
    ignoreSimilarPair({ name: "Paste", kind: "page" }, { name: "Skipped", kind: "journal" });
    const check = mockOf(vi.spyOn(backend(), "similarBlockSequence" as never)).mockResolvedValue([
      { name: "Existing", kind: "page", matched_blocks: 2, matched_chars: 22, score: 1 },
      { name: "Skipped", kind: "journal", matched_blocks: 2, matched_chars: 22, score: 1 },
    ]);

    expect(await checkPastedBlockDuplicates(() => true, ["only one"], "Paste")).toEqual([]);
    expect(await checkPastedBlockDuplicates(() => true, ["first block text", "second block text"], "Paste"))
      .toEqual([{ name: "Existing", kind: "page", matched_blocks: 2, matched_chars: 22, score: 1 }]);
    expect(check).toHaveBeenCalledWith(["first block text", "second block text"], "Paste");
    expect(await checkPastedBlockDuplicates(() => true, ["a", "b"], null)).toHaveLength(2);
    expect(await checkPastedBlockDuplicates(() => false, ["a", "b"], "Paste")).toBeNull();
  });

  it("flattens outline nodes in document order", () => {
    expect(outlineBlockTexts([
      { raw: "parent", children: [{ raw: "child 1" }, { raw: "child 2", children: [{ raw: "grandchild" }] }] },
      { raw: "next" },
    ])).toEqual(["parent", "child 1", "child 2", "grandchild", "next"]);
  });
});

describe("duplicate notifications", () => {
  it("summarizes pasted block matches and opens the similar overview", async () => {
    await seedGraph();
    mockOf(vi.spyOn(backend(), "similarBlockSequence" as never)).mockResolvedValue([
      { name: "Existing A", kind: "page", matched_blocks: 2, matched_chars: 22, score: 1 },
      { name: "Existing B", kind: "page", matched_blocks: 2, matched_chars: 22, score: 0.9 },
    ]);
    await notifyPastedBlockDuplicates(() => true, ["first block text", "second block text"], "Paste");
    const warning = toasts().find((toast) => toast.kind === "warn")!;
    expect(warning.message).toContain("Existing A");
    expect(warning.message).toContain("2");
    expect(warning.sticky).toBe(true);
    warning.action!.run();
    expect(similarOverviewOpen()).toBe(true);
  });

  it("shows separate import notices with review actions", () => {
    notifyImportDuplicates({
      pages: [{ page: "A", matches: [{ name: "Existing", kind: "page" }] }],
      assetGroups: 2,
    });
    const warnings = toasts().filter((toast) => toast.kind === "warn");
    expect(warnings).toHaveLength(2);
    expect(warnings[0].message).toContain("1");
    expect(warnings[1].message).toContain("2");
    warnings[0].action!.run();
    expect(similarOverviewOpen()).toBe(true);
    warnings[1].action!.run();
    expect(openDuplicateAssetSettings).toHaveBeenCalledOnce();
  });
});