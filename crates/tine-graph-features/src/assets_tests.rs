use super::*;

const TEST_ASSET_MAX_BYTES: u64 = 16;

#[test]
fn nested_asset_reads_and_openers_stay_inside_assets() {
    let root = crate::test_support::fresh_dir("tine-nested-assets-");
    std::fs::create_dir_all(root.join("pages")).unwrap();
    std::fs::create_dir_all(root.join("assets/sub")).unwrap();
    std::fs::write(root.join("assets/sub/x.png"), b"png").unwrap();
    std::fs::write(root.join("outside.png"), b"outside").unwrap();
    let store = Store::open(&root, Default::default()).unwrap().0;
    assert_eq!(
        read_asset(&store, "sub/x.png", TEST_ASSET_MAX_BYTES).unwrap(),
        b"png"
    );
    validate_stream_asset(&store, "sub/x.png").unwrap();
    assert_eq!(
        path_for_os_handoff(&store, "sub/x.png").unwrap(),
        // The handoff path is canonical (a verbatim `\\?\` path on Windows), as on master.
        root.join("assets/sub/x.png").canonicalize().unwrap()
    );
    for bad in [
        "../outside.png",
        "/outside.png",
        "C:/outside.png",
        "C:outside.png",
        "sub/../x.png",
        "sub\\x.png",
    ] {
        assert!(
            read_asset(&store, bad, TEST_ASSET_MAX_BYTES).is_err(),
            "{bad}"
        );
        assert!(validate_stream_asset(&store, bad).is_err(), "{bad}");
        assert!(path_for_os_handoff(&store, bad).is_err(), "{bad}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&root, root.join("assets/escape")).unwrap();
        assert!(read_asset(&store, "escape/outside.png", TEST_ASSET_MAX_BYTES).is_err());
        assert!(validate_stream_asset(&store, "escape/outside.png").is_err());
        assert!(path_for_os_handoff(&store, "escape/outside.png").is_err());
    }
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn asset_open_accepts_files_directories_and_the_assets_root() {
    // GH #367: the OS opener takes a regular file, a nested directory, and the
    // empty name (the assets root); traversal, missing names and escapes still
    // fail, and the edit handoff keeps its regular-file gate.
    let root = crate::test_support::fresh_dir("tine-asset-open-");
    let nested = root.join("assets/some dir/报表");
    std::fs::create_dir_all(root.join("pages")).unwrap();
    std::fs::create_dir_all(&nested).unwrap();
    let file = nested.join("API ref.docx");
    std::fs::write(&file, b"doc").unwrap();
    let store = Store::open(&root, Default::default()).unwrap().0;
    let canonical = |p: std::path::PathBuf| p.canonicalize().unwrap();
    assert_eq!(
        path_for_os_open(&store, "").unwrap(),
        canonical(root.join("assets"))
    );
    assert_eq!(
        path_for_os_open(&store, "some dir").unwrap(),
        canonical(root.join("assets/some dir"))
    );
    assert_eq!(
        path_for_os_open(&store, "some dir/报表").unwrap(),
        canonical(nested.clone())
    );
    assert_eq!(
        path_for_os_open(&store, "some dir/报表/API ref.docx").unwrap(),
        canonical(file)
    );
    for bad in [
        "../outside",
        "/outside",
        "back\\slash.png",
        "missing.png",
        "sub/../x",
    ] {
        assert!(
            path_for_os_open(&store, bad).is_err(),
            "must reject {bad:?}"
        );
    }
    assert!(path_for_os_handoff(&store, "some dir").is_err());
    #[cfg(unix)]
    {
        std::fs::create_dir_all(root.join("outside-dir")).unwrap();
        std::os::unix::fs::symlink(root.join("outside-dir"), root.join("assets/escape")).unwrap();
        assert!(path_for_os_open(&store, "escape").is_err());
    }
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_bounded_asset_read_refuses_an_oversized_file_and_accepts_the_limit() {
    const EXACT_MAX_BYTES: u64 = 5;
    const TOO_SMALL_MAX_BYTES: u64 = EXACT_MAX_BYTES - 1;
    let root = crate::test_support::fresh_dir("tine-bounded-asset-read-");
    std::fs::create_dir_all(root.join("pages")).unwrap();
    std::fs::create_dir_all(root.join("assets")).unwrap();
    std::fs::write(root.join("assets/large.pdf"), b"12345").unwrap();
    let store = Store::open(&root, Default::default()).unwrap().0;
    assert_eq!(
        read_asset(&store, "large.pdf", EXACT_MAX_BYTES).unwrap(),
        b"12345",
        "a file exactly at the limit is read"
    );
    assert!(
        matches!(
            read_asset(&store, "large.pdf", TOO_SMALL_MAX_BYTES),
            Err(AssetAccessError::Store(StoreError::TooLarge {
                limit: 4,
                ..
            }))
        ),
        "one byte over the limit is refused before any bytes are returned"
    );
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

/// Through the store: for a sole reference in each spelling the link-target
/// owner reads, the orphan list leaves out exactly the file the reader shows
/// and trash refuses it. Look-alikes the reader does not show stay unused.
#[test]
fn orphans_and_trash_see_the_file_the_reader_shows() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for folder in ["pages", "journals", "assets/sub"] {
        std::fs::create_dir_all(root.join(folder)).unwrap();
    }
    let page = [
        "- ![x](../ASSETS/upper.png)",
        "- ![x](../assets%5Cbackslash.png)",
        "- ![x](../assets/sub%5Cnested.png)",
        "- {{img ../assets/macro.png, 200}}",
        "- [[../assets/org-bare.png]]",
        "- <video poster=\"../assets/poster.png\"></video>",
        "- [:img {:src \"../assets/hiccup.png\"}]",
        "- ![x](../assets/photo%23v2.png)",
        "- ![x](../assets/demo%2520v2.png)",
    ];
    std::fs::write(root.join("pages/a.md"), page.join("\n") + "\n").unwrap();
    let shown = [
        "upper.png",
        "backslash.png",
        "macro.png",
        "org-bare.png",
        "poster.png",
        "hiccup.png",
        "photo#v2.png",
        "demo%20v2.png",
    ];
    // Look-alikes the reader does not show: the twice-decoded spelling, and
    // a file nothing names.
    let others = ["demo v2.png", "unused.png"];
    for name in shown.iter().chain(&others).chain(&["sub/nested.png"]) {
        std::fs::write(root.join("assets").join(name), name.as_bytes()).unwrap();
    }
    let (store, _, _) = Store::open(root, Default::default()).unwrap();

    let orphans: Vec<String> = orphan_assets(&store)
        .unwrap()
        .into_iter()
        .map(|asset| asset.name)
        .collect();
    for name in shown {
        assert!(
            !orphans.contains(&name.to_owned()),
            "{name} listed as unused: {orphans:?}"
        );
    }
    assert!(orphans.contains(&"unused.png".to_owned()), "{orphans:?}");
    assert!(orphans.contains(&"demo v2.png".to_owned()), "{orphans:?}");

    for name in shown {
        assert_eq!(
            trash_asset(&store, name).unwrap(),
            TrashOutcome::Referenced,
            "{name}"
        );
        assert!(root.join("assets").join(name).exists(), "{name}");
    }
    assert_eq!(
        trash_asset(&store, "unused.png").unwrap(),
        TrashOutcome::Trashed
    );
    store.close();
}

/// Through the store: an in-use attachment is never offered for trash when a
/// surface opens it under another spelling than develop's liveness kept (a
/// case-folding volume's other case, an uppercase folder with an escape and
/// a query, a player macro, a bare PDF the reader opens in `assets/`, an
/// `hls__` pointer, an entity-spelled HTML source). The orphan list leaves
/// each out and the trash recheck refuses it; a file nothing names stays
/// unused and trashable.
#[test]
fn an_in_use_attachment_is_never_offered_for_trash() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for folder in ["pages", "journals", "assets"] {
        std::fs::create_dir_all(root.join(folder)).unwrap();
    }
    let page = [
        "- ![x](../assets/Pic.png)",
        "- ![x](../ASSETS/a%20b.png?rev=1)",
        "- {{video ../assets/clip.mp4}}",
        "- [g](guide.pdf)",
        "- <img src=\"../assets/r&#101;al.png\">",
    ];
    std::fs::write(root.join("pages/a.md"), page.join("\n") + "\n").unwrap();
    std::fs::write(
        root.join("pages/hls__report.md"),
        "file-path:: ../ASSETS/my report.pdf\n\n- highlight\n",
    )
    .unwrap();
    let shown = [
        "pic.png",
        "a b.png",
        "clip.mp4",
        "guide.pdf",
        "real.png",
        "my report.pdf",
    ];
    for name in shown.iter().chain(&["unused.png"]) {
        std::fs::write(root.join("assets").join(name), name.as_bytes()).unwrap();
    }
    let (store, _, _) = Store::open(root, Default::default()).unwrap();
    let orphans: Vec<String> = orphan_assets(&store)
        .unwrap()
        .into_iter()
        .map(|asset| asset.name)
        .collect();
    let listed: Vec<&str> = shown
        .iter()
        .copied()
        .filter(|name| orphans.iter().any(|o| o == name))
        .collect();
    assert!(listed.is_empty(), "in use but listed as unused: {listed:?}");
    assert_eq!(orphans, ["unused.png"]);
    for name in shown {
        assert_eq!(
            trash_asset(&store, name).unwrap(),
            TrashOutcome::Referenced,
            "{name}"
        );
        assert!(root.join("assets").join(name).exists(), "{name}");
    }
    assert_eq!(
        trash_asset(&store, "unused.png").unwrap(),
        TrashOutcome::Trashed
    );
    store.close();
}

/// Nested media folders are part of the unused-media inventory, while PDF
/// area-image folders (named for a top-level `.edn` sidecar key) stay
/// protected with their sidecar. Trash accepts a nested assets-relative path.
#[test]
fn nested_orphans_are_listed_and_trashed_while_pdf_area_stores_stay_protected() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for folder in ["pages", "assets/ppt", "assets/docs", "assets/paper"] {
        std::fs::create_dir_all(root.join(folder)).unwrap();
    }
    std::fs::write(
        root.join("pages/a.md"),
        "- ![slide](../assets/ppt/used.png)\n- [doc](../assets/docs/used.pdf)\n",
    )
    .unwrap();
    for name in [
        "ppt/used.png",
        "ppt/unused.png",
        "docs/used.pdf",
        "paper/2_area_42.png",
        "top.png",
    ] {
        std::fs::write(root.join("assets").join(name), name.as_bytes()).unwrap();
    }
    std::fs::write(root.join("assets/paper.edn"), "{:highlights []}").unwrap();
    std::fs::write(root.join("assets/ppt/notes.edn"), "{}").unwrap();
    let (store, _, _) = Store::open(root, Default::default()).unwrap();

    let orphans: Vec<String> = orphan_assets(&store)
        .unwrap()
        .into_iter()
        .map(|asset| asset.name)
        .collect();
    assert_eq!(orphans, ["ppt/unused.png", "top.png"]);
    assert_eq!(
        trash_asset(&store, "ppt/used.png").unwrap(),
        TrashOutcome::Referenced
    );
    assert!(root.join("assets/ppt/used.png").exists());
    assert_eq!(
        trash_asset(&store, "ppt/unused.png").unwrap(),
        TrashOutcome::Trashed
    );
    assert!(!root.join("assets/ppt/unused.png").exists());
    assert!(trash_asset(&store, "../pages/a.md").is_err());
    store.close();
}

/// Through the store, the second review's traces: a whitespace-only name the
/// fold empties, `hls__` pointers through the parser (mixed-case Markdown
/// key, Org directive, Org drawer, an extensionless PDF outside `assets/`),
/// an image macro split at U+FEFF, and a graph-file link through a second
/// `assets` segment to an extensionless file. Each stays off the orphan list
/// and the trash recheck refuses it.
#[test]
fn the_second_reviews_in_use_files_are_never_offered_for_trash() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for folder in ["pages", "journals", "assets"] {
        std::fs::create_dir_all(root.join(folder)).unwrap();
    }
    let page = [
        "- [blank](../assets/%20)",
        "- [tab](../assets/%09)",
        "- [nbsp](../assets/%C2%A0)",
        "- [wide](../assets/%E3%80%80)",
        "- {{img ../assets/x.png\u{feff}100}}",
        "- [x](%61ssets/../%61ssets/README)",
    ];
    std::fs::write(root.join("pages/a.md"), page.join("\n") + "\n").unwrap();
    for (file, text) in [
        ("pages/hls__m.md", "File-Path:: ../assets/m.pdf\n\n- h\n"),
        ("pages/hls__r.md", "file-path:: /outside/report\n\n- h\n"),
        ("pages/hls__o.org", "#+File-Path: o.pdf\n\n* h\n"),
        (
            "pages/hls__d.org",
            ":PROPERTIES:\n:file-path: d.pdf\n:END:\n\n* h\n",
        ),
    ] {
        std::fs::write(root.join(file), text).unwrap();
    }
    // Windows cannot hold a file named only a space or a tab, so those two links name no file there.
    let shown: Vec<&str> = [
        " ", "\t", "\u{a0}", "\u{3000}", "x.png", "README", "m.pdf", "report", "o.pdf", "d.pdf",
    ]
    .into_iter()
    .filter(|name| !cfg!(windows) || !matches!(*name, " " | "\t"))
    .collect();
    for name in shown.iter().chain(&["unused.png"]) {
        std::fs::write(root.join("assets").join(name), b"x").unwrap();
    }
    let (store, _, _) = Store::open(root, Default::default()).unwrap();
    let orphans: Vec<String> = orphan_assets(&store)
        .unwrap()
        .into_iter()
        .map(|asset| asset.name)
        .collect();
    assert_eq!(orphans, ["unused.png"], "in use but listed as unused");
    for name in shown {
        assert_eq!(
            trash_asset(&store, name).unwrap(),
            TrashOutcome::Referenced,
            "{name:?}"
        );
        assert!(root.join("assets").join(name).exists(), "{name:?}");
    }
    store.close();
}

