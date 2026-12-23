//! Git LFS: whether it is installed and set up, the patterns a repository stores in it, and file
//! locks. Like the rest of grit, this runs the installed `git lfs` rather than talking to the
//! LFS server itself, so its configuration, credentials and transfer agents keep working.

use std::collections::HashSet;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::git::{self, GitResult};

/// What a `.gitattributes` file stores in Git LFS.
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LfsPattern {
    /// As written in the file, relative to its folder, e.g. "*.psd".
    pub pattern: String,
    /// The `.gitattributes` file, relative to the repository root, e.g. "assets/.gitattributes".
    pub source: String,
    /// Files matching it must be locked before they are edited, and are read-only until then.
    pub lockable: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LfsInfo {
    /// The installed Git LFS version, e.g. "3.4.0"; None when it isn't installed.
    pub version: Option<String>,
    /// Git LFS's filters are configured (`git lfs install` ran). Without them, files stored in
    /// Git LFS are checked out as pointer files and new ones aren't stored in it.
    pub set_up: bool,
    /// The patterns the repository stores in Git LFS; empty when it doesn't use Git LFS.
    pub patterns: Vec<LfsPattern>,
}

/// Whether the repository uses Git LFS, and whether Git LFS is ready to handle it.
pub fn info(repo: &Path) -> GitResult<LfsInfo> {
    Ok(LfsInfo {
        version: version(repo),
        set_up: set_up(repo),
        patterns: patterns(repo)?,
    })
}

/// The installed Git LFS version, from "git-lfs/3.4.0 (GitHub; darwin arm64; go 1.21.1)".
fn version(repo: &Path) -> Option<String> {
    let out = git::run(repo, &["lfs", "version"]).ok()?;
    let version = out.split_whitespace().next()?.strip_prefix("git-lfs/")?;
    Some(version.to_string())
}

fn set_up(repo: &Path) -> bool {
    git::run_with(
        repo,
        &["config", "--get-regexp", r"^filter\.lfs\.(process|smudge)$"],
        None,
        &[0, 1],
    )
    .is_ok_and(|out| !out.trim().is_empty())
}

fn require_lfs(repo: &Path) -> GitResult<()> {
    match version(repo) {
        Some(_) => Ok(()),
        None => Err("Git LFS isn't installed. Install it from https://git-lfs.com and run git lfs install.".into()),
    }
}

/// The patterns stored in Git LFS by the `.gitattributes` files of the working tree (committed
/// or not, but not ignored ones). Read without Git LFS, so that a repository using it is
/// recognized even when it isn't installed.
fn patterns(repo: &Path) -> GitResult<Vec<LfsPattern>> {
    let out = git::run(
        repo,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            ".gitattributes",
            ":(glob)**/.gitattributes",
        ],
    )?;
    let mut sources: Vec<&str> = out
        .split('\0')
        .filter(|p| !p.is_empty())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    // The root's file first, then by folder.
    sources.sort_by_key(|s| (s.contains('/'), *s));
    let mut patterns = Vec::new();
    for source in sources {
        // A deleted file is still listed until the deletion is staged.
        let Ok(bytes) = std::fs::read(repo.join(source)) else {
            continue;
        };
        for (pattern, lockable) in parse_attributes(&String::from_utf8_lossy(&bytes)) {
            patterns.push(LfsPattern {
                pattern,
                source: source.to_string(),
                lockable,
            });
        }
    }
    Ok(patterns)
}

/// The patterns of a `.gitattributes` file whose files are stored in Git LFS (`filter=lfs`), and
/// whether they are lockable.
fn parse_attributes(content: &str) -> Vec<(String, bool)> {
    let mut found = Vec::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((pattern, attrs)) = split_pattern(line) else {
            continue;
        };
        let attrs: Vec<&str> = attrs.split_whitespace().collect();
        if attrs.contains(&"filter=lfs") {
            found.push((pattern, attrs.contains(&"lockable")));
        }
    }
    found
}

