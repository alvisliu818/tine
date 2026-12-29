use super::*;
use std::fs;

struct Fixture {
    _temp: tempfile::TempDir,
    root: PathBuf,
    repo: Option<Repository>,
}

impl Fixture {
    fn repo() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("graph");
        fs::create_dir_all(root.join("pages")).unwrap();
        let repo = Repository::init(&root).unwrap();
        Self {
            _temp: temp,
            root,
            repo: Some(repo),
        }
    }

    fn plain() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("graph");
        fs::create_dir_all(root.join("pages")).unwrap();
        Self {
            _temp: temp,
            root,
            repo: None,
        }
    }

    fn commit(&self, message: &str, edit: impl FnOnce()) -> Oid {
        edit();
        let repo = self.repo.as_ref().unwrap();
        let mut index = repo.index().unwrap();
        index
            .add_all(["*"], git2::IndexAddOption::DEFAULT, None)
            .unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let signature = git2::Signature::now("Test Author", "author@example.test").unwrap();
        let parent = repo.head().ok().and_then(|head| head.peel_to_commit().ok());
        let parents: Vec<&git2::Commit> = parent.iter().collect();
        repo.commit(
            Some("HEAD"),
            &signature,
            &signature,
            message,
            &tree,
            &parents,
        )
        .unwrap()
    }

    fn commit_from_parents(
        &self,
        message: &str,
        parents: &[Oid],
        update_ref: Option<&str>,
        edit: impl FnOnce(),
    ) -> Oid {
        edit();
        let repo = self.repo.as_ref().unwrap();
        let mut index = repo.index().unwrap();
        index
            .add_all(["*"], git2::IndexAddOption::DEFAULT, None)
            .unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let signature = git2::Signature::now("Test Author", "author@example.test").unwrap();
        let parent_commits: Vec<git2::Commit> = parents
            .iter()
            .map(|oid| repo.find_commit(*oid).unwrap())
            .collect();
        let parent_refs: Vec<&git2::Commit> = parent_commits.iter().collect();
        repo.commit(
            update_ref,
            &signature,
            &signature,
            message,
            &tree,
            &parent_refs,
        )
        .unwrap()
    }
}

#[test]
fn history_lists_worktree_and_touching_commits_with_version_contents() {
    let f = Fixture::repo();
    f.commit("unrelated file", || {
        fs::write(f.root.join("pages/other.md"), "other").unwrap();
    });
    let created = f.commit("create page", || {
        fs::write(f.root.join("pages/p.md"), "one\n").unwrap();
    });
    f.commit("unrelated edit", || {
        fs::write(f.root.join("pages/other.md"), "other two").unwrap();
    });
    let edited = f.commit("edit page", || {
        fs::write(f.root.join("pages/p.md"), "two\n").unwrap();
    });
    fs::write(f.root.join("pages/p.md"), "three\n").unwrap();

    let history = page_history(&f.root, "pages/p.md", None).unwrap();
    assert!(history.available);
    assert_eq!(history.reason, None);
    assert!(!history.truncated);
    assert_eq!(history.versions.len(), 3);

    let current = &history.versions[0];
    assert_eq!(current.rev, None);
    assert!(current.exists);
    assert_eq!(current.time, None);

    let edit_version = &history.versions[1];
    assert_eq!(
        edit_version.rev.as_deref(),
        Some(edited.to_string().as_str())
    );
    assert_eq!(
        edit_version.short_rev.as_deref(),
        Some(&edited.to_string()[..7])
    );
    assert_eq!(edit_version.summary.as_deref(), Some("edit page"));
    assert_eq!(edit_version.author.as_deref(), Some("Test Author"));
    assert!(edit_version.time.is_some());
    assert!(edit_version.exists);

    let create_version = &history.versions[2];
    assert_eq!(
        create_version.rev.as_deref(),
        Some(created.to_string().as_str())
    );
    assert_eq!(create_version.summary.as_deref(), Some("create page"));
    assert!(create_version.exists);

    let worktree = page_version(&f.root, "pages/p.md", None).unwrap();
    assert_eq!(worktree.text, "three\n");
    let edited_file = page_version(&f.root, "pages/p.md", Some(&edited.to_string())).unwrap();
    assert_eq!(edited_file.text, "two\n");
    let created_file = page_version(&f.root, "pages/p.md", Some(&created.to_string())).unwrap();
    assert_eq!(created_file.text, "one\n");
}