/// Content-identical assets group by SHA-256 and keep reference state and
/// openable referring pages; hidden files, empty files, sidecars, and PDF
/// area stores stay out of the duplicate inventory.
#[test]
fn duplicate_assets_groups_identical_media_and_reports_referring_pages() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for folder in ["pages", "assets/ppt", "assets/paper"] {
        std::fs::create_dir_all(root.join(folder)).unwrap();
    }
    std::fs::write(root.join("pages/a.md"), "- ![u](../assets/used.png)\n").unwrap();
    std::fs::write(root.join("pages/b.md"), "- ![u](../assets/used.png)\n").unwrap();
    for (name, bytes) in [
        ("used.png", b"used".as_slice()),
        ("used-copy.png", b"used".as_slice()),
        ("a.png", b"same".as_slice()),
        ("copy.png", b"same".as_slice()),
        ("ppt/nested.png", b"same".as_slice()),
        (".hidden.png", b"same".as_slice()),
        ("paper/area_1.png", b"same".as_slice()),
        ("empty1.png", b"".as_slice()),
        ("empty2.png", b"".as_slice()),
    ] {
        std::fs::write(root.join("assets").join(name), bytes).unwrap();
    }
    std::fs::write(root.join("assets/paper.edn"), "{:highlights []}").unwrap();
    std::fs::write(root.join("assets/notes.edn"), b"same").unwrap();
    let (store, _, _) = Store::open(root, Default::default()).unwrap();
    let groups = duplicate_assets(&store).unwrap();
    assert_eq!(groups.len(), 2, "{groups:?}");

    let same = &groups[0];
    assert_eq!(same.size, 4);
    assert_eq!(same.wasted_bytes, 8);
    let same_names: Vec<&str> = same.copies.iter().map(|copy| copy.name.as_str()).collect();
    assert_eq!(same_names, ["a.png", "copy.png", "ppt/nested.png"]);
    assert!(same.copies.iter().all(|copy| !copy.referenced));

    let used = &groups[1];
    assert_eq!(used.size, 4);
    assert_eq!(used.wasted_bytes, 4);
    let used_names: Vec<&str> = used.copies.iter().map(|copy| copy.name.as_str()).collect();
    assert_eq!(used_names, ["used-copy.png", "used.png"]);
    assert!(!used.copies[0].referenced);
    assert!(used.copies[0].referenced_by.is_empty());
    assert!(used.copies[1].referenced);
    assert_eq!(
        used.copies[1].referenced_by,
        ["a", "b"]
            .into_iter()
            .map(|name| AssetReferrer {
                name: name.to_owned(),
                kind: tine_core::model::PageKind::Page,
            })
            .collect::<Vec<_>>()
    );
    store.close();
}

