import { invoke } from "@tauri-apps/api/core";

export interface RepoInfo {
  root: string;
  gitDir: string;
  name: string;
}

export interface FileChange {
  path: string;
  origPath: string | null;
  /** M, T, A, D, R, C, U (conflict) or ? (untracked) */
  status: string;
  /** For a conflicted file, what the two sides did to it. */
  conflict?: ConflictKind | null;
  /** Stored in Git LFS (its attributes name the `lfs` filter). */
  lfs?: boolean;
}

/** A pattern of a `.gitattributes` file whose files are stored in Git LFS. */
export interface LfsPattern {
  /** As written in the file, relative to its folder, e.g. "*.psd". */
  pattern: string;
  /** The `.gitattributes` file, relative to the repository root, e.g. "assets/.gitattributes". */
  source: string;
  /** Files matching it must be locked before they are edited, and are read-only until then. */
  lockable: boolean;
}

/** Whether a repository uses Git LFS, and whether Git LFS is ready to handle it. */
export interface LfsInfo {
  /** The installed Git LFS version; null when Git LFS isn't installed. */
  version: string | null;
  /** `git lfs install` ran; without it, files in Git LFS are checked out as pointer files. */
  setUp: boolean;
  /** The patterns stored in Git LFS; empty when the repository doesn't use it. */
  patterns: LfsPattern[];
}

/** A file locked through Git LFS, so that nobody else pushes changes to it. */
export interface LfsLock {
  id: string;
  /** Relative to the repository root. */
  path: string;
  /** Who locked it, as the LFS server names them. */
  owner: string | null;
  lockedAt: string;
  /** Locked by the user; others' locks can only be removed by force. */
  ours: boolean;
}

/** What the two sides of a conflict did to the file; "us" is the side of `ConflictSide` "ours". */
export type ConflictKind =
  | "both-modified"
  | "both-added"
  | "both-deleted"
  | "added-by-us"
  | "added-by-them"
  | "deleted-by-us"
  | "deleted-by-them";

/**
 * A side of a conflict. Ours is what was checked out when the operation started and theirs what is
 * brought in, except during a rebase: there ours is the branch being rebased onto and theirs the
 * commit being replayed.
 */
export type ConflictSide = "ours" | "theirs";

/** "squash" is a squash merge whose changes are staged (or conflict) and wait to be committed. */
export type OperationKind = "merge" | "rebase" | "cherry-pick" | "revert" | "squash";

/**
 * A merge, squash merge, rebase, cherry-pick or revert that stopped (usually on conflicts) and
 * waits for the user.
 */
export interface Operation {
  kind: OperationKind;
  /** The branch being rebased. */
  head: string | null;
  /** Rebase progress: the commit being applied (1-based) and the number of commits. */
  step: number | null;
  total: number | null;
  /** The prepared commit message of a merge or squash merge. */
  message: string | null;
  /**
   * The commit the other side of a conflict comes from: the one being merged, replayed by a rebase,
   * cherry-picked or reverted. Unknown for a squash merge.
   */
  commit?: string | null;
  /** The commit a rebase replays the branch onto. */
  onto?: string | null;
}

/** How a run of the merge tool ended. */
export interface MergeToolResult {
  /** "resolved": the tool saved a result, which git staged. "unresolved": it was closed without one. */
  outcome: "resolved" | "unresolved";
  /** The tool that ran. */
  tool: string;
  /** The copy of the conflicted file that git kept next to it (`<path>.orig`), if it did. */
  backup: string | null;
}

/** A part of a conflicted file: text that needs no decision, or a place both sides changed differently. */
export type ConflictSegment =
  | { kind: "common"; text: string }
  /** `base` is the text of the common ancestor; null when the sides have none (both added the file). */
  | { kind: "conflict"; ours: string; base: string | null; theirs: string };

/** A conflicted text file as the conflict editor shows it. */
export interface ConflictFile {
  /** Stands for what was loaded: saving is refused once the conflict or the working file changed. */
  token: string;
  /** The file from top to bottom, with plain line breaks. */
  segments: ConflictSegment[];
  /** Whether the working file still has conflict markers; without them it was already edited by hand. */
  markers: boolean;
}

export interface Status {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: FileChange[];
  unstaged: FileChange[];
  conflicted: FileChange[];
  operation: Operation | null;
  /** When the repository was last fetched (unix seconds), or null if never. */
  lastFetch: number | null;
}

export interface Segment {
  from: number;
  to: number;
  half: "top" | "bottom";
  color: number;
}