#[test]
fn deleted_page_shows_a_deletion_version_and_no_worktree_entry() {
    let f = Fixture::repo();
    let created = f.commit("create page", || {
        fs::write(f.root.join("pages/p.md"), "body\n").unwrap();
    });
    let deleted = f.commit("delete page", || {
        fs::remove_file(f.root.join("pages/p.md")).unwrap();
    });

    let history = page_history(&f.root, "pages/p.md", None).unwrap();
    assert!(history.available);
    assert_eq!(history.versions.len(), 2);
    assert_eq!(
        history.versions[0].rev.as_deref(),
        Some(deleted.to_string().as_str())
    );
    assert!(!history.versions[0].exists);
    assert_eq!(
        history.versions[1].rev.as_deref(),
        Some(created.to_string().as_str())
    );
    assert!(history.versions[1].exists);

    let deleted_file = page_version(&f.root, "pages/p.md", Some(&deleted.to_string())).unwrap();
    assert!(!deleted_file.exists);
    assert_eq!(deleted_file.text, "");
    let worktree = page_version(&f.root, "pages/p.md", None).unwrap();
    assert!(!worktree.exists);
    assert_eq!(worktree.text, "");
}

#[test]
fn missing_repository_is_reported_as_unavailable() {
    let f = Fixture::plain();
    fs::write(f.root.join("pages/p.md"), "body\n").unwrap();
    let history = page_history(&f.root, "pages/p.md", None).unwrap();
    assert!(!history.available);
    assert_eq!(history.reason.as_deref(), Some("not-repository"));
    assert!(history.versions.is_empty());
    let error = page_version(&f.root, "pages/p.md", None).unwrap_err();
    assert!(error.contains("not in a git repository"));
}

#[test]
fn history_limit_reports_truncation() {
    let f = Fixture::repo();
    f.commit("one", || fs::write(f.root.join("pages/p.md"), "1").unwrap());
    f.commit("two", || fs::write(f.root.join("pages/p.md"), "2").unwrap());
    f.commit("three", || {
        fs::write(f.root.join("pages/p.md"), "3").unwrap()
    });
    fs::write(f.root.join("pages/p.md"), "4").unwrap();

    let history = page_history(&f.root, "pages/p.md", Some(2)).unwrap();
    assert!(history.available);
    assert!(history.truncated);
    let commits: Vec<&str> = history
        .versions
        .iter()
        .filter(|version| version.rev.is_some())
        .map(|version| version.summary.as_deref().unwrap())
        .collect();
    assert_eq!(commits, ["three", "two"]);
    assert_eq!(history.versions[0].rev, None);

    let complete = page_history(&f.root, "pages/p.md", Some(3)).unwrap();
    assert!(!complete.truncated);
    assert_eq!(complete.versions.len(), 4);
}

#[test]
fn graph_in_a_repository_subdirectory_uses_its_prefixed_path() {
    let temp = tempfile::tempdir().unwrap();
    let outer = temp.path().join("outer");
    let graph = outer.join("graph");
    fs::create_dir_all(graph.join("pages")).unwrap();
    let repo = Repository::init(&outer).unwrap();
    fs::write(graph.join("pages/p.md"), "inside\n").unwrap();
    let mut index = repo.index().unwrap();
    index.add_path(Path::new("graph/pages/p.md")).unwrap();
    index.write().unwrap();
    let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
    let signature = git2::Signature::now("Test Author", "author@example.test").unwrap();
    let oid = repo
        .commit(
            Some("HEAD"),
            &signature,
            &signature,
            "add nested page",
            &tree,
            &[],
        )
        .unwrap();

    let history = page_history(&graph, "pages/p.md", None).unwrap();
    assert!(history.available);
    assert_eq!(history.versions.len(), 2);
    assert_eq!(
        history.versions[1].rev.as_deref(),
        Some(oid.to_string().as_str())
    );
    let content = page_version(&graph, "pages/p.md", Some(&oid.to_string())).unwrap();
    assert_eq!(content.text, "inside\n");
}