#[test]
fn file_rev_streams_the_same_revision_as_read() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("assets")).unwrap();
    std::fs::write(root.join("assets/a.bin"), b"streamed revision").unwrap();
    let (store, _, _) = Store::open(root, Default::default()).unwrap();
    let id = store.file_id(Area::Assets, "a.bin").unwrap();
    let (bytes, rev) = store.read(&id, None).unwrap();
    let (streamed, len) = store.file_rev(&id).unwrap();
    assert_eq!(streamed, rev);
    assert_eq!(len, bytes.len() as u64);
    let missing = store.file_id(Area::Assets, "gone.bin").unwrap();
    assert!(matches!(
        store.file_rev(&missing),
        Err(StoreError::NotFound(_))
    ));
    store.close();
}

/// A batch trash reports one item at a time: small orphan files move
/// together, a still-referenced file is kept, and missing or invalid names
/// fail without stopping the rest.
#[test]
fn trash_assets_moves_small_orphans_and_keeps_referenced_ones() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for folder in ["pages", "assets/ppt"] {
        std::fs::create_dir_all(root.join(folder)).unwrap();
    }
    std::fs::write(root.join("pages/a.md"), "- ![used](../assets/used.png)\n").unwrap();
    for name in ["used.png", "a.png", "ppt/b.png", "c.png"] {
        std::fs::write(root.join("assets").join(name), name.as_bytes()).unwrap();
    }
    let (store, _, _) = Store::open(root, Default::default()).unwrap();
    let names: Vec<String> = [
        "used.png",
        "a.png",
        "missing.png",
        "ppt/b.png",
        "../pages/a.md",
        "c.png",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    let mut progress = Vec::new();
    let summary = trash_assets(&store, &names, &|| false, &mut |p| progress.push(*p));
    assert_eq!(
        summary,
        BatchTrashSummary {
            moved: 3,
            kept: 1,
            failed: 2,
            processed: 6,
        }
    );
    assert_eq!(progress.len(), 6);
    assert_eq!(
        progress.last().copied(),
        Some(BatchTrashProgress {
            processed: 6,
            total: 6,
            moved: 3,
            kept: 1,
            failed: 2,
        })
    );
    assert!(root.join("assets/used.png").exists());
    for moved in ["a.png", "ppt/b.png", "c.png"] {
        assert!(!root.join("assets").join(moved).exists(), "{moved}");
    }
    assert_eq!(asset_trash_stats(&store).unwrap().count, 3);
    store.close();
}

