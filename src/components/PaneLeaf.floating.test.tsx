import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";

vi.mock("../workspaceWindows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../workspaceWindows")>()),
  isFloatingWorkspaceWindow: () => true,
}));

import { PaneTree } from "../App";
import { createWindowLayout, dropWindowLayout, firstPaneId, layoutRoot, paneRouter } from "../panes";
import { WindowContext } from "../windowRealm";

afterEach(() => {
  document.body.innerHTML = "";
  dropWindowLayout("ws-note-scroll");
  vi.restoreAllMocks();
});

it("disables the note's shared tine.scroll writes for a floating window pane", () => {
  createWindowLayout("ws-note-scroll", {
    tabs: [{ history: [{ kind: "journals" }], pos: 0, pinned: false }],
    activeIndex: 0,
  });
  const paneId = firstPaneId(layoutRoot("ws-note-scroll"))!;
  const router = paneRouter(paneId);
  const setNoteScrollMemory = vi.spyOn(router, "setNoteScrollMemory");
  const root = document.createElement("div");
  document.body.appendChild(root);
  const dispose = render(
    () => <WindowContext.Provider value="ws-note-scroll"><PaneTree node={layoutRoot("ws-note-scroll")} path={[]} /></WindowContext.Provider>,
    root
  );
  try {
    expect(setNoteScrollMemory).toHaveBeenCalledWith(false);
  } finally {
    dispose();
  }
});