#[test]
fn invalid_paths_and_non_utf8_content_are_refused() {
    let f = Fixture::repo();
    f.commit("binary", || {
        fs::write(f.root.join("pages/p.md"), [0xff, 0xfe, 0xfd]).unwrap();
    });
    assert!(page_history(&f.root, "../outside.md", None).is_err());
    assert!(page_history(&f.root, "pages\\p.md", None).is_err());
    let worktree = page_version(&f.root, "pages/p.md", None).unwrap_err();
    assert!(worktree.contains("UTF-8"));
    let oid = f.repo.as_ref().unwrap().head().unwrap().target().unwrap();
    let committed = page_version(&f.root, "pages/p.md", Some(&oid.to_string())).unwrap_err();
    assert!(committed.contains("UTF-8"));
}

#[test]
fn block_history_follows_only_versions_that_change_the_block_subtree() {
    let f = Fixture::repo();
    let created = f.commit("create page", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- first\n  id:: block-1\n  - child one\n- second\n  id:: block-2\n",
        )
        .unwrap();
    });
    let edited = f.commit("edit block and child", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- first edited\n  id:: block-1\n  - child two\n- second\n  id:: block-2\n",
        )
        .unwrap();
    });
    f.commit("edit another block", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- first edited\n  id:: block-1\n  - child two\n- second changed\n  id:: block-2\n",
        )
        .unwrap();
    });
    let removed = f.commit("remove block", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- second changed\n  id:: block-2\n",
        )
        .unwrap();
    });
    let restored = f.commit("restore block", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- restored\n  id:: block-1\n- second changed\n  id:: block-2\n",
        )
        .unwrap();
    });
    fs::write(
        f.root.join("pages/p.md"),
        "- restored worktree\n  id:: block-1\n- second changed\n  id:: block-2\n",
    )
    .unwrap();

    let history = block_history(&f.root, "pages/p.md", "block-1", None).unwrap();
    assert!(history.available);
    assert!(!history.truncated);
    let summaries: Vec<Option<&str>> = history
        .versions
        .iter()
        .map(|version| version.summary.as_deref())
        .collect();
    assert_eq!(
        summaries,
        [
            None,
            Some("restore block"),
            Some("remove block"),
            Some("edit block and child"),
            Some("create page"),
        ]
    );
    assert_eq!(
        history.versions[0].rev, None,
        "worktree block is listed first"
    );
    assert!(history.versions[0].exists);
    assert!(
        !history.versions[2].exists,
        "the removing commit is listed as deleted"
    );
    assert_eq!(
        history.versions[1].rev.as_deref(),
        Some(restored.to_string().as_str())
    );
    assert_eq!(
        history.versions[3].rev.as_deref(),
        Some(edited.to_string().as_str())
    );
    assert_eq!(
        history.versions[4].rev.as_deref(),
        Some(created.to_string().as_str())
    );

    let worktree = block_version(&f.root, "pages/p.md", "block-1", None).unwrap();
    assert!(worktree.exists);
    assert!(worktree.text.contains("- restored worktree"));
    assert!(worktree.text.contains("id:: block-1"));
    assert!(!worktree.text.contains("block-2"));
    let edited_version =
        block_version(&f.root, "pages/p.md", "block-1", Some(&edited.to_string())).unwrap();
    assert!(edited_version.exists);
    assert!(edited_version.text.contains("- first edited"));
    assert!(edited_version.text.contains("- child two"));
    let deleted_version =
        block_version(&f.root, "pages/p.md", "block-1", Some(&removed.to_string())).unwrap();
    assert!(!deleted_version.exists);
    assert_eq!(deleted_version.text, "");
    assert!(block_history(&f.root, "pages/p.md", " ", None).is_err());
}

#[test]
fn block_history_finds_blocks_in_org_drawers_and_reports_empty_history() {
    let f = Fixture::repo();
    let first = f.commit("org block", || {
        fs::write(
            f.root.join("pages/p.org"),
            "* Heading\n:PROPERTIES:\n:ID: org-1\n:END:\nBody line\n",
        )
        .unwrap();
    });
    let history = block_history(&f.root, "pages/p.org", "org-1", None).unwrap();
    assert!(history.available);
    assert_eq!(history.versions.len(), 2);
    assert_eq!(
        history.versions[1].rev.as_deref(),
        Some(first.to_string().as_str())
    );
    let content = block_version(&f.root, "pages/p.org", "org-1", None).unwrap();
    assert!(content.exists);
    assert!(content.text.contains("* Heading"));
    assert!(content.text.contains("Body line"));

    let missing = block_history(&f.root, "pages/p.org", "missing-id", None).unwrap();
    assert!(missing.available);
    assert!(missing.versions.is_empty());
}

