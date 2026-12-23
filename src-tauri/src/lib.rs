mod conflict;
mod git;
mod graph;
mod lfs;
#[cfg(target_os = "macos")]
mod menu;
mod patch;
mod settings;
mod watcher;

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, ipc::Response};

use git::{
    Branches, CommitDetails, ConflictFile, ConflictSide, DeleteBranchOutcome, Divergence, FetchOptions, FetchResult,
    GitResult, LogEntry, MergeMode, MergeOptions, MergeResult, MergeToolChoice, MergeToolResult, PatchAction,
    PickOptions, PickResult, PullOptions, PullResult, PushOptions, PushResult, RebaseOptions, RebaseResult, RepoInfo,
    ResetMode, ResetPreview, Stash, StashApplyResult, StashOptions, Status,
};
use lfs::{LfsInfo, LfsLock};
use settings::{CUSTOM_MERGE_TOOL, Settings, SettingsStore};
use watcher::WatchState;

/// Runs blocking git work off the async runtime so the UI never stalls.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> GitResult<T> + Send + 'static) -> GitResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_repo(app: AppHandle, watch: State<'_, WatchState>, path: String) -> GitResult<RepoInfo> {
    let info = blocking(move || git::open_repo(&PathBuf::from(path))).await?;
    let debouncer = watcher::watch(app, &info.root, &info.git_dir)?;
    // Several repositories can be open in tabs; reopening one replaces (and stops) its old watcher.
    watch
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .insert(info.root.clone(), debouncer);
    Ok(info)
}

/// Whether `path` is inside a repository, so Open… can offer to initialize other folders.
#[tauri::command]
async fn is_repository(path: String) -> GitResult<bool> {
    blocking(move || Ok(git::is_repository(&PathBuf::from(path)))).await
}

/// The branch name new repositories start with.
#[tauri::command]
async fn default_branch_name() -> GitResult<String> {
    blocking(|| Ok(git::default_branch_name())).await
}

/// Creates a repository; the frontend then opens it with `open_repo`.
#[tauri::command]
async fn init_repo(path: String, branch: String) -> GitResult<RepoInfo> {
    blocking(move || git::init_repo(&PathBuf::from(path), &branch)).await
}

/// Clones a repository; progress arrives as `git-progress` events whose `root` is `dest`.
/// The frontend then opens it with `open_repo`.
#[tauri::command]
async fn clone_repo(app: AppHandle, url: String, dest: String, branch: Option<String>) -> GitResult<RepoInfo> {
    blocking(move || {
        let mut progress = progress_emitter(app, dest.clone());
        git::clone_repo(&url, &PathBuf::from(&dest), branch.as_deref(), &mut progress)
    })
    .await
}

/// Stops watching a repository whose tab was closed.
#[tauri::command]
fn close_repo(watch: State<'_, WatchState>, root: String) -> GitResult<()> {
    watch.0.lock().map_err(|e| e.to_string())?.remove(&root);
    Ok(())
}

#[tauri::command]
async fn get_status(repo: String) -> GitResult<Status> {
    blocking(move || git::status(&PathBuf::from(repo))).await
}

#[tauri::command]
async fn get_log(repo: String, limit: Option<usize>) -> GitResult<Vec<LogEntry>> {
    blocking(move || git::log(&PathBuf::from(repo), limit.unwrap_or(10_000))).await
}

#[tauri::command]
async fn get_branches(repo: String) -> GitResult<Branches> {
    blocking(move || git::branches(&PathBuf::from(repo))).await
}

#[tauri::command]
async fn get_working_diff(repo: String, path: String, staged: bool, untracked: bool) -> GitResult<String> {
    blocking(move || git::working_diff(&PathBuf::from(repo), &path, staged, untracked)).await
}

#[tauri::command]
async fn get_commit_details(repo: String, sha: String) -> GitResult<CommitDetails> {
    blocking(move || git::commit_details(&PathBuf::from(repo), &sha)).await
}

#[tauri::command]
async fn get_commit_file_diff(repo: String, sha: String, path: String, orig_path: Option<String>) -> GitResult<String> {
    blocking(move || git::commit_file_diff(&PathBuf::from(repo), &sha, &path, orig_path.as_deref())).await
}

/// Largest file `get_file_at_revision` returns, to keep previews of huge assets from stalling the UI.
const MAX_PREVIEW_BYTES: u64 = 25 * 1024 * 1024;

