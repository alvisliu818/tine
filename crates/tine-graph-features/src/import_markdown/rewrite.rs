//! The Markdown image-rewrite parser: inline `![…](…)`, Obsidian `![[…]]`
//! and HTML `<img>` targets, with fenced and inline code left untouched.
//! A resolvable `<img>` keeps its HTML tag and attributes; only its `src`
//! value is rewritten to the copied graph asset (the raw-HTML renderer
//! resolves graph assets itself), so the original markup survives import.
//! Split out of `import_markdown.rs` to keep that file under the size ratchet.

use super::*;

// ---------------------------------------------------------- markdown rewrite

enum TargetOutcome {
    Rewritten(String),
    Missing,
    Ignored,
}

/// A Markdown link/image destination. Reused graph assets can carry spaces or
/// parentheses (`slide (2).png`), so angle-bracket those destinations exactly
/// like `imported-from`; raw `<img src>` attributes keep the bare path.
fn markdown_destination(target: &str) -> String {
    if target.contains(|ch: char| ch.is_whitespace() || ch == '(' || ch == ')') {
        format!("<{target}>")
    } else {
        target.to_owned()
    }
}

/// Replace a parsed destination span, including surrounding `<...>` when the
/// source wrote one, so a rewritten Markdown target stays one valid destination.
fn destination_edit(markdown: &str, parsed: &ParsedImage, target: &str) -> (usize, usize, String) {
    let bytes = markdown.as_bytes();
    let bracketed = parsed.dest_start > 0
        && bytes.get(parsed.dest_start - 1) == Some(&b'<')
        && bytes.get(parsed.dest_end) == Some(&b'>');
    let (start, end) = if bracketed {
        (parsed.dest_start - 1, parsed.dest_end + 1)
    } else {
        (parsed.dest_start, parsed.dest_end)
    };
    (start, end, markdown_destination(target))
}

#[allow(clippy::too_many_arguments)]
fn rewrite_target(
    raw: &str,
    wiki: bool,
    note_dir: &Path,
    source_root: &Path,
    images: &ImageIndex,
    assets: &mut AssetImporter<'_>,
    page_id: &str,
    contained: bool,
) -> TargetOutcome {
    let trimmed = raw.trim();
    if trimmed.is_empty() || is_remote_target(trimmed) {
        return TargetOutcome::Ignored;
    }
    let Some(path) = images.resolve(trimmed, note_dir, source_root, wiki, contained) else {
        return if looks_like_image_target(trimmed) {
            TargetOutcome::Missing
        } else {
            TargetOutcome::Ignored
        };
    };
    match assets.asset_for(&path) {
        Ok(name) => TargetOutcome::Rewritten(asset_target(page_id, &name)),
        Err(_) => TargetOutcome::Missing,
    }
}