/// Splits a line into its pattern, which may be quoted as in C, and its attributes.
fn split_pattern(line: &str) -> Option<(String, &str)> {
    let Some(quoted) = line.strip_prefix('"') else {
        let end = line.find(char::is_whitespace).unwrap_or(line.len());
        return Some((line[..end].to_string(), &line[end..]));
    };
    let mut pattern = String::new();
    let mut chars = quoted.char_indices();
    while let Some((i, c)) = chars.next() {
        match c {
            '"' => return Some((pattern, &quoted[i + 1..])),
            '\\' => match chars.next()?.1 {
                't' => pattern.push('\t'),
                'n' => pattern.push('\n'),
                other => pattern.push(other),
            },
            c => pattern.push(c),
        }
    }
    None
}

/// Rejects patterns git or Git LFS would misread: empty, several lines, or an option.
fn check_pattern(pattern: &str) -> GitResult<&str> {
    let pattern = pattern.trim();
    if pattern.is_empty() {
        return Err("The pattern is empty".into());
    }
    if pattern.contains(['\n', '\r']) {
        return Err("The pattern must be a single line".into());
    }
    git::plain_arg(pattern, "pattern")
}

/// Stores the files matching `pattern` in Git LFS (`git lfs track`), which adds it to the
/// `.gitattributes` in the repository root. `lockable` files must be locked to be edited.
/// Files already committed are stored in Git LFS from their next commit on.
pub fn track(repo: &Path, pattern: &str, lockable: bool) -> GitResult<()> {
    require_lfs(repo)?;
    let pattern = check_pattern(pattern)?;
    let mut args = vec!["lfs", "track"];
    if lockable {
        args.push("--lockable");
    }
    args.push(pattern);
    git::run(repo, &args).map(drop)
}

/// Stops storing the files matching `pattern` in Git LFS (`git lfs untrack`), removing it from
/// `source`, the `.gitattributes` file that lists it. Files already in Git LFS stay there until
/// they are committed again.
pub fn untrack(repo: &Path, pattern: &str, source: &str) -> GitResult<()> {
    require_lfs(repo)?;
    let pattern = check_pattern(pattern)?;
    // `git lfs untrack` edits the .gitattributes of the folder it runs in.
    let dir = Path::new(source).parent().unwrap_or(Path::new(""));
    if dir.components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
        return Err(format!("{source} is not inside the repository"));
    }
    git::run(&repo.join(dir), &["lfs", "untrack", pattern]).map(drop)
}

/// Sets Git LFS up for the user (`git lfs install`, which configures its filters and adds its
/// hooks to the repository) and replaces the pointer files that were checked out without it by
/// the files: downloaded from the default remote, or only from what is already here without one.
pub fn set_up_lfs(repo: &Path, on_progress: &mut dyn FnMut(&str)) -> GitResult<()> {
    require_lfs(repo)?;
    git::run(repo, &["lfs", "install"])?;
    let has_remote = !git::run(repo, &["remote"])?.trim().is_empty();
    let args: &[&str] = if has_remote {
        &["lfs", "pull"]
    } else {
        &["lfs", "checkout"]
    };
    let out = git::exec_streaming(repo, args, &[], on_progress)?;
    if out.code == 0 {
        Ok(())
    } else {
        Err(git::error_text(
            &out.stderr,
            "Downloading the files from Git LFS failed",
        ))
    }
}

/// A file locked through Git LFS, so that nobody else pushes changes to it.
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LfsLock {
    pub id: String,
    /// Relative to the repository root.
    pub path: String,
    /// Who locked it, as the LFS server names them.
    pub owner: Option<String>,
    /// When it was locked, e.g. "2024-01-02T03:04:05Z".
    pub locked_at: String,
    /// Locked by the user; others' locks can only be removed by force.
    pub ours: bool,
}

/// A lock as `git lfs locks --json` and `git lfs lock --json` describe it.
#[derive(Deserialize)]
struct RawLock {
    id: String,
    path: String,
    owner: Option<RawOwner>,
    #[serde(default)]
    locked_at: String,
}

#[derive(Deserialize)]
struct RawOwner {
    name: String,
}

/// `git lfs locks --verify --json`, which tells the user's locks from others'.
#[derive(Deserialize)]
struct VerifiedLocks {
    #[serde(default)]
    ours: Vec<RawLock>,
    #[serde(default)]
    theirs: Vec<RawLock>,
}