export interface GraphRow {
  col: number;
  color: number;
  width: number;
  segments: Segment[];
}

export interface RefLabel {
  name: string;
  kind: "head" | "local" | "remote" | "tag";
  current: boolean;
}

export interface LogEntry {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  time: number;
  subject: string;
  refs: RefLabel[];
  graph: GraphRow;
}

export interface CommitDetails {
  sha: string;
  parents: string[];
  author: string;
  authorEmail: string;
  authorTime: number;
  committer: string;
  committerEmail: string;
  committerTime: number;
  message: string;
  files: FileChange[];
}

export interface Branch {
  name: string;
  sha: string;
  current: boolean;
  upstream: string | null;
  track: string | null;
}

/**
 * "not-merged": nothing was deleted because the branch has unmerged commits; deleting it needs `force`.
 * With the remote branch, merged means into the current branch, as the upstream goes away too.
 */
export type DeleteBranchOutcome = "deleted" | "not-merged";

export interface Stash {
  /** Position in the stash list: 0 is the newest, `stash@{0}`. */
  index: number;
  /** The stash commit, which identifies it even when other stashes are added or deleted. */
  sha: string;
  /** The message given when stashing, or git's "WIP on main: abc1234 subject" without one. */
  message: string;
  /** The branch that was checked out when stashing; null for a detached HEAD. */
  branch: string | null;
  time: number;
  /** Untracked files were stashed too; they are in the stash commit's third parent. */
  untracked: boolean;
}

export interface StashOptions {
  /** Empty for git's default "WIP on <branch>: <commit>". */
  message: string;
  includeUntracked: boolean;
  /** Leave the staged changes in place (they are stashed too). */
  keepIndex: boolean;
}

/** "conflicts": applied, but files have conflicts to resolve; the stash is kept, even when popping. */
export type StashApplyOutcome = "applied" | "conflicts";

export interface StashApplyResult {
  outcome: StashApplyOutcome;
  /** Files with conflicts. */
  conflicts: number;
}

export interface Remote {
  name: string;
  /** The fetch URL. */
  url: string;
}

export interface Branches {
  local: Branch[];
  remote: Branch[];
  tags: Branch[];
  remotes: Remote[];
  /** The branch checked out before the current one, if it still exists. */
  previous?: string | null;
}

export interface FetchOptions {
  /** Null fetches every remote. */
  remote: string | null;
  /** Remove remote branches that were deleted on the remote. */
  prune: boolean;
  /** Fetch all tags, not only those in the fetched history. */
  tags: boolean;
  /** An automatic fetch: never prompts and reports no progress. */
  background: boolean;
}

export interface FetchResult {
  newBranches: string[];
  updatedBranches: string[];
  deletedBranches: string[];
  newTags: string[];
}

export interface PullOptions {
  remote: string;
  /** Branch name on the remote, e.g. "main" (not "origin/main"). */
  branch: string;
  rebase: boolean;
  /** Stash uncommitted changes before the pull and reapply them afterwards. */
  autostash: boolean;
}

export type PullOutcome = "up-to-date" | "fast-forward" | "merge" | "rebase" | "conflicts" | "stash-conflicts";

export interface PullResult {
  outcome: PullOutcome;
  /** Commits that came from the remote branch. */
  incoming: number;
  /** Local commits that were rebased onto the remote branch. */
  rebased: number;
  /** Files with conflicts. */
  conflicts: number;
}

export interface PushOptions {
  /** The local branch to push. */
  branch: string;
  remote: string;
  /** Branch name on the remote, e.g. "main" (not "origin/main"); created if it doesn't exist. */
  remoteBranch: string;
  /** Make the remote branch the upstream of the local one. */
  setUpstream: boolean;
  /** Push all tags along with the branch. */
  tags: boolean;
  /**
   * Overwrite the remote branch even if that drops commits from it. It is still refused when
   * the remote has commits that were never pulled (--force-with-lease and --force-if-includes).
   */
  force: boolean;
}

/**
 * "rejected": the remote branch has commits the local one doesn't; pull first or force push.
 * "stale": a force push was refused because the remote has commits that were never pulled.
 */
export type PushOutcome = "up-to-date" | "pushed" | "new-branch" | "forced" | "rejected" | "stale";

export interface PushResult {
  outcome: PushOutcome;
  /** Commits the remote branch gained. */
  commits: number;
  /** Tags created on the remote. */
  newTags: string[];
  /** Tags the remote refused, usually because it has a different tag of the same name. */
  rejectedTags: string[];
}