#[test]
fn block_history_falls_back_to_tree_path_for_idless_blocks() {
    let f = Fixture::repo();
    let created = f.commit("create page", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- beta\n  - beta child\n- gamma\n",
        )
        .unwrap();
    });
    let edited = f.commit("edit beta", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha edited\n- beta edited\n  - beta child edited\n- gamma\n",
        )
        .unwrap();
    });
    fs::write(
        f.root.join("pages/p.md"),
        "- alpha edited\n- beta edited worktree\n  - beta child edited\n- gamma\n",
    )
    .unwrap();

    let history = block_history_at(&f.root, "pages/p.md", "", Some(vec![1]), None).unwrap();
    assert!(history.available);
    let summaries: Vec<Option<&str>> = history
        .versions
        .iter()
        .map(|version| version.summary.as_deref())
        .collect();
    assert_eq!(summaries, [None, Some("edit beta"), Some("create page")]);
    assert_eq!(
        history.versions[2].rev.as_deref(),
        Some(created.to_string().as_str())
    );
    assert_eq!(
        history.versions[1].rev.as_deref(),
        Some(edited.to_string().as_str())
    );

    let worktree = block_version_at(&f.root, "pages/p.md", "", Some(vec![1]), None).unwrap();
    assert!(worktree.exists);
    assert!(worktree.text.contains("- beta edited worktree"));
    assert!(worktree.text.contains("- beta child edited"));
    assert!(!worktree.text.contains("- alpha edited"));
    let original = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![1]),
        Some(&created.to_string()),
    )
    .unwrap();
    assert!(original.exists);
    assert!(original.text.contains("- beta"));
    assert!(!original.text.contains("- gamma"));
    let missing = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![9]),
        Some(&created.to_string()),
    )
    .unwrap();
    assert!(!missing.exists);
    assert!(block_history_at(&f.root, "pages/p.md", "", Some(vec![1; 129]), None).is_err());
}

#[test]
fn block_history_tracks_idless_block_after_sibling_insertions() {
    let f = Fixture::repo();
    let created = f.commit("create page", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- intro\n- target\n  - target child\n- outro\n",
        )
        .unwrap();
    });
    let edited = f.commit("insert and edit target", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- intro\n- inserted\n- target revised\n  - target child revised\n- outro\n",
        )
        .unwrap();
    });
    fs::write(
        f.root.join("pages/p.md"),
        "- intro\n- inserted\n- target revised worktree\n  - target child revised\n- outro\n",
    )
    .unwrap();

    let history = block_history_at(&f.root, "pages/p.md", "", Some(vec![2]), None).unwrap();
    assert!(history.available);
    let summaries: Vec<Option<&str>> = history
        .versions
        .iter()
        .map(|version| version.summary.as_deref())
        .collect();
    assert_eq!(
        summaries,
        [None, Some("insert and edit target"), Some("create page")]
    );
    assert_eq!(
        history.versions[2].rev.as_deref(),
        Some(created.to_string().as_str())
    );
    assert_eq!(
        history.versions[1].rev.as_deref(),
        Some(edited.to_string().as_str())
    );

    let worktree = block_version_at(&f.root, "pages/p.md", "", Some(vec![2]), None).unwrap();
    assert!(worktree.exists);
    assert!(worktree.text.contains("- target revised worktree"));
    assert!(worktree.text.contains("- target child revised"));

    let original = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![2]),
        Some(&created.to_string()),
    )
    .unwrap();
    assert!(original.exists);
    assert!(
        original.text.contains("- target\n\t- target child"),
        "unexpected original text: {:?}",
        original.text
    );
    assert!(!original.text.contains("- inserted"));
    assert!(!original.text.contains("- outro"));

    let at_edit = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![2]),
        Some(&edited.to_string()),
    )
    .unwrap();
    assert!(at_edit.exists);
    assert!(at_edit
        .text
        .contains("- target revised\n\t- target child revised"));
    assert!(!at_edit.text.contains("- inserted"));
}