fn looks_like_image_target(raw: &str) -> bool {
    let path_part = raw
        .strip_prefix('<')
        .and_then(|rest| rest.strip_suffix('>'))
        .unwrap_or(raw);
    let path_part = path_part.split(['?', '#']).next().unwrap_or(path_part);
    Path::new(path_part)
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| IMAGE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Copy one linked local attachment into the graph's assets and return its
/// page-relative target. Page files, web/mail destinations and anchors stay
/// untouched; a missing file also stays as written, so a dead link in the
/// source stays visible instead of pointing at a file nothing created.
fn rewrite_attachment(
    raw: &str,
    note_dir: &Path,
    source_root: &Path,
    assets: &mut AssetImporter<'_>,
    page_id: &str,
    contained: bool,
) -> Option<String> {
    let trimmed = raw.trim();
    let dest = trimmed
        .strip_prefix('<')
        .and_then(|rest| rest.strip_suffix('>'))
        .unwrap_or(trimmed);
    let path_part = dest.split(['?', '#']).next().unwrap_or(dest);
    if path_part.is_empty() || path_part.starts_with('#') || is_remote_target(path_part) {
        return None;
    }
    let extension = Path::new(path_part)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    // A link to another note is a page reference, not an attachment.
    if matches!(extension.as_str(), "md" | "markdown" | "org") {
        return None;
    }
    let path = resolve_attachment_file(path_part, note_dir, source_root, contained)?;
    let name = assets.asset_for(&path).ok()?;
    Some(asset_target(page_id, &name))
}

/// The local file an attachment destination names: the note's own folder
/// first, then the import's source root, then the same path with its leading
/// `../` steps dropped (a vault whose `assets/` sits beside the note). A folder
/// import stays inside its source root; a single-file import may follow a `../`
/// step outside the note's folder.
fn resolve_attachment_file(
    path_part: &str,
    note_dir: &Path,
    source_root: &Path,
    contained: bool,
) -> Option<PathBuf> {
    let decoded = percent_decode(path_part);
    let candidate = Path::new(&decoded);
    if candidate.is_absolute() {
        let path = std::fs::canonicalize(candidate).ok()?;
        return (path.is_file() && !contained).then_some(path);
    }
    let stripped = strip_leading_parent_steps(&decoded);
    [
        note_dir.join(&decoded),
        source_root.join(&decoded),
        note_dir.join(&stripped),
        source_root.join(&stripped),
    ]
    .into_iter()
    .find(|path| path.is_file() && (!contained || path.starts_with(source_root)))
}

/// Rewrite image references in one Markdown document. Returns the new text
/// and how many local image references could not be resolved.
pub(super) fn rewrite_markdown(
    markdown: &str,
    note_path: &Path,
    source_root: &Path,
    images: &ImageIndex,
    assets: &mut AssetImporter<'_>,
    page_id: &str,
    contained: bool,
) -> (String, usize) {
    let note_dir = note_path.parent().unwrap_or(source_root);
    let bytes = markdown.as_bytes();
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    let mut missing = 0usize;
    let mut fence: Option<(u8, usize)> = None;
    let mut line_start = true;
    let mut i = 0usize;

    while i < bytes.len() {
        if line_start {
            line_start = false;
            let line_end = markdown[i..]
                .find('\n')
                .map(|offset| i + offset)
                .unwrap_or(bytes.len());
            let line = &markdown[i..line_end];
            let trimmed = line.trim_start_matches(' ');
            let indent = line.len() - trimmed.len();
            if indent <= 3 {
                let first = trimmed.as_bytes().first().copied();
                if let Some(ch) = first.filter(|ch| matches!(ch, b'`' | b'~')) {
                    let run = trimmed.bytes().take_while(|byte| *byte == ch).count();
                    if run >= 3 {
                        match fence {
                            Some((open_ch, open_len))
                                if open_ch == ch
                                    && run >= open_len
                                    && trimmed[run..].trim().is_empty() =>
                            {
                                fence = None;
                                i = (line_end + 1).min(bytes.len());
                                line_start = true;
                                continue;
                            }
                            None => {
                                fence = Some((ch, run));
                                i = (line_end + 1).min(bytes.len());
                                line_start = true;
                                continue;
                            }
                            _ => {}
                        }
                    }
                }
            }
            if fence.is_some() {
                i = (line_end + 1).min(bytes.len());
                line_start = true;
                continue;
            }
        }

        let byte = bytes[i];
        if byte == b'\n' {
            line_start = true;
            i += 1;
            continue;
        }
        if byte == b'\\' {
            let step = markdown[i + 1..]
                .chars()
                .next()
                .map(char::len_utf8)
                .unwrap_or(1);
            i = (i + 1 + step).min(bytes.len());
            continue;
        }
        if byte == b'`' {
            let run = bytes[i..].iter().take_while(|byte| **byte == b'`').count();
            if let Some(end) = find_backtick_close(markdown, i + run, run) {
                i = end;
            } else {
                i += run;
            }
            continue;
        }
        if byte == b'!' && bytes.get(i + 1) == Some(&b'[') {
            if markdown[i..].starts_with("![[") {
                if let Some((end, content_start, content_end)) = find_wiki_end(markdown, i) {
                    let content = &markdown[content_start..content_end];
                    let target = content
                        .split_once('|')
                        .map(|(t, _)| t)
                        .unwrap_or(content)
                        .trim();
                    let target_path = target.split(['?', '#']).next().unwrap_or(target);
                    let looks_image = Path::new(target_path)
                        .extension()
                        .and_then(|extension| extension.to_str())
                        .map(|extension| {
                            IMAGE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
                        })
                        .unwrap_or(false);
                    if looks_image {
                        match rewrite_target(
                            target,
                            true,
                            note_dir,
                            source_root,
                            images,
                            assets,
                            page_id,
                            contained,
                        ) {
                            TargetOutcome::Rewritten(new_target) => {
                                edits.push((i, end, format!("![]({})", markdown_destination(&new_target))));
                            }
                            TargetOutcome::Missing => missing += 1,
                            TargetOutcome::Ignored => {}
                        }
                    }
                    i = end;
                    line_start = i > 0 && bytes[i - 1] == b'\n';
                    continue;
                }
            } else if let Some(parsed) = parse_markdown_image(markdown, i) {
                let raw = &markdown[parsed.dest_start..parsed.dest_end];
                match rewrite_target(
                    raw,
                    false,
                    note_dir,
                    source_root,
                    images,
                    assets,
                    page_id,
                    contained,
                ) {
                    TargetOutcome::Rewritten(new_target) => {
                        edits.push(destination_edit(markdown, &parsed, &new_target));
                    }
                    TargetOutcome::Missing => missing += 1,
                    TargetOutcome::Ignored => {
                        // `![](paper.pdf)` / `![](guide.html)` names an
                        // attachment the image index does not hold; copy it
                        // instead of leaving a link to the source folder.
                        if let Some(new_target) = rewrite_attachment(
                            raw,
                            note_dir,
                            source_root,
                            assets,
                            page_id,
                            contained,
                        ) {
                            edits.push(destination_edit(markdown, &parsed, &new_target));
                        }
                    }
                }
                i = parsed.end;
                line_start = i > 0 && bytes[i - 1] == b'\n';
                continue;
            }
        }
        if byte == b'[' && !matches!(bytes.get(i + 1), Some(b'[' | b'^')) {
            if let Some(parsed) = parse_markdown_link(markdown, i) {
                // A plain link is a local attachment when it names one (an HTML
                // walkthrough, a PDF, a zip): copy it into assets and rewrite
                // the path, so the link opens from the page.
                let raw = &markdown[parsed.dest_start..parsed.dest_end];
                if let Some(new_target) =
                    rewrite_attachment(raw, note_dir, source_root, assets, page_id, contained)
                {
                    edits.push(destination_edit(markdown, &parsed, &new_target));
                }
                i = parsed.end;
                line_start = i > 0 && bytes[i - 1] == b'\n';
                continue;
            }
        }
        if byte == b'<' && starts_img_tag(markdown, i) {
            if let Some(tag) = parse_img_tag(markdown, i) {
                if let Some((value_start, value_end)) = tag.src {
                    let raw = &markdown[value_start..value_end];
                    match rewrite_target(
                        raw,
                        false,
                        note_dir,
                        source_root,
                        images,
                        assets,
                        page_id,
                        contained,
                    ) {
                        TargetOutcome::Rewritten(new_target) => {
                            // Keep the original `<img>` tag (attributes and
                            // quotes stay as written) and only point `src` at
                            // the copied graph asset.
                            edits.push((value_start, value_end, new_target));
                        }
                        TargetOutcome::Missing => missing += 1,
                        TargetOutcome::Ignored => {}
                    }
                }
                i = tag.end;
                line_start = i > 0 && bytes[i - 1] == b'\n';
                continue;
            }
        }
        let step = markdown[i..]
            .chars()
            .next()
            .map(char::len_utf8)
            .unwrap_or(1);
        i += step;
    }

    if edits.is_empty() {
        return (markdown.to_owned(), missing);
    }
    let mut out = String::with_capacity(markdown.len() + 32);
    let mut last = 0usize;
    for (start, end, replacement) in edits {
        if start < last || end > markdown.len() {
            continue;
        }
        out.push_str(&markdown[last..start]);
        out.push_str(&replacement);
        last = end;
    }
    out.push_str(&markdown[last..]);
    (out, missing)
}

fn find_backtick_close(markdown: &str, from: usize, run: usize) -> Option<usize> {
    let bytes = markdown.as_bytes();
    let mut i = from;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            // An inline code span cannot cross a paragraph break: an unmatched
            // backtick in prose must not hide the images of later paragraphs.
            let mut next = i + 1;
            while next < bytes.len() && matches!(bytes[next], b' ' | b'\t' | b'\r') {
                next += 1;
            }
            if next >= bytes.len() || bytes[next] == b'\n' {
                return None;
            }
        }
        if bytes[i] == b'`' {
            let mut count = 0;
            while i + count < bytes.len() && bytes[i + count] == b'`' {
                count += 1;
            }
            if count == run {
                return Some(i + count);
            }
            i += count;
        } else {
            i += 1;
        }
    }
    None
}