/// A referenced item in the middle of a batch rolls the earlier items back;
/// the batch retries the rest so only the referenced file stays.
#[test]
fn trash_assets_retries_other_items_after_a_referenced_item_rolls_the_batch_back() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for folder in ["pages", "assets"] {
        std::fs::create_dir_all(root.join(folder)).unwrap();
    }
    std::fs::write(root.join("pages/a.md"), "- ![used](../assets/used.png)\n").unwrap();
    for name in ["a.png", "used.png", "c.png"] {
        std::fs::write(root.join("assets").join(name), name.as_bytes()).unwrap();
    }
    let (store, _, _) = Store::open(root, Default::default()).unwrap();
    let names: Vec<String> = ["a.png", "used.png", "c.png"]
        .into_iter()
        .map(str::to_owned)
        .collect();
    let summary = trash_assets(&store, &names, &|| false, &mut |_| {});
    assert_eq!(
        summary,
        BatchTrashSummary {
            moved: 2,
            kept: 1,
            failed: 0,
            processed: 3,
        }
    );
    assert!(root.join("assets/used.png").exists());
    assert!(!root.join("assets/a.png").exists());
    assert!(!root.join("assets/c.png").exists());
    assert_eq!(asset_trash_stats(&store).unwrap().count, 2);
    store.close();
}