export interface RebaseOptions {
  /** Branch, tag or commit to rebase the current branch onto, e.g. "main" or "origin/main". */
  onto: string;
  /** Stash uncommitted changes before the rebase and reapply them afterwards. */
  autostash: boolean;
}

export type RebaseOutcome = "up-to-date" | "fast-forward" | "rebase" | "conflicts" | "stash-conflicts";

export interface RebaseResult {
  outcome: RebaseOutcome;
  /** Commits of the new base the branch didn't contain yet. */
  incoming: number;
  /** The branch's own commits on top of the new base; for "conflicts", the commits being replayed. */
  rebased: number;
  /** Files with conflicts. */
  conflicts: number;
}

/**
 * How a merge combines the other branch with the current one: fast-forward when possible, always
 * create a merge commit, only fast-forward, or stage the changes for one commit (squash).
 */
export type MergeMode = "ff" | "no-ff" | "ff-only" | "squash";

export interface MergeOptions {
  /** Branch, tag or commit to merge into the current branch, e.g. "feature" or "origin/main". */
  source: string;
  mode: MergeMode;
  /** Stash uncommitted changes before the merge and reapply them afterwards; not for squash merges. */
  autostash: boolean;
}

export type MergeOutcome = "up-to-date" | "fast-forward" | "merge" | "squash" | "conflicts" | "stash-conflicts";

export interface MergeResult {
  outcome: MergeOutcome;
  /** Commits of the other branch the current one didn't contain yet. */
  incoming: number;
  /** Files with conflicts. */
  conflicts: number;
}

export interface PickOptions {
  /** The commit to apply (cherry-pick) or undo (revert). */
  commit: string;
  /** Only apply the changes to the index and working tree, without committing. */
  noCommit: boolean;
  /** For a merge commit: the parent (1-based) whose side is the mainline. */
  mainline: number | null;
}

/**
 * "conflicts" stopped with an operation for the banner; "conflicts-no-commit" cherry-picked the
 * changes with conflicts but left no operation, so they are resolved and committed like any change.
 */
export type PickOutcome = "committed" | "staged" | "conflicts" | "conflicts-no-commit";

export interface PickResult {
  outcome: PickOutcome;
  /** Files with conflicts. */
  conflicts: number;
}

/** soft keeps the changes staged, mixed keeps them unstaged, hard discards them. */
export type ResetMode = "soft" | "mixed" | "hard";

/** What resetting to a commit does to the current branch. */
export interface ResetPreview {
  /** Commits the branch contains now and no longer will. */
  dropped: number;
  /** Of those, the commits that are on a remote branch, i.e. were pushed. */
  droppedPushed: number;
  /** Commits the branch will contain that it doesn't now. */
  added: number;
}

/** How far HEAD and another branch or commit have diverged. */
export interface Divergence {
  /** Commits only on HEAD. */
  ahead: number;
  /** Commits only on the other side. */
  behind: number;
}

/** A progress line of a running fetch, pull, push, rebase, merge or checkout, including Git LFS transfers. */
export interface GitProgress {
  root: string;
  text: string;
}

/** What to do with selected parts of a diff: staging and discarding take unstaged changes, unstaging staged ones. */
export type PatchAction = "stage" | "unstage" | "discard";

/** Selected changes in one hunk of a diff (see `DiffHunk` in diff.ts). */
export interface HunkSelection {
  index: number;
  header: string;
  /** Offsets of the selected body lines in the hunk; null selects the whole hunk. */
  lines: number[] | null;
}

export interface Settings {
  /** Folder that holds cloned repositories; the Open dialog starts here. Null means the home folder. */
  reposDir: string | null;
  /** Open repositories are fetched in the background this often; 0 turns it off. */
  autoFetchMinutes: number;
  /**
   * The merge tool for conflicted files: one of git's tool names (e.g. "meld"), or "custom" for
   * `mergeToolCommand`. Null uses the tool configured in git.
   */
  mergeTool: string | null;
  /** Where the named merge tool is installed; null finds it on the PATH. */
  mergeToolPath: string | null;
  /** The shell command of the "custom" merge tool, with $BASE, $LOCAL, $REMOTE and $MERGED. */
  mergeToolCommand: string | null;
}

export interface RepoChanged {
  /** Root of the repository that changed, as returned by openRepo. */
  root: string;
  worktree: boolean;
  refs: boolean;
}

