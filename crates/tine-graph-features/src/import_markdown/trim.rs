//! The two optional block-text trims a Markdown import can apply (device
//! switches in Settings → Editor, both off by default).
//!
//! Either switch on makes the imported body an outline: the page header (the
//! import record properties) stays at the top, the body is parsed into page
//! blocks by the same reader a template's `<% imported content %>` uses, every
//! block is trimmed, and the blocks are written back as bullets. With both off
//! the caller only reaches this module for Markdown headings, which still turn
//! into outline parent-child blocks without trimming the file's bytes.
//!
//! Nothing here recognizes a literal container on its own (I-12): the ranges
//! come from `tine_core::block_regions`, so a fence, source block, example,
//! export, comment, math or raw HTML keeps every byte it holds.

use tine_core::model::BlockDto;

use super::{emit_template_block, import_body_blocks, split_import_header, ImportTrimOptions};

/// `content` (page header + imported body) with the enabled trims applied.
pub(super) fn trim_imported_content(content: &str, trim: ImportTrimOptions) -> String {
    let (header, body) = split_import_header(content);
    let eol = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let indent = tine_core::doc::SerializeOpts::detect(Some(content)).indent;
    let blocks = trim_blocks(import_body_blocks(body), trim);
    let mut lines = Vec::new();
    for block in &blocks {
        emit_template_block(block, 0, &indent, &mut lines);
    }
    let mut out = String::with_capacity(content.len());
    let header = header.trim_end_matches(['\r', '\n']);
    if !header.is_empty() {
        out.push_str(header);
        out.push_str(eol);
        out.push_str(eol);
    }
    if !lines.is_empty() {
        out.push_str(&lines.join("\n").replace('\n', eol));
        out.push_str(eol);
    }
    out
}

/// Every block trimmed, children included. A block whose text was nothing but
/// blank lines and that has no children is dropped rather than left as a stray
/// empty bullet.
fn trim_blocks(blocks: Vec<BlockDto>, trim: ImportTrimOptions) -> Vec<BlockDto> {
    let mut kept = Vec::with_capacity(blocks.len());
    for mut block in blocks {
        let raw = trim_block_raw(&block.raw, trim);
        block.children = trim_blocks(block.children, trim);
        if raw.trim().is_empty() && block.children.is_empty() {
            continue;
        }
        block.raw = raw;
        kept.push(block);
    }
    kept
}

/// One block's text with the enabled trims applied.
fn trim_block_raw(raw: &str, trim: ImportTrimOptions) -> String {
    if !trim.blank_lines && !trim.line_spaces {
        return raw.to_owned();
    }
    let mut lines: Vec<String> = raw.split('\n').map(str::to_owned).collect();
    if trim.line_spaces {
        trim_line_spaces(raw, &mut lines);
    }
    if trim.blank_lines {
        while lines.first().is_some_and(|line| line.trim().is_empty()) {
            lines.remove(0);
        }
        while lines.last().is_some_and(|line| line.trim().is_empty()) {
            lines.pop();
        }
    }
    lines.join("\n")
}

/// Each line's edge bytes removed, keeping every line a literal container holds
/// and the indentation of structure: list items, quotes, tables, headings,
/// Org directives, definitions, and a continuation indented deeper than the
/// list item it belongs to.
fn trim_line_spaces(raw: &str, lines: &mut [String]) {
    let containers = literal_containers(raw);
    let mut structure_indent: Option<usize> = None;
    let mut at = 0usize;
    for line in lines.iter_mut() {
        let start = at;
        at += line.len() + 1;
        if containers
            .iter()
            .any(|(from, to)| *from <= start && start < *to)
        {
            structure_indent = None;
            continue;
        }
        let trimmed = line.trim_end_matches([' ', '\t']);
        let indent = trimmed.len() - trimmed.trim_start_matches([' ', '\t']).len();
        let body = &trimmed[indent..];
        if is_bare_list_item(trimmed) {
            // The one space after a bare marker is what makes it a list item.
            *line = format!("{trimmed} ");
            structure_indent = Some(indent);
            continue;
        }
        let structural = is_structure_line(body);
        let continuation = indent > 0 && structure_indent.is_some_and(|outer| indent > outer);
        structure_indent = if structural || continuation {
            Some(indent)
        } else {
            None
        };
        *line = if structural || continuation {
            trimmed.to_owned()
        } else {
            body.to_owned()
        };
    }
}

