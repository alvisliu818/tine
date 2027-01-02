//! Bundled Guide creation and copying. A demo graph writes O(seed bytes);
//! copying performs one transaction per page and asset, O(copied bytes plus
//! each logical page lookup). Existing files are left untouched. An unknown
//! title and graph I/O errors are returned as I/O errors. Callers need no
//! graph path, name encoding, or transaction details.

use std::io;

use tine_core::config::NEW_GRAPH_CONFIG_EDN as CONFIG_EDN;
use tine_guide::{
    guide_copy_page_name, guide_link_renames, rewrite_bundled_guide_links, GUIDE_ASSETS,
    GUIDE_TEMPLATES, QUICK_CAPTURE_PNG,
};
use tine_store::{Area, Content, Input, OpenError, PageHost, Resolved, Store, TxOutcome, Why};

use crate::{store_error, tx_error};

#[derive(Debug, Clone, serde::Serialize)]
pub struct GuideCopyResult {
    pub name: String,
    pub created: bool,
    pub created_pages: Vec<String>,
    pub skipped_pages: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub replaced_pages: Vec<String>,
    pub copied_assets: Vec<String>,
}

/// Read-only review of a Guide copy before updating it: which copied pages
/// are absent, already identical to the bundled template, or locally changed.
#[derive(Debug, Clone, serde::Serialize)]
pub struct GuideCopyPreview {
    pub name: String,
    pub missing_pages: Vec<String>,
    pub unchanged_pages: Vec<String>,
    pub differing_pages: Vec<String>,
}

/// Seed and scaffold the onboarding graph; returns its chosen root.
pub fn create_demo_graph(
    parent: &std::path::Path,
    name: &str,
) -> Result<std::path::PathBuf, OpenError> {
    let config = tine_core::config::Config::parse(CONFIG_EDN);
    let mut seed = vec![
        (
            Area::Meta,
            "config.edn".to_string(),
            CONFIG_EDN.as_bytes().to_vec(),
        ),
        (
            Area::Assets,
            "quick-capture.png".to_string(),
            QUICK_CAPTURE_PNG.to_vec(),
        ),
    ];
    for template in GUIDE_TEMPLATES {
        seed.push((
            Area::Pages,
            format!(
                "{}.md",
                tine_core::model::encode_page_name(template.title, config.file_name_format)
            ),
            template.markdown.as_bytes().to_vec(),
        ));
    }
    Store::create_graph(parent, name, &seed)
}

/// An asset Guide file: no page (`Store::as_page`), so its own guarded
/// transaction with no host fence. `false` when it already exists.
fn create_asset_if_absent(tx: tine_store::Transaction<'_>) -> io::Result<bool> {
    let outcome = tx.commit();
    match &outcome {
        TxOutcome::Committed { .. } => Ok(true),
        TxOutcome::NotCommitted {
            why: Why::Conflict { .. } | Why::Refused(tine_store::Refusal::Twin { .. }),
            ..
        } => Ok(false),
        TxOutcome::NotCommitted {
            why: Why::Failed(error),
            ..
        } if error.kind == io::ErrorKind::IsADirectory => Ok(false),
        _ => tx_error(outcome).map(|_| true),
    }
}

/// A Guide page is one host operation (STEP3 §7, A-K2): a page the host
/// holds as a fileless draft is saved first, so the Guide meets it as an
/// existing page and skips it. An asset is [`create_asset_if_absent`].
fn create_if_absent(
    store: &Store,
    host: &PageHost,
    area: Area,
    rel: &str,
    bytes: &[u8],
) -> io::Result<bool> {
    let id = store.file_id(area, rel).map_err(store_error)?;
    let Some(page) = store.as_page(&id) else {
        let mut tx = store.transaction(None);
        tx.create(&id, Content::Bytes(bytes.to_vec()));
        return create_asset_if_absent(tx);
    };
    let transaction = || {
        let mut tx = store.page_plan(Some(tine_store::EditKind::ReplacePage));
        tx.create(&id, Content::Bytes(bytes.to_vec()));
        tx
    };
    let mut created = false;
    let plan = || match transaction().plan() {
        Ok(op) => {
            created = true;
            Ok(Some(op))
        }
        Err(Why::Conflict { .. } | Why::Refused(tine_store::Refusal::Twin { .. })) => {
            created = false;
            Ok(None)
        }
        Err(Why::Failed(error)) if error.kind == io::ErrorKind::IsADirectory => {
            created = false;
            Ok(None)
        }
        Err(why) => Err(crate::why_error(why)),
    };
    crate::retained::operation(
        host,
        Input::Flush,
        std::slice::from_ref(&page),
        "copying the Guide",
        "a Guide page changed repeatedly during the copy",
        crate::retained::unsaved,
        plan,
    )?;
    Ok(created)
}

/// A selected copied Guide page is replaced as one host operation. The read
/// and replacement plan run inside the retry, so an edit saved while the
/// update starts is what gets replaced (never a stale earlier revision).
fn replace_existing_page(
    store: &Store,
    host: &PageHost,
    rel: &str,
    bytes: &[u8],
) -> io::Result<bool> {
    let file = store.file_id(Area::Pages, rel).map_err(store_error)?;
    let Some(page) = store.as_page(&file) else {
        return Ok(false);
    };
    let mut replaced = false;
    crate::retained::operation(
        host,
        Input::Flush,
        std::slice::from_ref(&page),
        "updating the Guide copy",
        "a Guide page changed repeatedly during the update",
        crate::retained::unsaved,
        || {
            let (existing, rev) = match store.read(&page.file(), None) {
                Ok(read) => read,
                Err(tine_store::StoreError::NotFound(_)) => {
                    replaced = false;
                    return Ok(None);
                }
                Err(error) => return Err(crate::store_error(error)),
            };
            if existing == bytes {
                replaced = false;
                return Ok(None);
            }
            let mut tx = store.page_plan(Some(tine_store::EditKind::ReplacePage));
            tx.replace_page_bytes(&page, rev, bytes.to_vec());
            let op = crate::retained::plan(tx)?;
            replaced = true;
            Ok(Some(op))
        },
    )?;
    Ok(replaced)
}

