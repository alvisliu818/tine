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
        let parent = repo
            .head()
            .ok()
            .and_then(|head| head.peel_to_commit().ok());
        let parents: Vec<&git2::Commit> = parent.iter().collect();
        repo.commit(Some("HEAD"), &signature, &signature, message, &tree, &parents)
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
    assert_eq!(edit_version.rev.as_deref(), Some(edited.to_string().as_str()));
    assert_eq!(edit_version.short_rev.as_deref(), Some(&edited.to_string()[..7]));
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
    f.commit("three", || fs::write(f.root.join("pages/p.md"), "3").unwrap());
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
        .commit(Some("HEAD"), &signature, &signature, "add nested page", &tree, &[])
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