#[test]
fn block_history_recognizes_removed_and_restored_idless_blocks() {
    let f = Fixture::repo();
    let created = f.commit("create page", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- target\n  - child\n- gamma\n",
        )
        .unwrap();
    });
    let removed = f.commit("remove target", || {
        fs::write(f.root.join("pages/p.md"), "- alpha\n- gamma\n").unwrap();
    });
    let restored = f.commit("restore target", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- target restored\n  - child\n- gamma\n",
        )
        .unwrap();
    });

    let history = block_history_at(&f.root, "pages/p.md", "", Some(vec![1]), None).unwrap();
    assert!(history.available);
    let summaries: Vec<Option<&str>> = history
        .versions
        .iter()
        .map(|version| version.summary.as_deref())
        .collect();
    assert_eq!(
        summaries,
        [
            None,
            Some("restore target"),
            Some("remove target"),
            Some("create page")
        ]
    );
    let exists: Vec<bool> = history
        .versions
        .iter()
        .map(|version| version.exists)
        .collect();
    assert_eq!(exists, [true, true, false, true]);

    let removal_version = history
        .versions
        .iter()
        .find(|version| version.rev.as_deref() == Some(removed.to_string().as_str()))
        .unwrap();
    assert!(!removal_version.exists);
    let missing = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![1]),
        Some(&removed.to_string()),
    )
    .unwrap();
    assert!(!missing.exists);

    let original = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![1]),
        Some(&created.to_string()),
    )
    .unwrap();
    assert!(original.exists);
    assert!(
        original.text.contains("- target\n\t- child"),
        "unexpected original text: {:?}",
        original.text
    );
    assert!(!original.text.contains("- gamma"));

    let restored_version = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![1]),
        Some(&restored.to_string()),
    )
    .unwrap();
    assert!(restored_version.exists);
    assert!(restored_version
        .text
        .contains("- target restored\n\t- child"));
}

#[test]
fn block_history_tracks_idless_block_moved_to_another_parent() {
    let f = Fixture::repo();
    let created = f.commit("create page", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- Parent A\n  - target alpha\n    - target child\n  - a sibling\n- Parent B\n  - b sibling\n",
        )
        .unwrap();
    });
    f.commit("move target", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- Parent A\n  - a sibling\n- Parent B\n  - b sibling\n  - target alpha revised\n    - target child revised\n",
        )
        .unwrap();
    });

    let history = block_history_at(&f.root, "pages/p.md", "", Some(vec![1, 1]), None).unwrap();
    let summaries: Vec<Option<&str>> = history
        .versions
        .iter()
        .map(|version| version.summary.as_deref())
        .collect();
    assert_eq!(summaries, [None, Some("move target"), Some("create page")]);

    let original = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![1, 1]),
        Some(&created.to_string()),
    )
    .unwrap();
    assert!(original.exists);
    assert!(original.text.contains("- target alpha\n\t- target child"));
    assert!(!original.text.contains("- Parent A"));
    assert!(!original.text.contains("- b sibling"));

    let moved = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![1, 1]),
        history.versions[1].rev.as_deref(),
    )
    .unwrap();
    assert!(moved.exists);
    assert!(moved
        .text
        .contains("- target alpha revised\n\t- target child revised"));
}

#[test]
fn block_history_tracks_idless_block_when_parent_and_block_both_rewritten() {
    let f = Fixture::repo();
    let created = f.commit("create page", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- parent old\n  - target line\n  - sibling line\n",
        )
        .unwrap();
    });
    f.commit("rewrite parent and target", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- parent renamed completely\n  - target line edited\n  - sibling line\n",
        )
        .unwrap();
    });

    let history = block_history_at(&f.root, "pages/p.md", "", Some(vec![0, 0]), None).unwrap();
    let summaries: Vec<Option<&str>> = history
        .versions
        .iter()
        .map(|version| version.summary.as_deref())
        .collect();
    assert_eq!(
        summaries,
        [None, Some("rewrite parent and target"), Some("create page")]
    );

    let original = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![0, 0]),
        Some(&created.to_string()),
    )
    .unwrap();
    assert!(original.exists);
    assert!(original.text.contains("- target line"));
    assert!(!original.text.contains("- sibling line"));
    assert!(!original.text.contains("- parent old"));
}