/// Raw file contents at a revision, sent as binary (an ArrayBuffer in the frontend) rather than JSON.
#[tauri::command]
async fn get_file_at_revision(repo: String, rev: String, path: String) -> GitResult<Response> {
    let bytes = blocking(move || git::file_at_revision(&PathBuf::from(repo), &rev, &path, MAX_PREVIEW_BYTES)).await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
async fn stage(repo: String, paths: Vec<String>) -> GitResult<()> {
    blocking(move || git::stage(&PathBuf::from(repo), &paths)).await
}

#[tauri::command]
async fn stage_all(repo: String) -> GitResult<()> {
    blocking(move || git::stage_all(&PathBuf::from(repo))).await
}

#[tauri::command]
async fn unstage(repo: String, paths: Vec<String>) -> GitResult<()> {
    blocking(move || git::unstage(&PathBuf::from(repo), &paths)).await
}

#[tauri::command]
async fn unstage_all(repo: String) -> GitResult<()> {
    blocking(move || git::unstage_all(&PathBuf::from(repo))).await
}

#[tauri::command]
async fn discard(repo: String, tracked: Vec<String>, untracked: Vec<String>) -> GitResult<()> {
    blocking(move || git::discard(&PathBuf::from(repo), &tracked, &untracked)).await
}

/// Resolves conflicted files by taking one side completely, and stages them.
#[tauri::command]
async fn resolve_conflicts(repo: String, paths: Vec<String>, side: ConflictSide) -> GitResult<()> {
    blocking(move || git::resolve_conflicts(&PathBuf::from(repo), &paths, side)).await
}

/// The merge tool configured in git (`merge.guitool`, else `merge.tool`), if any.
#[tauri::command]
async fn get_merge_tool(repo: String, store: State<'_, SettingsStore>) -> GitResult<Option<String>> {
    let choice = merge_tool_choice(&store.get());
    blocking(move || git::merge_tool(&PathBuf::from(repo), &choice)).await
}

/// Opens a conflicted file in the configured merge tool and waits until the tool is closed.
#[tauri::command]
async fn open_merge_tool(repo: String, path: String, store: State<'_, SettingsStore>) -> GitResult<MergeToolResult> {
    let choice = merge_tool_choice(&store.get());
    blocking(move || git::open_merge_tool(&PathBuf::from(repo), &path, &choice)).await
}

/// The merge tool chosen in the settings; without one, the tool configured in git.
fn merge_tool_choice(settings: &Settings) -> MergeToolChoice {
    match (settings.merge_tool.as_deref(), settings.merge_tool_command.as_deref()) {
        (Some(CUSTOM_MERGE_TOOL), Some(cmd)) => MergeToolChoice::Command(cmd.to_string()),
        (Some(CUSTOM_MERGE_TOOL), None) | (None, _) => MergeToolChoice::Git,
        (Some(name), _) => MergeToolChoice::Named {
            name: name.to_string(),
            path: settings.merge_tool_path.clone(),
        },
    }
}

/// A conflicted text file split into what needs no decision and its conflicts, for the conflict editor.
#[tauri::command]
async fn get_conflict_file(repo: String, path: String) -> GitResult<ConflictFile> {
    blocking(move || git::conflict_file(&PathBuf::from(repo), &path)).await
}

/// Saves the resolved text of a conflicted file and stages it. Refused when the conflict
/// changed since `token` was handed out with it.
#[tauri::command]
async fn save_conflict_file(repo: String, path: String, token: String, content: String) -> GitResult<()> {
    blocking(move || git::save_conflict_file(&PathBuf::from(repo), &path, &token, &content)).await
}

#[tauri::command]
async fn apply_selection(
    repo: String,
    path: String,
    staged: bool,
    untracked: bool,
    action: PatchAction,
    selection: Vec<patch::HunkSelection>,
) -> GitResult<()> {
    blocking(move || git::apply_selection(&PathBuf::from(repo), &path, staged, untracked, action, &selection)).await
}

#[tauri::command]
async fn add_to_gitignore(repo: String, pattern: String) -> GitResult<()> {
    blocking(move || git::add_to_gitignore(&PathBuf::from(repo), &pattern)).await
}

#[tauri::command]
async fn commit(repo: String, message: String, amend: bool) -> GitResult<()> {
    blocking(move || git::commit(&PathBuf::from(repo), &message, amend)).await
}

#[tauri::command]
async fn add_remote(repo: String, name: String, url: String) -> GitResult<()> {
    blocking(move || git::add_remote(&PathBuf::from(repo), &name, &url)).await
}

#[tauri::command]
async fn rename_remote(repo: String, name: String, new_name: String) -> GitResult<()> {
    blocking(move || git::rename_remote(&PathBuf::from(repo), &name, &new_name)).await
}

#[tauri::command]
async fn set_remote_url(repo: String, name: String, url: String) -> GitResult<()> {
    blocking(move || git::set_remote_url(&PathBuf::from(repo), &name, &url)).await
}

#[tauri::command]
async fn remove_remote(repo: String, name: String) -> GitResult<()> {
    blocking(move || git::remove_remote(&PathBuf::from(repo), &name)).await
}

/// Switching branches reports progress as `git-progress` events, e.g. files Git LFS downloads.
#[tauri::command]
async fn checkout_branch(app: AppHandle, repo: String, branch: String) -> GitResult<()> {
    blocking(move || git::checkout(&PathBuf::from(&repo), &branch, &mut progress_emitter(app, repo.clone()))).await
}

#[tauri::command]
async fn checkout_remote_branch(app: AppHandle, repo: String, branch: String) -> GitResult<()> {
    blocking(move || git::checkout_remote(&PathBuf::from(&repo), &branch, &mut progress_emitter(app, repo.clone())))
        .await
}

#[tauri::command]
async fn checkout_commit(app: AppHandle, repo: String, sha: String) -> GitResult<()> {
    blocking(move || git::checkout_commit(&PathBuf::from(&repo), &sha, &mut progress_emitter(app, repo.clone()))).await
}

#[tauri::command]
async fn create_branch(
    app: AppHandle,
    repo: String,
    name: String,
    start: Option<String>,
    checkout: Option<bool>,
) -> GitResult<()> {
    blocking(move || {
        let mut progress = progress_emitter(app, repo.clone());
        git::create_branch(
            &PathBuf::from(&repo),
            &name,
            start.as_deref(),
            checkout.unwrap_or(true),
            &mut progress,
        )
    })
    .await
}

/// Whether the repository uses Git LFS, the patterns it stores there, and whether Git LFS is
/// installed and set up.
#[tauri::command]
async fn get_lfs_info(repo: String) -> GitResult<LfsInfo> {
    blocking(move || lfs::info(&PathBuf::from(repo))).await
}

#[tauri::command]
async fn lfs_track(repo: String, pattern: String, lockable: bool) -> GitResult<()> {
    blocking(move || lfs::track(&PathBuf::from(repo), &pattern, lockable)).await
}

#[tauri::command]
async fn lfs_untrack(repo: String, pattern: String, source: String) -> GitResult<()> {
    blocking(move || lfs::untrack(&PathBuf::from(repo), &pattern, &source)).await
}

/// Runs `git lfs install` and gets the files stored in Git LFS; progress arrives as `git-progress`.
#[tauri::command]
async fn lfs_set_up(app: AppHandle, repo: String) -> GitResult<()> {
    blocking(move || lfs::set_up_lfs(&PathBuf::from(&repo), &mut progress_emitter(app, repo.clone()))).await
}

#[tauri::command]
async fn get_lfs_locks(repo: String) -> GitResult<Vec<LfsLock>> {
    blocking(move || lfs::locks(&PathBuf::from(repo))).await
}

#[tauri::command]
async fn lfs_lock(repo: String, path: String) -> GitResult<LfsLock> {
    blocking(move || lfs::lock(&PathBuf::from(repo), &path)).await
}

#[tauri::command]
async fn lfs_unlock(repo: String, path: String, force: bool) -> GitResult<()> {
    blocking(move || lfs::unlock(&PathBuf::from(repo), &path, force)).await
}

/// A progress line of a running fetch, pull, push, rebase, merge or checkout, e.g. "Receiving objects:  45% (450/1000)".
#[derive(Serialize, Clone)]
struct GitProgress {
    /// The repository root, as passed to the command, so only its tab shows the progress.
    root: String,
    text: String,
}

/// Emits git's progress output as `git-progress` events for the repository's tab.
fn progress_emitter(app: AppHandle, root: String) -> impl FnMut(&str) {
    move |text: &str| {
        let _ = app.emit(
            "git-progress",
            GitProgress {
                root: root.clone(),
                text: text.to_string(),
            },
        );
    }
}

#[tauri::command]
async fn fetch(
    app: AppHandle,
    repo: String,
    remote: Option<String>,
    prune: bool,
    tags: bool,
    background: bool,
) -> GitResult<FetchResult> {
    blocking(move || {
        let opts = FetchOptions {
            remote,
            prune,
            tags,
            background,
        };
        let path = PathBuf::from(&repo);
        if background {
            // Nobody watches an automatic fetch, so its progress isn't sent.
            git::fetch(&path, &opts, &mut |_| {})
        } else {
            git::fetch(&path, &opts, &mut progress_emitter(app, repo))
        }
    })
    .await
}

#[tauri::command]
async fn pull(
    app: AppHandle,
    repo: String,
    remote: String,
    branch: String,
    rebase: bool,
    autostash: bool,
) -> GitResult<PullResult> {
    blocking(move || {
        let opts = PullOptions {
            remote,
            branch,
            rebase,
            autostash,
        };
        git::pull(&PathBuf::from(&repo), &opts, &mut progress_emitter(app, repo.clone()))
    })
    .await
}

// Flat arguments, like fetch and pull, so the frontend passes its options object spread out.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn push(
    app: AppHandle,
    repo: String,
    branch: String,
    remote: String,
    remote_branch: String,
    set_upstream: bool,
    tags: bool,
    force: bool,
) -> GitResult<PushResult> {
    blocking(move || {
        let opts = PushOptions {
            branch,
            remote,
            remote_branch,
            set_upstream,
            tags,
            force,
        };
        git::push(&PathBuf::from(&repo), &opts, &mut progress_emitter(app, repo.clone()))
    })
    .await
}

