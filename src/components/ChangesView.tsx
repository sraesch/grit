import { KeyboardEvent, useEffect, useRef, useState } from "react";
import { api, ConflictSide, errorMessage, FileChange, HunkSelection, LfsLock, PatchAction, Status } from "../api";
import {
  ConflictAction,
  conflictKindLabel,
  conflictMenu,
  ConflictSides,
  editorBlocked,
  GENERIC_SIDES,
  mergeToolBlocked,
  resolveTitle,
  sideName,
} from "../conflict";
import { DiffHunk } from "../diff";
import { IgnoreTarget } from "../gitignore";
import { lockedByOthers, lockTitle } from "../lfs";
import { plural } from "../remote";
import { ResolveSideDialog } from "./ConflictDialogs";
import { ConflictDraft, ConflictEditor } from "./ConflictEditor";
import { ContextMenu, MenuEntry, SEPARATOR } from "./ContextMenu";
import { DiffView, HunkAction, LineAction } from "./DiffView";
import { DiscardDialog } from "./DiscardDialog";
import { FileList, RowAction, RowTarget } from "./FileList";
import { IgnoreDialog } from "./IgnoreDialog";
import { LockedCommitDialog } from "./LfsDialogs";
import { CommitMessage } from "./Markdown";
import { Split } from "./Split";

/** The lists of Local changes a file can be shown in. */
type ChangeList = "conflicted" | "unstaged" | "staged";

interface Selection {
  path: string;
  staged: boolean;
  /** Selected as a conflict: once it is resolved, the next conflict takes its place. */
  conflict: boolean;
}

interface ChangesViewProps {
  repo: string;
  status: Status | null;
  /** Who the two sides of the current conflicts are, for naming them. */
  sides?: ConflictSides;
  /** Opens a conflicted file in the merge tool. Without it, the tool isn't offered. */
  onOpenMergeTool?: (file: FileChange) => void;
  /** Why no merge tool can be opened right now, e.g. one is open already; null when one can. */
  toolBusy?: string | null;
  onChanged: () => void;
  onError: (message: string) => void;
  /** Files locked through Git LFS, by path: marked in the lists, and committing others' asks first. */
  locks?: ReadonlyMap<string, LfsLock>;
  /** Git LFS actions in the context menus of files; without them (no Git LFS installed), none are offered. */
  lfsActions?: LfsActions;
}

/** What the context menu of a file can do with Git LFS. The owner runs them and reports the outcome. */
export interface LfsActions {
  /** Asks which pattern stores the file in Git LFS. */
  onTrack: (path: string) => void;
  onLock: (path: string) => void;
  /** Unlocks the user's own lock, or asks before removing someone else's. */
  onUnlock: (lock: LfsLock) => void;
}

const NO_LOCKS: ReadonlyMap<string, LfsLock> = new Map();