#[test]
fn path_lineage_cache_merges_mappings_from_different_history_limits() {
    let lineage_key = "test-lineage-cache-merge".to_string();
    let first_history_key = "test-lineage-history-first".to_string();
    let second_history_key = "test-lineage-history-second".to_string();
    if let Ok(mut cache) = path_lineage_cache().lock() {
        cache.remove(&lineage_key);
    }
    let history = PageGitHistory {
        available: true,
        reason: None,
        versions: Vec::new(),
        truncated: false,
    };
    let mut first = PathBlockMapping::new();
    first.insert("1".repeat(40), Some(vec![1]));
    let mut second = PathBlockMapping::new();
    second.insert("2".repeat(40), Some(vec![2]));
    store_path_history_cache(
        first_history_key.clone(),
        lineage_key.clone(),
        &history,
        &first,
    );
    store_path_history_cache(
        second_history_key.clone(),
        lineage_key.clone(),
        &history,
        &second,
    );

    let merged = path_lineage_cache()
        .lock()
        .unwrap()
        .get(&lineage_key)
        .cloned()
        .unwrap();
    assert_eq!(merged.get(&"1".repeat(40)), Some(&Some(vec![1])));
    assert_eq!(merged.get(&"2".repeat(40)), Some(&Some(vec![2])));

    if let Ok(mut cache) = page_history_cache().lock() {
        cache.remove(&first_history_key);
        cache.remove(&second_history_key);
    }
    if let Ok(mut cache) = path_lineage_cache().lock() {
        cache.remove(&lineage_key);
    }
}

#[test]
fn block_history_tracks_idless_block_across_page_delete_and_restore() {
    let f = Fixture::repo();
    let created = f.commit("create page", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- target\n  - child\n- gamma\n",
        )
        .unwrap();
    });
    let deleted = f.commit("delete page", || {
        fs::remove_file(f.root.join("pages/p.md")).unwrap();
    });
    f.commit("restore page", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- target restored\n  - child\n- gamma\n",
        )
        .unwrap();
    });

    let history = block_history_at(&f.root, "pages/p.md", "", Some(vec![1]), None).unwrap();
    let summaries: Vec<Option<&str>> = history
        .versions
        .iter()
        .map(|version| version.summary.as_deref())
        .collect();
    assert_eq!(
        summaries,
        [
            None,
            Some("restore page"),
            Some("delete page"),
            Some("create page")
        ]
    );
    let exists: Vec<bool> = history
        .versions
        .iter()
        .map(|version| version.exists)
        .collect();
    assert_eq!(exists, [true, true, false, true]);

    let deleted_version = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![1]),
        Some(&deleted.to_string()),
    )
    .unwrap();
    assert!(!deleted_version.exists);

    let original = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![1]),
        Some(&created.to_string()),
    )
    .unwrap();
    assert!(original.exists);
    assert!(original.text.contains("- target\n\t- child"));
    assert!(!original.text.contains("- gamma"));
}

#[test]
fn block_history_tracks_idless_block_after_parent_level_insertion() {
    let f = Fixture::repo();
    let created = f.commit("create page", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- Parent A\n  - target\n    - child\n- Parent B\n",
        )
        .unwrap();
    });
    f.commit("insert parent before Parent A", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- New Parent\n  - ignore\n- Parent A\n  - target revised\n    - child revised\n- Parent B\n",
        )
        .unwrap();
    });

    let history = block_history_at(&f.root, "pages/p.md", "", Some(vec![1, 0]), None).unwrap();
    let summaries: Vec<Option<&str>> = history
        .versions
        .iter()
        .map(|version| version.summary.as_deref())
        .collect();
    assert_eq!(
        summaries,
        [
            None,
            Some("insert parent before Parent A"),
            Some("create page")
        ]
    );

    let original = block_version_at(
        &f.root,
        "pages/p.md",
        "",
        Some(vec![1, 0]),
        Some(&created.to_string()),
    )
    .unwrap();
    assert!(original.exists);
    assert!(original.text.contains("- target\n\t- child"));
    assert!(!original.text.contains("- Parent A"));
    assert!(!original.text.contains("- New Parent"));
}

