type CommonHljs = typeof import("highlight.js/lib/common").default;

/**
 * The single highlighter used by both the rendered block and the CM6 editor
 * worker. The common bundle deliberately omits PowerShell, so register its
 * grammar once after the lazy common import. A missing/failed extra grammar
 * must not disable highlighting for every other language.
 */
let common: Promise<CommonHljs> | null = null;

export function loadHljs(): Promise<CommonHljs> {
  if (!common) {
    common = import("highlight.js/lib/common").then(async (module) => {
      const hljs = module.default;
      try {
        const powershell = await import("highlight.js/lib/languages/powershell");
        if (!hljs.getLanguage("powershell")) {
          hljs.registerLanguage("powershell", powershell.default);
        }
      } catch {
        /* Keep the bundled common languages working. */
      }
      return hljs;
    });
  }
  return common;
}
