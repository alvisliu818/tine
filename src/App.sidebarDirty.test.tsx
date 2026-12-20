// Toggling the left sidebar must not touch the page: it is layout plus the
// session file. A dirty dot after a pure reading session (GH: "为什么展开收起
// 侧边栏, 文档会有脏标记") would mean a byte was written.
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { App } from "./App";
import { backend } from "./backend";
import { bindTestHost } from "./document/host/wiring.test.support";
import { isDirty, resetStore } from "./document";
import { paneRouter, resetPaneLayoutToSingle } from "./panes";
import { firstLoadDone, setFirstLoadDone } from "./graphSession";
import { toggleSidebar } from "./ui";

vi.mock("@tauri-apps/api/core", { spy: true });

beforeAll(async () => { await bindTestHost(); });

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  resetStore();
  setFirstLoadDone(false);
  resetPaneLayoutToSingle({ tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }], activeIndex: 0 });
});

it("toggling the sidebar while reading leaves the page clean", async () => {
  const page = {
    name: "Notes", title: "Notes", kind: "page" as const, id: "pages/Notes.md", pre_block: null,
    blocks: [{ id: "n1", raw: "hello", collapsed: false, children: [] }],
  };
  vi.spyOn(backend(), "getPage").mockResolvedValue(page as never);
  vi.spyOn(backend(), "getPageByPath").mockResolvedValue(page as never);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <App />, host);
  try {
    await vi.waitFor(() => expect(firstLoadDone()).toBe(true));
    paneRouter("main").replaceActiveRoute({ kind: "page", name: "Notes", pageKind: "page" });
    await vi.waitFor(() => expect(host.querySelector(".page-title")).not.toBeNull());
    expect(isDirty("Notes")).toBe(false);
    toggleSidebar();
    toggleSidebar();
    expect(isDirty("Notes")).toBe(false);
    expect(host.querySelector(".page-unsaved-dot")).toBeNull();
  } finally { dispose(); }
});