impl RawLock {
    fn into_lock(self, ours: bool) -> LfsLock {
        LfsLock {
            id: self.id,
            path: self.path,
            owner: self.owner.map(|o| o.name),
            locked_at: self.locked_at,
            ours,
        }
    }
}

/// The files locked on the LFS server of the default remote. Never prompts for credentials, as
/// it runs in the background; credential helpers still work.
pub fn locks(repo: &Path) -> GitResult<Vec<LfsLock>> {
    require_lfs(repo)?;
    let env = git::network_env(repo, true);
    // Not every server can tell whose locks are whose; then the locks made here are the user's.
    let mut locks = match git::exec_with_env(repo, &["lfs", "locks", "--verify", "--json"], &env) {
        Ok(out) => parse_verified_locks(&out)?,
        Err(_) => {
            let all = git::exec_with_env(repo, &["lfs", "locks", "--json"], &env)?;
            let local = git::exec_with_env(repo, &["lfs", "locks", "--local", "--json"], &env).unwrap_or_default();
            parse_locks(&all, &local)?
        }
    };
    locks.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(locks)
}

fn parse_verified_locks(out: &str) -> GitResult<Vec<LfsLock>> {
    let parsed: VerifiedLocks =
        serde_json::from_str(out.trim()).map_err(|e| format!("Unexpected git lfs locks output: {e}"))?;
    let ours = parsed.ours.into_iter().map(|l| l.into_lock(true));
    let theirs = parsed.theirs.into_iter().map(|l| l.into_lock(false));
    Ok(ours.chain(theirs).collect())
}

/// Locks from `git lfs locks --json`, ours being those in `local` (`--local`, the locks made here).
fn parse_locks(all: &str, local: &str) -> GitResult<Vec<LfsLock>> {
    let parse = |out: &str| -> GitResult<Vec<RawLock>> {
        if out.trim().is_empty() {
            return Ok(Vec::new());
        }
        serde_json::from_str(out.trim()).map_err(|e| format!("Unexpected git lfs locks output: {e}"))
    };
    let local: HashSet<String> = parse(local)?.into_iter().map(|l| l.id).collect();
    Ok(parse(all)?
        .into_iter()
        .map(|l| {
            let ours = local.contains(&l.id);
            l.into_lock(ours)
        })
        .collect())
}

/// A path as an argument Git LFS can't take for an option.
fn path_arg(path: &str) -> GitResult<String> {
    if path.is_empty() {
        return Err("No file was given".into());
    }
    Ok(if path.starts_with('-') {
        format!("./{path}")
    } else {
        path.to_string()
    })
}

/// Locks a file, so that only the user can push changes to it.
pub fn lock(repo: &Path, path: &str) -> GitResult<LfsLock> {
    require_lfs(repo)?;
    let out = git::run(repo, &["lfs", "lock", "--json", &path_arg(path)?])?;
    let raw: RawLock = serde_json::from_str(out.trim()).map_err(|e| format!("Unexpected git lfs lock output: {e}"))?;
    Ok(raw.into_lock(true))
}

