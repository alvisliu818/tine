// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

it("a DOM-environment file has a working localStorage on every Node version", () => {
  localStorage.clear();
  localStorage.setItem("tine-setup-probe", "v");
  expect(localStorage.getItem("tine-setup-probe")).toBe("v");
  expect(localStorage.length).toBe(1);
  localStorage.removeItem("tine-setup-probe");
  expect(localStorage.getItem("tine-setup-probe")).toBeNull();
});

it("it is the DOM's own storage: a failing write is seen through Storage.prototype", () => {
  // How suites make storage refuse (comment persistence): on the prototype.
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
  try {
    expect(() => localStorage.setItem("tine-setup-probe", "v")).toThrow("QuotaExceededError");
    expect(localStorage.getItem("tine-setup-probe")).toBeNull();
  } finally {
    setItem.mockRestore();
  }
});