export const api = {
  openRepo: (path: string) => invoke<RepoInfo>("open_repo", { path }),
  /** Whether `path` is a folder inside a repository, i.e. whether `openRepo` would open it. */
  isRepository: (path: string) => invoke<boolean>("is_repository", { path }),
  /** The branch new repositories start with: `init.defaultBranch` from the git config, else "main". */
  defaultBranchName: () => invoke<string>("default_branch_name"),
  /** Creates a repository in `path` (created if missing) starting on `branch`. Open it with `openRepo`. */
  initRepo: (path: string, branch: string) => invoke<RepoInfo>("init_repo", { path, branch }),
  /**
   * Clones `url` into `dest` (which must not exist or be empty), optionally on `branch`. Progress
   * arrives as `git-progress` events whose `root` is `dest`. Open the clone with `openRepo`.
   */
  cloneRepo: (url: string, dest: string, branch: string | null) =>
    invoke<RepoInfo>("clone_repo", { url, dest, branch }),
  /** Stops watching a repository whose tab was closed. */
  closeRepo: (root: string) => invoke<void>("close_repo", { root }),
  status: (repo: string) => invoke<Status>("get_status", { repo }),
  log: (repo: string, limit?: number) => invoke<LogEntry[]>("get_log", { repo, limit }),
  branches: (repo: string) => invoke<Branches>("get_branches", { repo }),
  workingDiff: (repo: string, path: string, staged: boolean, untracked: boolean) =>
    invoke<string>("get_working_diff", { repo, path, staged, untracked }),
  commitDetails: (repo: string, sha: string) => invoke<CommitDetails>("get_commit_details", { repo, sha }),
  commitFileDiff: (repo: string, sha: string, path: string, origPath: string | null) =>
    invoke<string>("get_commit_file_diff", { repo, sha, path, origPath }),
  /** Raw contents of `path` (relative to the repository root) at revision `rev`. */
  fileAtRevision: (repo: string, rev: string, path: string) =>
    invoke<ArrayBuffer>("get_file_at_revision", { repo, rev, path }),
  stage: (repo: string, paths: string[]) => invoke<void>("stage", { repo, paths }),
  stageAll: (repo: string) => invoke<void>("stage_all", { repo }),
  unstage: (repo: string, paths: string[]) => invoke<void>("unstage", { repo, paths }),
  unstageAll: (repo: string) => invoke<void>("unstage_all", { repo }),
  /** Reverts the unstaged changes of `tracked` files (staged changes stay) and deletes `untracked` files. */
  discard: (repo: string, tracked: string[], untracked: string[]) =>
    invoke<void>("discard", { repo, tracked, untracked }),
  /**
   * Resolves conflicted files by taking one side completely, and stages them. A file that side
   * deleted (or never had) is removed.
   */
  resolveConflicts: (repo: string, paths: string[], side: ConflictSide) =>
    invoke<void>("resolve_conflicts", { repo, paths, side }),
  /**
   * The merge tool chosen in the settings, else the one configured in git (`merge.guitool`, else
   * `merge.tool`); null when there is none.
   */
  mergeTool: (repo: string) => invoke<string | null>("get_merge_tool", { repo }),
  /**
   * Opens a conflicted file in the merge tool (see `mergeTool`) and resolves once the tool is closed.
   * Rejects when the tool can't be started, and for conflicts a tool can't merge (a deleted side).
   */
  openMergeTool: (repo: string, path: string) => invoke<MergeToolResult>("open_merge_tool", { repo, path }),
  /**
   * A conflicted text file split into what needs no decision and its conflicts. Rejects, with the
   * reason, for files the conflict editor can't merge: a side without a version, binary files,
   * files in Git LFS and very large ones.
   */
  conflictFile: (repo: string, path: string) => invoke<ConflictFile>("get_conflict_file", { repo, path }),
  /**
   * Saves `content` as the resolution of a conflicted file and stages it. Rejects when the conflict
   * or the working file changed since it was loaded with `token`.
   */
  saveConflictFile: (repo: string, path: string, token: string, content: string) =>
    invoke<void>("save_conflict_file", { repo, path, token, content }),
  /**
   * Stages, unstages or discards the selected hunks or lines of a file's diff. Refused when the diff no
   * longer matches the selection.
   */
  applySelection: (
    repo: string,
    path: string,
    staged: boolean,
    untracked: boolean,
    action: PatchAction,
    selection: HunkSelection[],
  ) => invoke<void>("apply_selection", { repo, path, staged, untracked, action, selection }),
  /** Appends `pattern` to the .gitignore in the repository root, creating it if needed. */
  addToGitignore: (repo: string, pattern: string) => invoke<void>("add_to_gitignore", { repo, pattern }),
  commit: (repo: string, message: string, amend: boolean) => invoke<void>("commit", { repo, message, amend }),
  checkout: (repo: string, branch: string) => invoke<void>("checkout_branch", { repo, branch }),
  /** Creates a local branch tracking `branch` (e.g. "origin/feature") and switches to it. */
  getSettings: () => invoke<Settings>("get_settings"),
  /** Validates and saves the settings; resolves to what was stored (e.g. with "~" expanded). */
  setSettings: (settings: Settings) => invoke<Settings>("set_settings", { settings }),
  checkoutRemote: (repo: string, branch: string) => invoke<void>("checkout_remote_branch", { repo, branch }),
  /** Checks out a commit without a branch (detached HEAD). */
  checkoutCommit: (repo: string, sha: string) => invoke<void>("checkout_commit", { repo, sha }),
  /**
   * Creates a branch at `start` (a commit, branch or tag; HEAD when null) and, with `checkout`, switches
   * to it. Starting at a remote branch makes the new branch track it.
   */
  createBranch: (repo: string, name: string, start: string | null = null, checkout = true) =>
    invoke<void>("create_branch", { repo, name, start, checkout }),
  /**
   * Deletes a local branch and, with `deleteRemote`, the remote branch it tracks (first; progress
   * arrives as `git-progress` events). Without `force`, a branch with unmerged commits is kept
   * ("not-merged"). The remote branch is never deleted when it has commits that weren't fetched.
   */
  deleteBranch: (repo: string, name: string, force: boolean, deleteRemote: boolean) =>
    invoke<DeleteBranchOutcome>("delete_branch", { repo, name, force, deleteRemote }),
  /** Newest first. */
  stashes: (repo: string) => invoke<Stash[]>("get_stashes", { repo }),
  /** Stashes the local changes and reverts them; resolves to the new stash. */
  stash: (repo: string, options: StashOptions) => invoke<Stash>("stash", { repo, options }),
  /** Applies a stash and, with `pop`, deletes it if it applied without conflicts. */
  applyStash: (repo: string, sha: string, pop: boolean) => invoke<StashApplyResult>("apply_stash", { repo, sha, pop }),
  dropStash: (repo: string, sha: string) => invoke<void>("drop_stash", { repo, sha }),
  /** Progress arrives as `git-progress` events unless `background` is set. */
  /**
   * Deletes `branch` on `remote`, keeping local branches that track it. Rejects without deleting
   * anything when someone pushed to it since the last fetch. Progress arrives as `git-progress`.
   */
  deleteRemoteBranch: (repo: string, remote: string, branch: string) =>
    invoke<void>("delete_remote_branch", { repo, remote, branch }),
  /** Adds a remote; rejects with git's message for invalid or taken names. */
  addRemote: (repo: string, name: string, url: string) => invoke<void>("add_remote", { repo, name, url }),
  /** Renames a remote along with its remote branches and the upstreams pointing at them. */
  renameRemote: (repo: string, name: string, newName: string) =>
    invoke<void>("rename_remote", { repo, name, newName }),
  setRemoteUrl: (repo: string, name: string, url: string) => invoke<void>("set_remote_url", { repo, name, url }),
  /** Removes a remote with its remote branches; local branches tracking them lose their upstream. */
  removeRemote: (repo: string, name: string) => invoke<void>("remove_remote", { repo, name }),
  fetch: (repo: string, options: FetchOptions) => invoke<FetchResult>("fetch", { repo, ...options }),
  /** Progress arrives as `git-progress` events. Conflicts resolve with outcome "conflicts" rather than rejecting. */
  pull: (repo: string, options: PullOptions) => invoke<PullResult>("pull", { repo, ...options }),
  /** Progress arrives as `git-progress` events. A rejected push resolves with outcome "rejected" or "stale". */
  push: (repo: string, options: PushOptions) => invoke<PushResult>("push", { repo, ...options }),
  /** Commits HEAD has that `base` doesn't (ahead), and the other way round (behind). */
  divergence: (repo: string, base: string) => invoke<Divergence>("get_divergence", { repo, base }),
  /**
   * Rebases the current branch onto `options.onto`. Progress arrives as `git-progress` events.
   * Conflicts resolve with outcome "conflicts" rather than rejecting.
   */
  rebase: (repo: string, options: RebaseOptions) => invoke<RebaseResult>("rebase", { repo, ...options }),
  /**
   * Merges `options.source` into the current branch. Progress arrives as `git-progress` events.
   * Conflicts resolve with outcome "conflicts" rather than rejecting.
   */
  merge: (repo: string, options: MergeOptions) => invoke<MergeResult>("merge", { repo, ...options }),
  /** Applies a commit onto HEAD. Conflicts resolve with a "conflicts" outcome rather than rejecting. */
  cherryPick: (repo: string, options: PickOptions) => invoke<PickResult>("cherry_pick", { repo, ...options }),
  /**
   * Creates a commit that undoes another one. Conflicts resolve with a "conflicts" outcome rather than
   * rejecting. With `noCommit`, the revert stays in progress until its staged changes are committed.
   */
  revert: (repo: string, options: PickOptions) => invoke<PickResult>("revert", { repo, ...options }),
  resetPreview: (repo: string, target: string) => invoke<ResetPreview>("get_reset_preview", { repo, target }),
  /** Moves the current branch (or detached HEAD) to `target`; resolves to the commit it pointed at before. */
  reset: (repo: string, target: string, mode: ResetMode) => invoke<string>("reset", { repo, target, mode }),
  /** Creates a tag at `commit`: annotated with `message`, or lightweight when it is null or blank. */
  createTag: (repo: string, name: string, commit: string, message: string | null) =>
    invoke<void>("create_tag", { repo, name, commit, message }),
  deleteTag: (repo: string, name: string) => invoke<void>("delete_tag", { repo, name }),
  /** Pushes one tag; rejects when the remote has a different tag of that name. Progress arrives as `git-progress`. */
  pushTag: (repo: string, remote: string, name: string) => invoke<void>("push_tag", { repo, remote, name }),
  /** Deletes a tag on a remote, keeping the local one. Progress arrives as `git-progress` events. */
  deleteRemoteTag: (repo: string, remote: string, name: string) =>
    invoke<void>("delete_remote_tag", { repo, remote, name }),
  /**
   * Renames a local branch and, with `renameRemote`, the remote branch it tracks: pushed under the new
   * name, then the old one deleted unless someone pushed to it since the last fetch. Progress arrives
   * as `git-progress` events.
   */
  renameBranch: (repo: string, name: string, newName: string, renameRemote: boolean) =>
    invoke<void>("rename_branch", { repo, name, newName, renameRemote }),
  /** Makes `branch` track a remote branch such as "origin/main", or nothing when `upstream` is null. */
  setUpstream: (repo: string, branch: string, upstream: string | null) =>
    invoke<void>("set_upstream", { repo, branch, upstream }),
  /** Whether the repository uses Git LFS, its tracked patterns, and whether Git LFS is installed and set up. */
  lfsInfo: (repo: string) => invoke<LfsInfo>("get_lfs_info", { repo }),
  /** Stores files matching `pattern` in Git LFS (`git lfs track`), in the root .gitattributes. */
  lfsTrack: (repo: string, pattern: string, lockable: boolean) => invoke<void>("lfs_track", { repo, pattern, lockable }),
  /** Stops storing files matching `pattern` in Git LFS, removing it from `source`, the .gitattributes listing it. */
  lfsUntrack: (repo: string, pattern: string, source: string) => invoke<void>("lfs_untrack", { repo, pattern, source }),
  /**
   * Sets Git LFS up for the user (`git lfs install`) and replaces pointer files by the files, downloading
   * them. Progress arrives as `git-progress` events.
   */
  lfsSetUp: (repo: string) => invoke<void>("lfs_set_up", { repo }),
  /** The files locked on the LFS server; asks it, without prompting for credentials. */
  lfsLocks: (repo: string) => invoke<LfsLock[]>("get_lfs_locks", { repo }),
  lfsLock: (repo: string, path: string) => invoke<LfsLock>("lfs_lock", { repo, path }),
  /** Someone else's lock, or one of a changed file, is only removed with `force`. */
  lfsUnlock: (repo: string, path: string, force: boolean) => invoke<void>("lfs_unlock", { repo, path, force }),
  /** Aborts the merge, squash merge, rebase, cherry-pick or revert in progress. */
  abortOperation: (repo: string) => invoke<void>("abort_operation", { repo }),
  /** Continues the operation in progress once its conflicts are resolved; a merge is committed. */
  continueOperation: (repo: string) => invoke<void>("continue_operation", { repo }),
  /** Skips the commit that stopped a rebase, cherry-pick or revert. */
  skipOperation: (repo: string) => invoke<void>("skip_operation", { repo }),
};

export function errorMessage(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e);
}