/// Unlocks a file. Someone else's lock, or one of a file with uncommitted changes, is only
/// removed with `force`.
pub fn unlock(repo: &Path, path: &str, force: bool) -> GitResult<()> {
    require_lfs(repo)?;
    let path = path_arg(path)?;
    let mut args = vec!["lfs", "unlock", "--json"];
    if force {
        args.push("--force");
    }
    args.push(&path);
    git::run(repo, &args).map(drop)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    struct TestRepo {
        dir: PathBuf,
    }

    impl TestRepo {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("grit-lfs-test-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let repo = TestRepo { dir };
            repo.git(&["init", "-q", "-b", "main"]);
            repo
        }

        fn git(&self, args: &[&str]) -> String {
            git::run(&self.dir, args).unwrap_or_else(|e| panic!("git {}: {e}", args.join(" ")))
        }

        fn write(&self, path: &str, content: &str) {
            let full = self.dir.join(path);
            std::fs::create_dir_all(full.parent().unwrap()).unwrap();
            std::fs::write(full, content).unwrap();
        }

        fn read(&self, path: &str) -> String {
            std::fs::read_to_string(self.dir.join(path)).unwrap_or_default()
        }

        /// Git LFS is installed on the machine; tests that run it are skipped without it.
        fn has_lfs(&self) -> bool {
            version(&self.dir).is_some()
        }
    }

    impl Drop for TestRepo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn parses_lfs_patterns_of_gitattributes() {
        let content = "# comment\n\
            *.psd filter=lfs diff=lfs merge=lfs -text\n\
            *.txt text eol=lf\n\
            \n\
            *.bin filter=lfs diff=lfs merge=lfs -text lockable\r\n\
            \"with \\\"quote\\\".dat\" filter=lfs -text\n\
            *.png -filter\n\
            my[[:space:]]file.zip filter=lfs\n";
        assert_eq!(
            parse_attributes(content),
            vec![
                ("*.psd".to_string(), false),
                ("*.bin".to_string(), true),
                ("with \"quote\".dat".to_string(), false),
                ("my[[:space:]]file.zip".to_string(), false),
            ]
        );
        assert!(parse_attributes("\"unterminated filter=lfs\n").is_empty());
    }

    #[test]
    fn finds_the_patterns_of_every_gitattributes_file() {
        let repo = TestRepo::new("patterns");
        assert!(patterns(&repo.dir).unwrap().is_empty());
        repo.write(
            ".gitattributes",
            "*.psd filter=lfs diff=lfs merge=lfs -text\n*.md text\n",
        );
        repo.write(
            "art/.gitattributes",
            "*.blend filter=lfs diff=lfs merge=lfs -text lockable\n",
        );
        // Ignored files aren't the repository's.
        repo.write(".gitignore", "build/\n");
        repo.write("build/.gitattributes", "*.o filter=lfs\n");
        let found = patterns(&repo.dir).unwrap();
        assert_eq!(
            found,
            vec![
                LfsPattern {
                    pattern: "*.psd".into(),
                    source: ".gitattributes".into(),
                    lockable: false
                },
                LfsPattern {
                    pattern: "*.blend".into(),
                    source: "art/.gitattributes".into(),
                    lockable: true
                },
            ]
        );
        let info = info(&repo.dir).unwrap();
        assert_eq!(info.patterns, found);
    }

    #[test]
    fn tracks_and_untracks_patterns() {
        let repo = TestRepo::new("track");
        if !repo.has_lfs() {
            eprintln!("Git LFS isn't installed; skipped");
            return;
        }
        track(&repo.dir, "*.psd", false).unwrap();
        track(&repo.dir, "*.blend", true).unwrap();
        let attrs = repo.read(".gitattributes");
        assert!(attrs.contains("*.psd filter=lfs"), "{attrs}");
        assert!(
            attrs
                .lines()
                .any(|l| l.starts_with("*.blend") && l.contains("lockable")),
            "{attrs}"
        );
        assert!(track(&repo.dir, "--version", false).is_err());
        assert!(track(&repo.dir, "  ", false).is_err());
        assert!(track(&repo.dir, "a\nb", false).is_err());

        // Patterns of nested .gitattributes files are removed from those.
        repo.write("art/.gitattributes", "*.tga filter=lfs diff=lfs merge=lfs -text\n");
        untrack(&repo.dir, "*.tga", "art/.gitattributes").unwrap();
        assert!(!repo.read("art/.gitattributes").contains("*.tga"));
        untrack(&repo.dir, "*.psd", ".gitattributes").unwrap();
        let attrs = repo.read(".gitattributes");
        assert!(!attrs.contains("*.psd"), "{attrs}");
        assert!(attrs.contains("*.blend"), "{attrs}");
        assert!(untrack(&repo.dir, "*.blend", "../.gitattributes").is_err());
    }

    #[test]
    fn parses_locks() {
        let verified = r#"{"ours":[{"id":"1","path":"b.psd","owner":{"name":"me"},"locked_at":"2024-01-02T03:04:05Z"}],
            "theirs":[{"id":"2","path":"a.psd","owner":{"name":"Ada"},"locked_at":"2024-01-01T00:00:00Z"}]}"#;
        let locks = parse_verified_locks(verified).unwrap();
        assert_eq!(locks.len(), 2);
        assert_eq!(
            locks[1],
            LfsLock {
                id: "2".into(),
                path: "a.psd".into(),
                owner: Some("Ada".into()),
                locked_at: "2024-01-01T00:00:00Z".into(),
                ours: false
            }
        );
        assert!(locks[0].ours);
        assert!(parse_verified_locks(r#"{"ours":[],"theirs":[]}"#).unwrap().is_empty());

        let all = r#"[{"id":"1","path":"a.psd","owner":{"name":"Ada"},"locked_at":"x"},{"id":"7","path":"b.psd","locked_at":"y"}]"#;
        let local = r#"[{"id":"7","path":"b.psd","owner":{"name":"me"},"locked_at":"y"}]"#;
        let locks = parse_locks(all, local).unwrap();
        assert_eq!(
            locks
                .iter()
                .map(|l| (l.path.as_str(), l.ours, l.owner.clone()))
                .collect::<Vec<_>>(),
            vec![("a.psd", false, Some("Ada".into())), ("b.psd", true, None)]
        );
        assert!(parse_locks("", "").unwrap().is_empty());
        assert!(parse_locks("not json", "").is_err());
    }

    /// Files that Git LFS downloads while switching branches are reported as progress. Uses
    /// Git LFS's transfer agent for local remotes, so no LFS server is needed.
    #[test]
    fn checkout_reports_git_lfs_downloads() {
        let origin = TestRepo::new("progress-origin");
        if !origin.has_lfs() {
            eprintln!("Git LFS isn't installed; skipped");
            return;
        }
        let filters = [
            ("filter.lfs.process", "git-lfs filter-process"),
            ("filter.lfs.smudge", "git-lfs smudge -- %f"),
            ("filter.lfs.clean", "git-lfs clean -- %f"),
            ("filter.lfs.required", "true"),
        ];
        for (key, value) in filters {
            origin.git(&["config", key, value]);
        }
        for (key, value) in [
            ("user.name", "Test"),
            ("user.email", "test@example.com"),
            ("commit.gpgsign", "false"),
        ] {
            origin.git(&["config", key, value]);
        }
        origin.write("readme.md", "hi\n");
        origin.git(&["add", "."]);
        origin.git(&["commit", "-q", "-m", "init"]);
        origin.git(&["switch", "-q", "-c", "assets"]);
        origin.write(".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n");
        origin.write("big.bin", &"0123456789".repeat(1000));
        origin.git(&["add", "."]);
        origin.git(&["commit", "-q", "-m", "assets"]);
        origin.git(&["switch", "-q", "main"]);

        let bare = TestRepo::new("progress-bare");
        std::fs::remove_dir_all(&bare.dir).unwrap();
        std::fs::create_dir_all(&bare.dir).unwrap();
        bare.git(&["init", "-q", "--bare"]);
        // "file:///C:/…" on Windows.
        let path = bare.dir.to_string_lossy().replace('\\', "/");
        let url = format!("file://{}{path}", if path.starts_with('/') { "" } else { "/" });
        origin.git(&["push", "-q", "--no-verify", &url, "main", "assets"]);
        origin.git(&["lfs", "push", "--all", &url]);

        let clone = TestRepo::new("progress-clone");
        clone.git(&["remote", "add", "origin", &url]);
        for (key, value) in filters {
            clone.git(&["config", key, value]);
        }
        clone.git(&["fetch", "-q", "origin"]);
        clone.git(&["switch", "-q", "main"]);
        let mut lines = Vec::new();
        git::checkout_remote(&clone.dir, "origin/assets", &mut |l| lines.push(l.to_string())).unwrap();
        assert!(
            lines.iter().any(|l| l.starts_with("Downloading big.bin from Git LFS")),
            "{lines:?}"
        );
        assert_eq!(clone.read("big.bin"), "0123456789".repeat(1000));
    }

    #[test]
    fn paths_are_never_options() {
        assert_eq!(path_arg("a.psd").unwrap(), "a.psd");
        assert_eq!(path_arg("-rf.psd").unwrap(), "./-rf.psd");
        assert!(path_arg("").is_err());
    }
}
