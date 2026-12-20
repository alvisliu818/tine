# Production file-size ratchet

`src/ogEnforcement.test.ts` checks every production `.rs`, `.ts`, `.tsx`, and
`.css` file in `crates/`, `src/`, and `src-tauri/src/` against the checked-in
snapshot `scripts/fixtures/og-baseline.json` (frozen 2026-12-19 from `e05fd80`
plus the test-remediation working tree). The og campaign's original baseline
commit `2d0349368` is not in this repository's squashed history, so the counts
live in a file instead of a `git show`; every clone now runs the ratchet.

Counts are production lines: inline Rust `#[cfg(test)] mod` blocks do not count.
New files may not exceed 1,500 lines. A file that was already over that limit may
not grow. Files below it may not cross it.

Regenerate the snapshot only with the tree it describes: a green run after adding
code that grew an oversized file would otherwise launder the growth.

Oversized files at the frozen snapshot (production lines):

| File | Lines |
|---|---:|
| `src/styles/app.css` | 9,701 |
| `crates/tine-store/src/model.rs` | 4,800 |
| `crates/tine-store/src/store.rs` | 3,347 |
| `crates/tine-store/src/query.rs` | 2,485 |
| `crates/tine-graph-features/src/render.rs` | 2,474 |
| `src/components/Block.tsx` | 2,345 |
| `crates/tine-store/src/transaction.rs` | 2,047 |
| `src-tauri/src/commands.rs` | 1,904 |
| `src/components/PdfViewer.tsx` | 1,844 |
| `crates/tine-graph-features/src/import_markdown.rs` | 1,759 |
| `src/components/Page.tsx` | 1,619 |
| `src/components/Settings.tsx` | 1,569 |
| `src/ui.ts` | 1,530 |
| `src/keybindings.ts` | 1,527 |
| `src/router.ts` | 1,508 |
| `crates/tine-store/src/page_host/mod.rs` | 1,504 |

Debt order: `import_markdown.rs` is the only file that arrived over the limit
instead of growing into it — split it first (frontmatter split, template append,
conflict naming). Then the files the Obsidian-outline work pushed across 1,500:
`page_host/mod.rs`, `router.ts`, `keybindings.ts`, `Page.tsx`. Until a split
lands, these files may not grow.

Since the freeze (2026-12-20): `import_markdown.rs` was split — its Markdown
image-rewrite parser moved to `import_markdown/rewrite.rs` and its production
size fell below 1,500; the three Markdown import commands moved to
`commands/import_markdown.rs`. Both new files are far below the limit, and a
shrunk baseline entry needs no snapshot change.

The failure names PARITY-CAMPAIGN §3 "Right shape" and asks for a seam split.
