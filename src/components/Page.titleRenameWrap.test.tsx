// The page-title rename draft reuses the normal h1.page-title element, so a
// long name keeps wrapping exactly like the displayed title and editing adds
// no input-box chrome.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { initParser } from "../render/parse";
import { resetStore } from "../document";
import { setDoc } from "../document/model";
import { mainPaneRouter, resetTabsToJournals } from "../router";
import type { PageRead } from "../types";
import { PageView } from "./Page";

beforeAll(async () => { await initParser(); });
afterEach(() => {
  vi.restoreAllMocks();
  resetStore();
  document.body.innerHTML = "";
  resetTabsToJournals();
});

const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe("page-title rename field", () => {
  it("reuses the wrapping title heading, keeps line breaks out of the name, and cancels with Escape", async () => {
    const name = "02_尚硅谷大模型技术之Linux及Shell/1.笔记/尚硅谷大模型技术之Linux（Ubuntu）1.0-2 课程笔记";
    const dto: PageRead = {
      name, kind: "page", title: name, pre_block: null,
      id: `pages/${name}.md`,
      blocks: [{ id: "rename-wrap-root", raw: "Body", collapsed: false, children: [] }],
    };
    setDoc({
      byId: { "rename-wrap-root": { id: "rename-wrap-root", raw: "Body", collapsed: false, parent: null, page: name, children: [] } },
      pages: [{ name, kind: "page", title: name, preBlock: null, roots: ["rename-wrap-root"], format: "md", readOnly: false, guide: false, id: dto.id }],
      feed: [], loaded: true,
    });
    vi.spyOn(backend(), "getPageByPath").mockResolvedValue(dto);
    vi.spyOn(backend(), "getBacklinks").mockResolvedValue([]);
    vi.spyOn(backend(), "getUnlinkedRefs").mockResolvedValue([]);
    mainPaneRouter.openFile(dto.id, dto.name, "page", { inPlace: true });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(() => <PageView />, root);
    try {
      await vi.waitFor(() => expect(root.querySelector(".page-title")).not.toBeNull());
      root.querySelector<HTMLElement>(".page-title")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await tick(); await tick();
      const input = root.querySelector<HTMLElement>(".page-title-input")!;
      expect(input.tagName).toBe("H1");
      expect(input.classList.contains("page-title")).toBe(true);
      expect(input.getAttribute("contenteditable")).toBe("plaintext-only");
      expect(input.textContent).toBe(name);

      input.textContent = "First line\nSecond line";
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await tick();
      expect(input.textContent).toBe("First line Second line");

      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await tick(); await tick();
      expect(root.querySelector(".page-title-input")).toBeNull();
      expect(root.querySelector(".page-title")?.textContent).toBe(name);
    } finally {
      dispose();
    }
  });
});