#[tauri::command]
async fn get_stashes(repo: String) -> GitResult<Vec<Stash>> {
    blocking(move || git::stashes(&PathBuf::from(repo))).await
}

#[tauri::command]
async fn stash(repo: String, options: StashOptions) -> GitResult<Stash> {
    blocking(move || git::stash_push(&PathBuf::from(repo), &options)).await
}

#[tauri::command]
async fn apply_stash(repo: String, sha: String, pop: bool) -> GitResult<StashApplyResult> {
    blocking(move || git::stash_apply(&PathBuf::from(repo), &sha, pop)).await
}

#[tauri::command]
async fn drop_stash(repo: String, sha: String) -> GitResult<()> {
    blocking(move || git::stash_drop(&PathBuf::from(repo), &sha)).await
}

/// Progress of deleting the remote branch arrives as `git-progress` events.
/// Deletes a branch on its remote; progress arrives as `git-progress` events.
#[tauri::command]
async fn delete_remote_branch(app: AppHandle, repo: String, remote: String, branch: String) -> GitResult<()> {
    blocking(move || {
        let mut progress = progress_emitter(app, repo.clone());
        git::delete_remote_branch(&PathBuf::from(&repo), &remote, &branch, &mut progress)
    })
    .await
}

#[tauri::command]
async fn delete_branch(
    app: AppHandle,
    repo: String,
    name: String,
    force: bool,
    delete_remote: bool,
) -> GitResult<DeleteBranchOutcome> {
    blocking(move || {
        let path = PathBuf::from(&repo);
        git::delete_branch(&path, &name, force, delete_remote, &mut progress_emitter(app, repo))
    })
    .await
}

