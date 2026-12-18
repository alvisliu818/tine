import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { ImportRenameDialog } from "./ImportRenameDialog";
import { backend } from "../backend";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const submit = () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
const type = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

it("keeps Import disabled until the renamed page name is available, then imports under it", async () => {
  vi.spyOn(backend(), "resolvePage").mockImplementation(async (name: string) => {
    if (name === "Note 2") return { kind: "absent", id: "pages/Note 2.md" };
    return { kind: "existing", id: `pages/${name}.md`, others: [] };
  });
  const imported = vi.fn().mockResolvedValue(true);
  const close = vi.fn();
  dispose = render(
    () => <ImportRenameDialog path="C:\\vault\\Note.md" originalName="Note" onClose={close} onImport={imported} />,
    document.body,
  );
  const input = document.querySelector<HTMLInputElement>(".import-rename-field input")!;
  const button = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(input.value).toBe("Note");
  expect(button.disabled).toBe(true);

  // Another existing name stays disabled and shows the conflict hint.
  type(input, "Other");
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain("already in use"));
  expect(button.disabled).toBe(true);
  submit();
  expect(imported).not.toHaveBeenCalled();

  // A free new name enables the Import button; submitting passes the new name.
  type(input, "Note 2");
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  submit();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(imported).toHaveBeenCalledWith("Note 2");
});

it("keeps Import disabled for the unchanged original name and on cancel closes without importing", () => {
  const imported = vi.fn();
  const close = vi.fn();
  dispose = render(
    () => <ImportRenameDialog path="C:/vault/Note.md" originalName="Note" onClose={close} onImport={imported} />,
    document.body,
  );
  const button = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(button.disabled).toBe(true);
  submit();
  expect(imported).not.toHaveBeenCalled();
  document.querySelector<HTMLButtonElement>(".export-btn-secondary")!.click();
  expect(close).toHaveBeenCalledOnce();
});