struct ParsedImage {
    end: usize,
    dest_start: usize,
    dest_end: usize,
}

/// Parse a Markdown inline image `![alt](destination "title")` starting at
/// `start`. Returns the byte spans of the destination and the end after `)`.
fn parse_markdown_image(markdown: &str, start: usize) -> Option<ParsedImage> {
    if markdown[start..].starts_with("![[") {
        return None;
    }
    parse_bracketed(markdown, start, 2)
}

/// Parse a Markdown inline link `[label](destination "title")` starting at
/// `start`, in the image's shape.
fn parse_markdown_link(markdown: &str, start: usize) -> Option<ParsedImage> {
    parse_bracketed(markdown, start, 1)
}

/// The common shape of `![label](dest)` and `[label](dest)`: `skip` is the
/// opener's byte length (`![` or `[`). Returns the destination's byte span and
/// the end after `)`.
fn parse_bracketed(markdown: &str, start: usize, skip: usize) -> Option<ParsedImage> {
    let bytes = markdown.as_bytes();
    if bytes.get(start + skip - 1) != Some(&b'[') {
        return None;
    }
    let mut i = start + skip;
    let mut depth = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 2;
                continue;
            }
            b'[' => depth += 1,
            b']' => {
                if depth == 0 {
                    break;
                }
                depth -= 1;
            }
            b'\n' if depth == 0 => return None,
            _ => {}
        }
        i += 1;
    }
    if bytes.get(i) != Some(&b']') || bytes.get(i + 1) != Some(&b'(') {
        return None;
    }
    i += 2;
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\n' | b'\r') {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    if bytes[i] == b'<' {
        let dest_start = i + 1;
        i = dest_start;
        while i < bytes.len() && bytes[i] != b'>' {
            if bytes[i] == b'\\' {
                i += 2;
                continue;
            }
            if bytes[i] == b'\n' {
                return None;
            }
            i += 1;
        }
        if i >= bytes.len() {
            return None;
        }
        let dest_end = i;
        let end = finish_image_dest(markdown, i + 1)?;
        return Some(ParsedImage {
            end,
            dest_start,
            dest_end,
        });
    }
    let dest_start = i;
    let mut parens = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 2;
                continue;
            }
            b'(' => parens += 1,
            b')' if parens == 0 => break,
            b')' => parens -= 1,
            b' ' | b'\t' | b'\n' | b'\r' => break,
            _ => {}
        }
        i += 1;
    }
    let dest_end = i;
    if dest_end == dest_start {
        return None;
    }
    let end = finish_image_dest(markdown, i)?;
    Some(ParsedImage {
        end,
        dest_start,
        dest_end,
    })
}