#[tauri::command]
async fn get_divergence(repo: String, base: String) -> GitResult<Divergence> {
    blocking(move || git::divergence(&PathBuf::from(repo), &base)).await
}

#[tauri::command]
async fn rebase(app: AppHandle, repo: String, onto: String, autostash: bool) -> GitResult<RebaseResult> {
    blocking(move || {
        let opts = RebaseOptions { onto, autostash };
        git::rebase(&PathBuf::from(&repo), &opts, &mut progress_emitter(app, repo.clone()))
    })
    .await
}

#[tauri::command]
async fn merge(
    app: AppHandle,
    repo: String,
    source: String,
    mode: MergeMode,
    autostash: bool,
) -> GitResult<MergeResult> {
    blocking(move || {
        let opts = MergeOptions {
            source,
            mode,
            autostash,
        };
        git::merge(&PathBuf::from(&repo), &opts, &mut progress_emitter(app, repo.clone()))
    })
    .await
}

#[tauri::command]
async fn cherry_pick(repo: String, commit: String, no_commit: bool, mainline: Option<u32>) -> GitResult<PickResult> {
    blocking(move || {
        let opts = PickOptions {
            commit,
            no_commit,
            mainline,
        };
        git::cherry_pick(&PathBuf::from(repo), &opts)
    })
    .await
}

#[tauri::command]
async fn revert(repo: String, commit: String, no_commit: bool, mainline: Option<u32>) -> GitResult<PickResult> {
    blocking(move || {
        let opts = PickOptions {
            commit,
            no_commit,
            mainline,
        };
        git::revert(&PathBuf::from(repo), &opts)
    })
    .await
}