export function ChangesView({
  repo,
  status,
  sides = GENERIC_SIDES,
  onOpenMergeTool,
  toolBusy = null,
  onChanged,
  onError,
  locks = NO_LOCKS,
  lfsActions,
}: ChangesViewProps) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [diff, setDiff] = useState<string | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  /** Files waiting for the discard confirmation. */
  const [discarding, setDiscarding] = useState<FileChange[] | null>(null);
  const [ignoring, setIgnoring] = useState<IgnoreTarget | null>(null);
  /** Conflicted files of a folder waiting for the confirmation to take one side. */
  const [resolving, setResolving] = useState<{ files: FileChange[]; side: ConflictSide } | null>(null);
  const [menu, setMenu] = useState<{ target: RowTarget; list: ChangeList; x: number; y: number } | null>(null);
  /** Staged files someone else locked, waiting for the confirmation to commit them anyway. */
  const [lockWarning, setLockWarning] = useState<{ file: FileChange; lock: LfsLock }[] | null>(null);
  /** The selected conflict is shown as its raw diff instead of in the conflict editor. */
  const [conflictDiff, setConflictDiff] = useState(false);
  /** Why the conflict editor couldn't show a file when it was asked to, e.g. a binary file. */
  const [editorProblem, setEditorProblem] = useState<{ path: string; reason: string } | null>(null);
  /** Unsaved results of the conflict editor by path, so that they survive looking at another file. */
  const drafts = useRef(new Map<string, ConflictDraft>());
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const focusEditor = useRef(false);

  const staged = status?.staged ?? [];
  const unstaged = status?.unstaged ?? [];
  const conflicted = status?.conflicted ?? [];
  const merging = status?.operation?.kind === "merge";
  // A squash merge is finished with an ordinary commit of the staged changes.
  const squashing = status?.operation?.kind === "squash";
  const mergeMessage = merging || squashing ? status?.operation?.message : null;

  // Offer the prepared message of a merge or squash merge in progress (e.g. after a pull with conflicts), unless
  // something is typed already. Each message is offered once, so clearing it sticks. When the operation ends
  // without a commit (aborted, or finished outside grit), the offered message is taken back unless it was edited.
  const offeredMessage = useRef<string | null>(null);
  const hasStatus = status != null;
  useEffect(() => {
    if (mergeMessage && mergeMessage !== offeredMessage.current) {
      offeredMessage.current = mergeMessage;
      setMessage((current) => (current.trim() ? current : mergeMessage));
    } else if (!mergeMessage && hasStatus && offeredMessage.current !== null) {
      const offered = offeredMessage.current;
      offeredMessage.current = null;
      setMessage((current) => (current === offered ? "" : current));
    }
  }, [mergeMessage, hasStatus]);

  // Drop the selection once the file no longer appears in the list it was selected from. A resolved
  // conflict makes way for the next one, so the conflicts can be worked through in a row.
  useEffect(() => {
    if (!selection || !status) return;
    const list = selection.staged ? status.staged : [...status.unstaged, ...status.conflicted];
    if (list.some((f) => f.path === selection.path)) return;
    const next = selection.conflict ? status.conflicted[0] : undefined;
    setSelection(next ? { path: next.path, staged: false, conflict: true } : null);
  }, [status, selection]);

  // Return focus to the message when switching back from the preview with the Write tab.
  useEffect(() => {
    if (!preview && focusEditor.current) {
      focusEditor.current = false;
      editorRef.current?.focus();
    }
  }, [preview]);

  // Whether the selected file is untracked, from the current status: staging part of it makes it tracked.
  const selectedUntracked =
    !!selection && !selection.staged && unstaged.some((f) => f.path === selection.path && f.status === "?");
  const conflictFile =
    selection && !selection.staged ? conflicted.find((f) => f.path === selection.path) : undefined;
  const selectedConflict = !!conflictFile;
  // A conflict is resolved in the conflict editor, unless that can't show the file or its diff was asked for.
  const editorUnavailable = !conflictFile
    ? null
    : (editorBlocked(conflictFile.conflict) ??
      (editorProblem?.path === conflictFile.path ? editorProblem.reason : null));
  const showsEditor = !!conflictFile && !conflictDiff && editorUnavailable === null;

  // Each conflict starts out in the editor, which is asked anew whether it can show the file.
  const selectedPath = selection?.path;
  useEffect(() => {
    setConflictDiff(false);
    setEditorProblem(null);
  }, [selectedPath]);

  // Drafts of files that are no longer conflicted have nothing left to resolve.
  useEffect(() => {
    if (!status) return;
    for (const path of drafts.current.keys()) {
      if (!status.conflicted.some((f) => f.path === path)) drafts.current.delete(path);
    }
  }, [status]);

  // Reload the diff whenever the selection or the repository status changes.
  useEffect(() => {
    if (!selection || showsEditor) {
      setDiff(null);
      setDiffError(null);
      return;
    }
    let cancelled = false;
    const untracked =
      !selection.staged && !!status?.unstaged.some((f) => f.path === selection.path && f.status === "?");
    api
      .workingDiff(repo, selection.path, selection.staged, untracked)
      .then((d) => {
        if (!cancelled) {
          setDiff(d);
          setDiffError(null);
        }
      })
      .catch((e) => !cancelled && setDiffError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [repo, selection, status, showsEditor]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
      onChanged();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const select = (f: FileChange, list: ChangeList) =>
    setSelection({ path: f.path, staged: list === "staged", conflict: list === "conflicted" });

  /** Applies hunks or lines of the shown diff. Refreshes even on failure, e.g. when the diff was stale. */
  async function applySelection(action: PatchAction, parts: HunkSelection[]) {
    if (!selection || parts.length === 0) return;
    setBusy(true);
    try {
      await api.applySelection(repo, selection.path, selection.staged, selectedUntracked, action, parts);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  const applyHunk = (action: PatchAction) => (hunk: DiffHunk) =>
    applySelection(action, [{ index: hunk.index, header: hunk.header, lines: null }]);

  let hunkActions: HunkAction[] | undefined;
  let lineActions: LineAction[] | undefined;
  if (selection?.staged) {
    hunkActions = [{ label: "Unstage hunk", onClick: applyHunk("unstage") }];
    lineActions = [{ label: "Unstage", onClick: (parts) => applySelection("unstage", parts) }];
  } else if (selection && !selectedConflict) {
    lineActions = [
      { label: "Stage", onClick: (parts) => applySelection("stage", parts) },
      { label: "Discard", danger: true, onClick: (parts) => applySelection("discard", parts) },
    ];
    hunkActions = [{ label: "Stage hunk", onClick: applyHunk("stage") }];
    // An untracked file's diff is one hunk, the whole file: it is deleted from its row, with a confirmation.
    if (!selectedUntracked) {
      hunkActions.push({
        label: "Discard hunk",
        danger: true,
        title: "Throw away the changes in this hunk",
        onClick: applyHunk("discard"),
      });
    }
  }

  const stageFiles = (files: FileChange[]) => run(() => api.stage(repo, files.map((f) => f.path)));
  const unstageFiles = (files: FileChange[]) =>
    run(() => api.unstage(repo, files.flatMap((f) => (f.origPath ? [f.origPath, f.path] : [f.path]))));
  const stageFile = (f: FileChange) => stageFiles([f]);
  const unstageFile = (f: FileChange) => unstageFiles([f]);
  const discardFiles = (files: FileChange[]) => {
    setDiscarding(null);
    const untracked = files.filter((f) => f.status === "?").map((f) => f.path);
    const tracked = files.filter((f) => f.status !== "?").map((f) => f.path);
    return run(() => api.discard(repo, tracked, untracked));
  };

  const ignore = (pattern: string) => {
    setIgnoring(null);
    return run(() => api.addToGitignore(repo, pattern));
  };

  const isUntracked = (f: FileChange) => f.status === "?";
  const stageAction: RowAction = { label: "Stage", onFile: stageFile, onFolder: stageFiles };
  const discardAction: RowAction = {
    label: "Discard",
    danger: true,
    onFile: (f) => setDiscarding([f]),
    onFolder: setDiscarding,
    fileTitle: (f) => (isUntracked(f) ? "Delete this untracked file" : "Discard the unstaged changes"),
  };
  const unstageAction: RowAction = { label: "Unstage", onFile: unstageFile, onFolder: unstageFiles };
  const resolveAction: RowAction = { label: "Mark resolved", onFile: stageFile, onFolder: stageFiles };

  /** Resolves conflicted files with one side completely. */
  const resolveWith = (files: FileChange[], side: ConflictSide) => {
    setResolving(null);
    return run(() =>
      api.resolveConflicts(
        repo,
        files.map((f) => f.path),
        side,
      ),
    );
  };
  // One file is resolved right away; a folder asks first, as it can take many files at once.
  const sideAction = (side: ConflictSide): RowAction => ({
    label: side === "ours" ? "Use ours" : "Use theirs",
    onFile: (f) => resolveWith([f], side),
    onFolder: (files) => setResolving({ files, side }),
    fileTitle: (f) => resolveTitle(f, side, sides),
    folderTitle: (files, path) => `Resolve ${plural(files.length, "file")} in ${path} with ${sideName(sides[side])}…`,
  });

  function conflictMenuItems(target: RowTarget): MenuEntry[] {
    const files = target.kind === "file" ? [target.file] : target.files;
    const takeSide = (side: ConflictSide) => () =>
      target.kind === "file" ? resolveWith(files, side) : setResolving({ files, side });
    const actions: Record<ConflictAction, () => void> = {
      "use-ours": takeSide("ours"),
      "use-theirs": takeSide("theirs"),
      "merge-tool": () => onOpenMergeTool?.(files[0]),
      "mark-resolved": () => stageFiles(files),
    };
    return (
      conflictMenu(target, { sides, toolBusy })
        // Without a way to open one, the merge tool isn't offered at all.
        .filter((item) => item === "separator" || item.action !== "merge-tool" || !!onOpenMergeTool)
        .map((item) =>
          item === "separator"
            ? SEPARATOR
            : {
                label: item.label,
                disabled: item.blocked !== null,
                title: item.blocked ?? item.title,
                onSelect: actions[item.action],
              },
        )
    );
  }

  function menuItems(target: RowTarget, list: ChangeList): MenuEntry[] {
    if (list === "conflicted") return conflictMenuItems(target);
    const isStaged = list === "staged";
    if (target.kind === "folder") {
      const n = target.files.length;
      const count = `${n} file${n === 1 ? "" : "s"}`;
      if (isStaged) return [{ label: "Unstage Folder", title: count, onSelect: () => unstageFiles(target.files) }];
      const items: MenuEntry[] = [
        { label: "Stage Folder", title: count, onSelect: () => stageFiles(target.files) },
        { label: "Discard Folder…", danger: true, title: count, onSelect: () => setDiscarding(target.files) },
      ];
      // Only a folder of untracked files: ignoring tracked files has no effect.
      if (target.files.every(isUntracked)) {
        items.push({ label: "Ignore Folder…", onSelect: () => setIgnoring({ kind: "folder", path: target.path }) });
      }
      return items;
    }
    const f = target.file;
    if (isStaged) return [{ label: "Unstage", onSelect: () => unstageFile(f) }, ...lfsMenuItems(f)];
    const items: MenuEntry[] = [
      { label: "Stage", onSelect: () => stageFile(f) },
      {
        label: isUntracked(f) ? "Delete File…" : "Discard Changes…",
        danger: true,
        onSelect: () => setDiscarding([f]),
      },
    ];
    if (isUntracked(f)) items.push({ label: "Ignore…", onSelect: () => setIgnoring({ kind: "file", path: f.path }) });
    return [...items, ...lfsMenuItems(f)];
  }

  /** Storing a file in Git LFS, and locking or unlocking a file stored there. */
  function lfsMenuItems(f: FileChange): MenuEntry[] {
    if (!lfsActions) return [];
    const items: MenuEntry[] = [];
    const lock = locks.get(f.path);
    if (!f.lfs && f.status !== "D") {
      items.push({ label: "Store in Git LFS…", onSelect: () => lfsActions.onTrack(f.path) });
    }
    if (lock?.ours) {
      items.push({ label: "Unlock", title: lockTitle(lock), onSelect: () => lfsActions.onUnlock(lock) });
    } else if (lock) {
      items.push({ label: "Force Unlock…", danger: true, title: lockTitle(lock), onSelect: () => lfsActions.onUnlock(lock) });
    } else if (f.lfs) {
      items.push({
        label: "Lock",
        title: "Lock the file in Git LFS, so that nobody else pushes changes to it",
        onSelect: () => lfsActions.onLock(f.path),
      });
    }
    return items.length > 0 ? [SEPARATOR, ...items] : [];
  }

  const openMenu = (list: ChangeList) => (target: RowTarget, x: number, y: number) => setMenu({ target, list, x, y });

  // Resolving the selected conflict, from the header of its diff.
  const toolBlocked = mergeToolBlocked(conflictFile?.conflict) ?? toolBusy;
  const conflictActions = conflictFile && (
    <>
      {(["ours", "theirs"] as const).map((side) => (
        <button
          key={side}
          className="small"
          disabled={busy}
          title={resolveTitle(conflictFile, side, sides)}
          onClick={() => resolveWith([conflictFile], side)}
        >
          Use {sides[side].name}
        </button>
      ))}
      {onOpenMergeTool && (
        <button
          className="small"
          disabled={toolBlocked !== null}
          title={toolBlocked ?? "Open the file in your merge tool and wait until it is closed"}
          onClick={() => onOpenMergeTool(conflictFile)}
        >
          Open in merge tool
        </button>
      )}
      {editorUnavailable === null && (
        <button
          className="small"
          aria-pressed={conflictDiff}
          title={conflictDiff ? "Resolve the conflicts in the editor" : "Show the file with its conflict markers"}
          onClick={() => setConflictDiff(!conflictDiff)}
        >
          {conflictDiff ? "Show editor" : "Show diff"}
        </button>
      )}
    </>
  );

  /** Commits, asking first when someone else locked a staged file. */
  async function doCommit() {
    if (!message.trim()) return;
    const locked = lockedByOthers(staged, locks);
    if (locked.length > 0) {
      setLockWarning(locked);
      return;
    }
    await commitNow();
  }

  async function commitNow() {
    setLockWarning(null);
    if (!message.trim()) return;
    await run(async () => {
      await api.commit(repo, message, amend);
      setMessage("");
      setAmend(false);
      setPreview(false);
    });
  }

  // A merge can be committed with nothing staged: resolving may have kept our side of every file.
  // During a rebase, cherry-pick or revert, committing would add a stray commit: they go on
  // with Continue in the banner instead.
  const continuing = !!status?.operation && !merging && !squashing;
  const canCommit =
    !busy &&
    !continuing &&
    message.trim().length > 0 &&
    (staged.length > 0 || amend || merging) &&
    conflicted.length === 0;

  const commitOnShortcut = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (canCommit) doCommit();
    }
  };

  return (
    <>
      <Split direction="horizontal" initial={380} min={260} storageKey="changes">
        <div className="changes-sidebar">
          <section className="change-section">
            <div className="pane-header">
              <span>Unstaged changes</span>
              <span className="count">{unstaged.length + conflicted.length}</span>
              <button
                className="small"
                disabled={busy || unstaged.length === 0}
                onClick={() => run(() => api.stageAll(repo))}
              >
                Stage all
              </button>
              <button
                className="small danger"
                disabled={busy || unstaged.length === 0}
                onClick={() => setDiscarding(unstaged)}
                title="Discard all unstaged changes and delete untracked files"
              >
                Discard all…
              </button>
            </div>
            <div className="section-scroll">
              {conflicted.length > 0 && (
                <>
                  <div
                    className="conflict-legend"
                    title={`Ours is ${sideName(sides.ours)}, theirs is ${sideName(sides.theirs)}`}
                  >
                    ours = {sides.ours.name} · theirs = {sides.theirs.name}
                  </div>
                  <FileList
                    files={conflicted}
                    selectedPath={selection && !selection.staged ? selection.path : null}
                    onSelect={(f) => select(f, "conflicted")}
                    actions={[sideAction("ours"), sideAction("theirs"), resolveAction]}
                    onContextMenu={openMenu("conflicted")}
                    locks={locks}
                    badgeTitle={(f) => `Conflict: ${conflictKindLabel(f.conflict, sides)}`}
                  />
                </>
              )}
              <FileList
                files={unstaged}
                selectedPath={selection && !selection.staged ? selection.path : null}
                onSelect={(f) => select(f, "unstaged")}
                onActivate={stageFile}
                actions={[stageAction, discardAction]}
                onContextMenu={openMenu("unstaged")}
                locks={locks}
              />
              {unstaged.length + conflicted.length === 0 && <div className="empty small">Working tree clean</div>}
            </div>
          </section>

          <section className="change-section">
            <div className="pane-header">
              <span>Staged changes</span>
              <span className="count">{staged.length}</span>
              <button
                className="small"
                disabled={busy || staged.length === 0}
                onClick={() => run(() => api.unstageAll(repo))}
              >
                Unstage all
              </button>
            </div>
            <div className="section-scroll">
              <FileList
                files={staged}
                selectedPath={selection?.staged ? selection.path : null}
                onSelect={(f) => select(f, "staged")}
                onActivate={unstageFile}
                actions={[unstageAction]}
                onContextMenu={openMenu("staged")}
                locks={locks}
              />
              {staged.length === 0 && <div className="empty small">Nothing staged</div>}
            </div>
          </section>

          <section className="commit-box">
            <div className="commit-tabs" role="tablist" aria-label="Commit message mode">
              <button
                role="tab"
                id="commit-tab-write"
                aria-selected={!preview}
                aria-controls="commit-panel-write"
                onClick={() => {
                  focusEditor.current = true;
                  setPreview(false);
                }}
              >
                Write
              </button>
              <button
                role="tab"
                id="commit-tab-preview"
                aria-selected={preview}
                aria-controls="commit-panel-preview"
                onClick={() => setPreview(true)}
              >
                Preview
              </button>
              <span className="commit-tabs-hint">Markdown supported</span>
            </div>
            {preview ? (
              <div
                id="commit-panel-preview"
                className="commit-preview selectable"
                role="tabpanel"
                aria-labelledby="commit-tab-preview"
                tabIndex={0}
                onKeyDown={commitOnShortcut}
              >
                {message.trim() ? (
                  <CommitMessage message={message} />
                ) : (
                  <div className="empty small">Nothing to preview</div>
                )}
              </div>
            ) : (
              <div id="commit-panel-write" className="commit-editor" role="tabpanel" aria-labelledby="commit-tab-write">
                <textarea
                  ref={editorRef}
                  aria-label="Commit message"
                  placeholder="Commit message"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={commitOnShortcut}
                />
              </div>
            )}
            <div className="commit-actions">
              <label className="checkbox">
                <input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} />
                Amend last commit
              </label>
              <button
                className="primary"
                disabled={!canCommit}
                onClick={doCommit}
                title={continuing ? "Use Continue above to go on with the operation in progress" : "Ctrl/Cmd + Enter"}
              >
                {amend ? "Amend" : merging ? "Commit merge" : "Commit"}
                {staged.length > 0 ? ` ${staged.length} file${staged.length === 1 ? "" : "s"}` : ""}
              </button>
            </div>
          </section>
        </div>

        {showsEditor && conflictFile ? (
          <ConflictEditor
            repo={repo}
            file={conflictFile}
            sides={sides}
            actions={conflictActions}
            drafts={drafts.current}
            onSaved={onChanged}
            onUnavailable={(reason) => setEditorProblem({ path: conflictFile.path, reason })}
            onError={onError}
          />
        ) : (
          <DiffView
            diff={selection ? diff : null}
            error={diffError}
            title={selection ? `${selection.path}${selection.staged ? "  (staged)" : ""}` : undefined}
            actions={conflictActions}
            note={editorUnavailable}
            hunkActions={hunkActions}
            lineActions={lineActions}
            hunkActionsDisabled={busy}
          />
        )}
      </Split>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={menu.target.kind === "file" ? menu.target.file.path : `Folder ${menu.target.path}`}
          items={menuItems(menu.target, menu.list)}
          onClose={() => setMenu(null)}
        />
      )}
      {resolving && (
        <ResolveSideDialog
          files={resolving.files}
          side={resolving.side}
          sides={sides}
          onResolve={resolveWith}
          onClose={() => setResolving(null)}
        />
      )}
      {lockWarning && (
        <LockedCommitDialog locked={lockWarning} onCommit={commitNow} onClose={() => setLockWarning(null)} />
      )}
      {ignoring && <IgnoreDialog target={ignoring} onIgnore={ignore} onClose={() => setIgnoring(null)} />}
      {discarding && <DiscardDialog files={discarding} onDiscard={discardFiles} onClose={() => setDiscarding(null)} />}
    </>
  );
}