/// More than one batch moves every item; stopping between items leaves the
/// rest in assets/ and reports only what was processed.
#[test]
fn trash_assets_batches_large_lists_and_stops_when_asked() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("assets")).unwrap();
    let names: Vec<String> = (0..17).map(|index| format!("f{index}.png")).collect();
    for name in &names {
        std::fs::write(root.join("assets").join(name), b"x").unwrap();
    }
    let (store, _, _) = Store::open(root, Default::default()).unwrap();
    let stop = std::sync::atomic::AtomicBool::new(false);
    let summary = trash_assets(
        &store,
        &names,
        &|| stop.load(std::sync::atomic::Ordering::Acquire),
        &mut |p| {
            if p.processed >= 1 {
                stop.store(true, std::sync::atomic::Ordering::Release);
            }
        },
    );
    assert_eq!(
        summary,
        BatchTrashSummary {
            moved: 16,
            kept: 0,
            failed: 0,
            processed: 16,
        }
    );
    assert!(root.join("assets/f16.png").exists());
    assert_eq!(asset_trash_stats(&store).unwrap().count, 16);
    store.close();
}

/// A file over the batch byte cap uses the single-asset path on its own,
/// without holding the small files in the same transaction.
#[test]
fn trash_assets_moves_a_large_file_alone_beside_small_ones() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("assets")).unwrap();
    std::fs::write(root.join("assets/a.png"), b"a").unwrap();
    std::fs::write(root.join("assets/big.bin"), vec![0u8; 9 * 1024 * 1024]).unwrap();
    std::fs::write(root.join("assets/b.png"), b"b").unwrap();
    let (store, _, _) = Store::open(root, Default::default()).unwrap();
    let names: Vec<String> = ["a.png", "big.bin", "b.png"]
        .into_iter()
        .map(str::to_owned)
        .collect();
    let summary = trash_assets(&store, &names, &|| false, &mut |_| {});
    assert_eq!(
        summary,
        BatchTrashSummary {
            moved: 3,
            kept: 0,
            failed: 0,
            processed: 3,
        }
    );
    for name in &names {
        assert!(!root.join("assets").join(name).exists(), "{name}");
    }
    assert_eq!(asset_trash_stats(&store).unwrap().count, 3);
    store.close();
}