fn finish_image_dest(markdown: &str, mut i: usize) -> Option<usize> {
    let bytes = markdown.as_bytes();
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\n' | b'\r') {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    if bytes[i] == b')' {
        return Some(i + 1);
    }
    if bytes[i] == b'"' || bytes[i] == b'\'' {
        let quote = bytes[i];
        i += 1;
        while i < bytes.len() {
            if bytes[i] == b'\\' {
                i += 2;
                continue;
            }
            if bytes[i] == quote {
                i += 1;
                break;
            }
            i += 1;
        }
        while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\n' | b'\r') {
            i += 1;
        }
        if bytes.get(i) == Some(&b')') {
            return Some(i + 1);
        }
    }
    None
}

fn find_wiki_end(markdown: &str, start: usize) -> Option<(usize, usize, usize)> {
    let content_start = start + 3;
    let rest = markdown.get(content_start..)?;
    let close = rest.find("]]")?;
    if rest[..close].contains('\n') {
        return None;
    }
    let content_end = content_start + close;
    Some((content_end + 2, content_start, content_end))
}

fn starts_img_tag(markdown: &str, i: usize) -> bool {
    let rest = match markdown.get(i..) {
        Some(rest) => rest,
        None => return false,
    };
    let bytes = rest.as_bytes();
    if bytes.len() < 4 || !bytes[..4].eq_ignore_ascii_case(b"<img") {
        return false;
    }
    matches!(bytes.get(4), Some(b) if b.is_ascii_whitespace() || *b == b'/' || *b == b'>')
}

