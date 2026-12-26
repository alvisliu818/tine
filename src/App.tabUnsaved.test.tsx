// Switching tabs leaves the outgoing page, which writes the view state it queued
// while it was only read (a fold, the reading position). That write is not a user
// edit: the tab's unsaved dot must not flash for as long as the write is in flight.
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { App } from "./App";
import { backend } from "./backend";
import { bindTestHost, submittedPages } from "./document/host/wiring.test.support";
import { resetStore, toggleCollapse } from "./document";
import { paneRouter, resetPaneLayoutToSingle } from "./panes";
import { firstLoadDone, setFirstLoadDone } from "./graphSession";

vi.mock("@tauri-apps/api/core", { spy: true });

beforeAll(async () => { await bindTestHost(); });

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  resetStore();
  setFirstLoadDone(false);
  resetPaneLayoutToSingle({ tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }], activeIndex: 0 });
});

it("switching tabs never flashes the unsaved dot for the page's queued view state", async () => {
  const page = {
    name: "Notes", title: "Notes", kind: "page" as const, id: "pages/Notes.md", pre_block: null,
    blocks: [{ id: "n1", raw: "parent", collapsed: false, children: [{ id: "n2", raw: "child", collapsed: false, children: [] }] }],
  };
  vi.spyOn(backend(), "getPage").mockResolvedValue(page as never);
  vi.spyOn(backend(), "getPageByPath").mockResolvedValue(page as never);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <App />, host);
  try {
    await vi.waitFor(() => expect(firstLoadDone()).toBe(true));
    const router = paneRouter("main");
    router.replaceActiveRoute({ kind: "page", name: "Notes", pageKind: "page" });
    await vi.waitFor(() => expect(host.querySelector('.main-content [data-block-id="n2"]')).not.toBeNull());
    // The host takes its time with this write: it stays in flight until the test answers.
    let answer!: () => void;
    const submit = vi.spyOn(backend(), "pageSubmit")
      .mockImplementation(() => new Promise((resolve) => { answer = () => resolve(null); }));
    // Reading only: a fold, then leaving the page for the journals tab.
    toggleCollapse("n1");
    expect(host.querySelector(".tab-unsaved-dot")).toBeNull();
    router.openInNewTab({ kind: "journals" });
    router.setActiveTab(router.tabs()[1]!.id);
    expect(host.querySelector(".tab-unsaved-dot")).toBeNull();
    // Open answered, the page's text handed to the host, the write not yet admitted.
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
    expect(host.querySelector(".tab-unsaved-dot")).toBeNull();
    answer();
    await vi.waitFor(() => expect(submit.mock.results[0]?.value).resolves.toBe(null));
    expect(host.querySelector(".tab-unsaved-dot")).toBeNull();
    // The fold was written all the same.
    expect(submittedPages(submit, "Notes").some((dto) => JSON.stringify(dto).includes("collapsed:: true"))).toBe(true);
  } finally { dispose(); }
});