/// The literal containers of `raw` as (first line start, end) byte ranges.
pub(super) fn literal_containers(raw: &str) -> Vec<(usize, usize)> {
    let regions = tine_core::block_regions::parse_document(raw, false);
    if regions.quarantined {
        return Vec::new();
    }
    regions
        .literal_blocks
        .iter()
        .map(|block| {
            let from = raw[..block.range.0.min(raw.len())]
                .rfind('\n')
                .map_or(0, |at| at + 1);
            (from, block.range.1.min(raw.len()))
        })
        .collect()
}

/// A bare `-`/`+`/`*`/`1.`/`1)` marker, optionally with an empty checkbox.
fn is_bare_list_item(line: &str) -> bool {
    let text = line.trim_start_matches([' ', '\t']);
    let rest = if let Some(rest) = text.strip_prefix(['-', '+', '*']) {
        rest
    } else {
        let digits = text.trim_start_matches(|c: char| c.is_ascii_digit());
        if digits.len() == text.len() {
            return false;
        }
        match digits.strip_prefix(['.', ')']) {
            Some(rest) => rest,
            None => return false,
        }
    };
    let rest = rest.trim_start_matches([' ', '\t']);
    let rest = rest
        .strip_prefix('[')
        .and_then(|rest| rest.strip_prefix([' ', 'x', 'X', '-']))
        .and_then(|rest| rest.strip_prefix(']'))
        .unwrap_or(rest);
    rest.is_empty()
}

/// A line whose marker (or directive) makes its start meaningful.
fn is_structure_line(body: &str) -> bool {
    if body.starts_with(['>', '|', '#', ':']) {
        return true;
    }
    if let Some(rest) = body.strip_prefix(['-', '+', '*']) {
        return rest.is_empty() || rest.starts_with([' ', '\t']);
    }
    let digits = body.trim_start_matches(|c: char| c.is_ascii_digit());
    digits.len() < body.len() && digits.starts_with(['.', ')'])
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOTH: ImportTrimOptions = ImportTrimOptions {
        blank_lines: true,
        line_spaces: true,
    };

    #[test]
    fn blank_lines_go_from_a_block_s_edges() {
        let blank_only = ImportTrimOptions {
            blank_lines: true,
            line_spaces: false,
        };
        assert_eq!(
            trim_block_raw("\n\n  alpha\n\nbeta\n\n", blank_only),
            "  alpha\n\nbeta"
        );
        assert_eq!(trim_block_raw("alpha", BOTH), "alpha");
        assert_eq!(trim_block_raw("\n \n", BOTH), "");
    }

    #[test]
    fn edge_spaces_go_except_where_indentation_means_structure() {
        assert_eq!(
            trim_block_raw("  prose line   \n   下一行\t", BOTH),
            "prose line\n下一行"
        );
        assert_eq!(
            trim_block_raw("+ item   \n  + nested  \n    continuation   ", BOTH),
            "+ item\n  + nested\n    continuation"
        );
        assert_eq!(
            trim_block_raw("> quote  \n| a | b |  \n## heading   ", BOTH),
            "> quote\n| a | b |\n## heading"
        );
        // A bare marker keeps the one space its renderer needs.
        assert_eq!(trim_block_raw("+ \n-  ", BOTH), "+ \n- ");
    }

    #[test]
    fn a_literal_container_keeps_every_byte() {
        let raw = "```js\n  const  x = 1;   \n```\n  after   ";
        assert_eq!(
            trim_block_raw(raw, BOTH),
            "```js\n  const  x = 1;   \n```\nafter"
        );
    }

    #[test]
    fn a_trimmed_page_keeps_its_header_and_becomes_an_outline() {
        let content = "imported-at:: 2026-12-20T10:00:00\nimported-from:: 'C:/vault/note.md'\n\n# Heading   \n\n  prose line  \n\n```sh\n  keep  \n```\n";
        let text = trim_imported_content(content, BOTH);
        // The record properties stay the page header; the heading owns its
        // section as child outline blocks (prose and the fenced code block),
        // their edges trimmed while the fence's content stays untouched.
        assert_eq!(
            text,
            "imported-at:: 2026-12-20T10:00:00\nimported-from:: 'C:/vault/note.md'\n\n- # Heading\n\t- prose line\n\t- ```sh\n\t    keep  \n\t  ```\n"
        );
    }
}
