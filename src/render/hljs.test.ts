import { describe, expect, it } from "vitest";
import { loadHljs } from "./hljs";

describe("loadHljs", () => {
  it("registers PowerShell and its aliases for fenced code blocks", async () => {
    const hljs = await loadHljs();
    expect(hljs.getLanguage("powershell")?.name).toBe("PowerShell");
    expect(hljs.getLanguage("pwsh")?.name).toBe("PowerShell");
    expect(hljs.getLanguage("ps1")?.name).toBe("PowerShell");
  });

  it("highlights PowerShell instead of falling back to auto detection", async () => {
    const hljs = await loadHljs();
    const html = hljs.highlight("Get-ChildItem -Path .\\src | Select-Object Name", {
      language: "powershell",
    }).value;
    expect(html).toContain('class="hljs-built_in"');
    expect(html).toContain("Get-ChildItem");
  });
});
