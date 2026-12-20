import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { initParser } from "../render/parse";
import { PagePropertyValue } from "./PagePropertyValue";
import { backend } from "../backend";

beforeAll(initParser);
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** What a new Markdown import records: the source path as a file link. */
const SOURCE_LINK = String.raw`[E:\vault\notes\a.md](file:///E:/vault/notes/a.md)`;

it("renders imported-from as a file link with a file-manager dot", async () => {
  const reveal = vi.spyOn(backend(), "revealExport").mockResolvedValue(undefined);
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => (
    <PagePropertyValue propertyKey="imported-from" value={SOURCE_LINK} format="md" />
  ), host);
  try {
    const link = host.querySelector<HTMLAnchorElement>("a.external-link")!;
    expect(link.textContent).toBe(String.raw`E:\vault\notes\a.md`);
    // The link's title is the decoded path the native opener receives.
    expect(link.title).toBe("E:/vault/notes/a.md");
    host.querySelector<HTMLButtonElement>(".imported-from-value .block-link-dot.is-explorer")!.click();
    await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith("E:/vault/notes/a.md"));
  } finally {
    dispose();
  }
});

it("keeps an older plain-path imported-from value as text", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => (
    <PagePropertyValue propertyKey="imported-from" value={String.raw`E:\vault\notes\a.md`} format="md" />
  ), host);
  try {
    expect(host.querySelector("a")).toBeNull();
    expect(host.querySelector(".block-link-dot")).toBeNull();
    expect(host.querySelector(".imported-from-value")).toBeNull();
    expect(host.textContent).toContain("a.md");
  } finally {
    dispose();
  }
});