fn viewed_template(title: &str) -> io::Result<&'static tine_guide::GuideTemplate> {
    GUIDE_TEMPLATES
        .iter()
        .find(|template| tine_core::refs::same_page(template.title, title))
        .ok_or_else(|| {
            io::Error::new(io::ErrorKind::NotFound, "unknown bundled guide page")
        })
}

fn copied_rel(name: &str, format: tine_core::config::FileNameFormat) -> String {
    format!(
        "{}.md",
        tine_core::model::encode_page_name(name, format)
    )
}

fn copied_markdown(
    template: &tine_guide::GuideTemplate,
    name: &str,
    renames: &std::collections::HashMap<String, String>,
) -> String {
    let markdown = rewrite_bundled_guide_links(template.markdown, renames);
    markdown
        .strip_prefix(&format!("title:: {}\n", template.title))
        .map(|rest| format!("title:: {name}\n{rest}"))
        .unwrap_or(markdown)
}

/// Review a Guide copy without writing: compare every existing
/// `tine-guide/<title>` page with the bundled copy's bytes.
pub fn guide_copy_preview(store: &Store, title: &str) -> io::Result<GuideCopyPreview> {
    let viewed = viewed_template(title)?;
    let renames = guide_link_renames();
    store
        .refresh(tine_store::Depth::Stamps)
        .map_err(|error| io::Error::other(format!("{error:?}")))?;
    let graph = store
        .whole_graph()
        .map_err(|error| io::Error::other(format!("{error:?}")))?;
    let mut missing_pages = Vec::new();
    let mut unchanged_pages = Vec::new();
    let mut differing_pages = Vec::new();
    for template in GUIDE_TEMPLATES {
        let name = guide_copy_page_name(template.title);
        match graph.resolve(&name, false) {
            Resolved::Existing { id, .. } => {
                let expected = copied_markdown(template, &name, &renames);
                let (existing, _) = store.read(&id.file(), None).map_err(store_error)?;
                if existing == expected.as_bytes() {
                    unchanged_pages.push(name);
                } else {
                    differing_pages.push(name);
                }
            }
            _ => missing_pages.push(name),
        }
    }
    Ok(GuideCopyPreview {
        name: guide_copy_page_name(viewed.title),
        missing_pages,
        unchanged_pages,
        differing_pages,
    })
}

fn copy_guide_pages(
    store: &Store,
    host: &PageHost,
    title: &str,
    replace_pages: &[String],
) -> io::Result<GuideCopyResult> {
    let viewed = viewed_template(title)?;
    let config = store.config();
    let renames = guide_link_renames();
    let replace: std::collections::HashSet<&str> =
        replace_pages.iter().map(String::as_str).collect();
    let mut created_pages = Vec::new();
    let mut skipped_pages = Vec::new();
    let mut replaced_pages = Vec::new();
    for template in GUIDE_TEMPLATES {
        store
            .refresh(tine_store::Depth::Stamps)
            .map_err(|error| io::Error::other(format!("{error:?}")))?;
        let graph = store
            .whole_graph()
            .map_err(|error| io::Error::other(format!("{error:?}")))?;
        let name = guide_copy_page_name(template.title);
        let rel = copied_rel(&name, config.config.file_name_format);
        let markdown = copied_markdown(template, &name, &renames);
        if matches!(graph.resolve(&name, false), Resolved::Existing { .. }) {
            if replace.contains(name.as_str()) {
                if replace_existing_page(store, host, &rel, markdown.as_bytes())? {
                    replaced_pages.push(name);
                } else {
                    skipped_pages.push(name);
                }
            } else {
                skipped_pages.push(name);
            }
            continue;
        }
        if create_if_absent(store, host, Area::Pages, &rel, markdown.as_bytes())? {
            created_pages.push(name);
        } else {
            skipped_pages.push(name);
        }
    }
    let mut copied_assets = Vec::new();
    for asset in GUIDE_ASSETS {
        if create_if_absent(store, host, Area::Assets, asset.name, asset.bytes)? {
            copied_assets.push(asset.name.to_string());
        }
    }
    Ok(GuideCopyResult {
        name: guide_copy_page_name(viewed.title),
        created: !created_pages.is_empty() || !copied_assets.is_empty(),
        created_pages,
        skipped_pages,
        replaced_pages,
        copied_assets,
    })
}

/// Copy every Guide page in template order and the bundled assets in manifest
/// (sorted) order. Each file commits independently; an existing page or asset is skipped.
pub fn copy_guide_into_graph(
    store: &Store,
    host: &PageHost,
    title: &str,
) -> io::Result<GuideCopyResult> {
    copy_guide_pages(store, host, title, &[])
}

/// Apply an explicitly reviewed Guide update: bundled pages are created when
/// missing, and only the named existing `tine-guide/` copies are replaced.
/// Everything else keeps its current bytes.
pub fn update_guide_copy(
    store: &Store,
    host: &PageHost,
    title: &str,
    replace_pages: &[String],
) -> io::Result<GuideCopyResult> {
    copy_guide_pages(store, host, title, replace_pages)
}