#[test]
fn block_history_tracks_idless_block_across_merge_parents() {
    let f = Fixture::repo();
    let base = f.commit("base", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- target base\n- gamma\n",
        )
        .unwrap();
    });
    let side = f.commit_from_parents("side edit", &[base], None, || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- target side\n- gamma\n",
        )
        .unwrap();
    });
    let main = f.commit("main edit", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- target main\n- gamma\n",
        )
        .unwrap();
    });
    let merge = f.commit_from_parents("merge side", &[main, side], Some("HEAD"), || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- target merged\n- gamma\n",
        )
        .unwrap();
    });
    let head = f
        .repo
        .as_ref()
        .unwrap()
        .head()
        .unwrap()
        .peel_to_commit()
        .unwrap()
        .id();
    assert_eq!(head, merge);

    let history = block_history_at(&f.root, "pages/p.md", "", Some(vec![1]), None).unwrap();
    let summaries: Vec<Option<&str>> = history
        .versions
        .iter()
        .map(|version| version.summary.as_deref())
        .collect();
    assert_eq!(history.versions.len(), 5, "summaries: {summaries:?}");
    for expected in ["merge side", "main edit", "side edit", "base"] {
        assert!(
            summaries.contains(&Some(expected)),
            "missing {expected}: {summaries:?}"
        );
    }

    for (rev, expected) in [
        (merge, "target merged"),
        (main, "target main"),
        (side, "target side"),
        (base, "target base"),
    ] {
        let version = history
            .versions
            .iter()
            .find(|version| version.rev.as_deref() == Some(rev.to_string().as_str()))
            .unwrap_or_else(|| panic!("missing rev {rev}"));
        assert!(version.exists);
        let content = block_version_at(
            &f.root,
            "pages/p.md",
            "",
            Some(vec![1]),
            Some(&rev.to_string()),
        )
        .unwrap();
        assert!(content.exists);
        assert!(
            content.text.contains(expected),
            "rev {rev}: expected {expected}, got {:?}",
            content.text
        );
    }
}

#[test]
fn block_history_tracks_shifted_idless_block_across_merge_branches() {
    let f = Fixture::repo();
    let base = f.commit("base", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- target base\n- gamma\n",
        )
        .unwrap();
    });
    let side = f.commit_from_parents("side shifted edit", &[base], None, || {
        fs::write(
            f.root.join("pages/p.md"),
            "- inserted\n- alpha\n- target side shifted\n- gamma\n",
        )
        .unwrap();
    });
    let main = f.commit("main edit", || {
        fs::write(
            f.root.join("pages/p.md"),
            "- alpha\n- target main\n- gamma\n",
        )
        .unwrap();
    });
    let merge = f.commit_from_parents("merge shifted side", &[main, side], Some("HEAD"), || {
        fs::write(
            f.root.join("pages/p.md"),
            "- inserted\n- alpha\n- target merged\n- gamma\n",
        )
        .unwrap();
    });

    let history = block_history_at(&f.root, "pages/p.md", "", Some(vec![2]), None).unwrap();
    let summaries: Vec<Option<&str>> = history
        .versions
        .iter()
        .map(|version| version.summary.as_deref())
        .collect();
    assert_eq!(history.versions.len(), 5, "summaries: {summaries:?}");
    for expected in [
        "merge shifted side",
        "main edit",
        "side shifted edit",
        "base",
    ] {
        assert!(
            summaries.contains(&Some(expected)),
            "missing {expected}: {summaries:?}"
        );
    }

    for (rev, expected) in [
        (merge, "target merged"),
        (main, "target main"),
        (side, "target side shifted"),
        (base, "target base"),
    ] {
        let content = block_version_at(
            &f.root,
            "pages/p.md",
            "",
            Some(vec![2]),
            Some(&rev.to_string()),
        )
        .unwrap();
        assert!(content.exists, "rev {rev}");
        assert!(
            content.text.contains(expected),
            "rev {rev}: expected {expected}, got {:?}",
            content.text
        );
    }
}
