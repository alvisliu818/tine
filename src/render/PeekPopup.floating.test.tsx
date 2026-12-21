import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";

const floating = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("../workspaceWindows", () => ({
  workspaceWindowsSupported: () => true,
  openRouteInFloatingWindow: floating.open,
  openRouteInNewWindow: vi.fn(),
}));

import { PeekPopup } from "./PeekPopup";

afterEach(() => {
  vi.clearAllMocks();
  document.body.replaceChildren();
});

describe("PeekPopup floating window entry", () => {
  it("opens the previewed block in the shared floating window and dismisses the preview", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const anchor = document.createElement("a");
    host.append(anchor);
    anchor.getBoundingClientRect = () => ({ top: 100, bottom: 120, left: 100, right: 140 }) as DOMRect;
    const dismiss = vi.fn();
    const dispose = render(() => <PeekPopup anchor={() => anchor} title="P" page="P" pageKind="page" blockId="b1" blocks={() => []}
      onPointerEnter={() => {}} onPointerLeave={() => {}} onDismiss={dismiss} />, host);
    try {
      const button = document.querySelector<HTMLButtonElement>("[data-peek-open-floating]");
      expect(button).toBeTruthy();
      expect(button!.getAttribute("aria-label")).toBe("Open in floating window");
      button!.click();
      expect(floating.open).toHaveBeenCalledWith({ kind: "page", name: "P", pageKind: "page", block: "b1" });
      expect(dismiss).toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});