#[tauri::command]
async fn get_reset_preview(repo: String, target: String) -> GitResult<ResetPreview> {
    blocking(move || git::reset_preview(&PathBuf::from(repo), &target)).await
}

#[tauri::command]
async fn reset(repo: String, target: String, mode: ResetMode) -> GitResult<String> {
    blocking(move || git::reset(&PathBuf::from(repo), &target, mode)).await
}

#[tauri::command]
async fn create_tag(repo: String, name: String, commit: String, message: Option<String>) -> GitResult<()> {
    blocking(move || git::create_tag(&PathBuf::from(repo), &name, &commit, message.as_deref())).await
}

#[tauri::command]
async fn delete_tag(repo: String, name: String) -> GitResult<()> {
    blocking(move || git::delete_tag(&PathBuf::from(repo), &name)).await
}

#[tauri::command]
async fn push_tag(app: AppHandle, repo: String, remote: String, name: String) -> GitResult<()> {
    blocking(move || {
        git::push_tag(
            &PathBuf::from(&repo),
            &remote,
            &name,
            &mut progress_emitter(app, repo.clone()),
        )
    })
    .await
}

#[tauri::command]
async fn delete_remote_tag(app: AppHandle, repo: String, remote: String, name: String) -> GitResult<()> {
    blocking(move || {
        git::delete_remote_tag(
            &PathBuf::from(&repo),
            &remote,
            &name,
            &mut progress_emitter(app, repo.clone()),
        )
    })
    .await
}

#[tauri::command]
async fn rename_branch(
    app: AppHandle,
    repo: String,
    name: String,
    new_name: String,
    rename_remote: bool,
) -> GitResult<()> {
    blocking(move || {
        git::rename_branch(
            &PathBuf::from(&repo),
            &name,
            &new_name,
            rename_remote,
            &mut progress_emitter(app, repo.clone()),
        )
    })
    .await
}

#[tauri::command]
async fn set_upstream(repo: String, branch: String, upstream: Option<String>) -> GitResult<()> {
    blocking(move || git::set_upstream(&PathBuf::from(repo), &branch, upstream.as_deref())).await
}

#[tauri::command]
async fn abort_operation(repo: String) -> GitResult<()> {
    blocking(move || git::abort_operation(&PathBuf::from(repo))).await
}

#[tauri::command]
async fn continue_operation(repo: String) -> GitResult<()> {
    blocking(move || git::continue_operation(&PathBuf::from(repo))).await
}

#[tauri::command]
async fn skip_operation(repo: String) -> GitResult<()> {
    blocking(move || git::skip_operation(&PathBuf::from(repo))).await
}

#[tauri::command]
fn get_settings(store: State<'_, SettingsStore>) -> Settings {
    store.get()
}

#[tauri::command]
fn set_settings(store: State<'_, SettingsStore>, settings: Settings) -> Result<Settings, String> {
    store.update(settings)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Elsewhere there is no app menu; the toolbar's settings button and Ctrl+, open the settings.
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build).on_menu_event(menu::on_event);
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(WatchState::default())
        .setup(|app| {
            let path = app.path().app_config_dir()?.join("settings.json");
            app.manage(SettingsStore::load(path, app.path().home_dir().ok()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_repo,
            close_repo,
            is_repository,
            default_branch_name,
            init_repo,
            clone_repo,
            get_status,
            get_log,
            get_branches,
            get_working_diff,
            get_commit_details,
            get_commit_file_diff,
            get_file_at_revision,
            stage,
            stage_all,
            unstage,
            unstage_all,
            discard,
            resolve_conflicts,
            get_merge_tool,
            open_merge_tool,
            get_conflict_file,
            save_conflict_file,
            add_to_gitignore,
            apply_selection,
            commit,
            checkout_branch,
            checkout_remote_branch,
            checkout_commit,
            create_branch,
            get_lfs_info,
            lfs_track,
            lfs_untrack,
            lfs_set_up,
            get_lfs_locks,
            lfs_lock,
            lfs_unlock,
            delete_branch,
            delete_remote_branch,
            get_stashes,
            stash,
            apply_stash,
            drop_stash,
            add_remote,
            rename_remote,
            set_remote_url,
            remove_remote,
            fetch,
            pull,
            push,
            get_divergence,
            rebase,
            merge,
            cherry_pick,
            revert,
            get_reset_preview,
            reset,
            create_tag,
            delete_tag,
            push_tag,
            delete_remote_tag,
            rename_branch,
            set_upstream,
            abort_operation,
            continue_operation,
            skip_operation,
            get_settings,
            set_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