struct ParsedImgTag {
    end: usize,
    src: Option<(usize, usize)>,
}

fn parse_img_tag(markdown: &str, start: usize) -> Option<ParsedImgTag> {
    let bytes = markdown.as_bytes();
    let mut quote: Option<u8> = None;
    let mut tag_end = None;
    let mut i = start + 4;
    while i < bytes.len() {
        let byte = bytes[i];
        if let Some(active) = quote {
            if byte == active {
                quote = None;
            }
        } else if byte == b'"' || byte == b'\'' {
            quote = Some(byte);
        } else if byte == b'>' {
            tag_end = Some(i);
            break;
        }
        i += 1;
    }
    let tag_end = tag_end?;
    let mut src = None;
    let mut p = start + 4;
    while p < tag_end {
        while p < tag_end && (bytes[p].is_ascii_whitespace() || bytes[p] == b'/') {
            p += 1;
        }
        let name_start = p;
        while p < tag_end
            && !bytes[p].is_ascii_whitespace()
            && !matches!(bytes[p], b'=' | b'>' | b'/')
        {
            p += 1;
        }
        if p == name_start {
            p += 1;
            continue;
        }
        let name = &markdown[name_start..p];
        while p < tag_end && bytes[p].is_ascii_whitespace() {
            p += 1;
        }
        if p >= tag_end || bytes[p] != b'=' {
            continue;
        }
        p += 1;
        while p < tag_end && bytes[p].is_ascii_whitespace() {
            p += 1;
        }
        if p >= tag_end {
            break;
        }
        let (value_start, value_end) = if bytes[p] == b'"' || bytes[p] == b'\'' {
            let active = bytes[p];
            p += 1;
            let value_start = p;
            while p < tag_end && bytes[p] != active {
                p += 1;
            }
            let value_end = p;
            if p < tag_end {
                p += 1;
            }
            (value_start, value_end)
        } else {
            let value_start = p;
            while p < tag_end && !bytes[p].is_ascii_whitespace() {
                p += 1;
            }
            (value_start, p)
        };
        if name.eq_ignore_ascii_case("src") && src.is_none() {
            src = Some((value_start, value_end));
        }
    }
    Some(ParsedImgTag {
        end: tag_end + 1,
        src,
    })
}
