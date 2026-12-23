import { useState } from "react";
import { FileChange, LfsLock } from "../api";
import { lockOwner, trackOptions } from "../lfs";
import { Dialog } from "./RemoteDialogs";

/** How many files the commit warning names before summing up the rest. */
const MAX_LISTED = 10;

interface TrackDialogProps {
  /** The file whose context menu asked, offering patterns for it; null asks for any pattern. */
  path: string | null;
  onTrack: (pattern: string, lockable: boolean) => void;
  onClose: () => void;
}

/** Chooses a pattern to store in Git LFS (`git lfs track`), written to the root .gitattributes. */
export function TrackDialog({ path, onTrack, onClose }: TrackDialogProps) {
  const options = path ? trackOptions(path) : [];
  const [pattern, setPattern] = useState(options[0]?.pattern ?? "");
  const [lockable, setLockable] = useState(false);
  const valid = pattern.trim().length > 0;

  return (
    <Dialog
      id="lfs-track"
      title="Store in Git LFS"
      submitLabel="Store in Git LFS"
      canSubmit={valid}
      onSubmit={() => onTrack(pattern.trim(), lockable)}
      onClose={onClose}
    >
      <p className="settings-hint">
        {path ? (
          <>
            Store <strong className="mono">{path}</strong> in Git LFS by adding a pattern to{" "}
          </>
        ) : (
          <>Store the files matching a pattern in Git LFS by adding it to </>
        )}
        <span className="mono">.gitattributes</span> in the repository root.
      </p>
      {options.length > 0 && (
        <div className="dialog-options" role="radiogroup" aria-label="What to store in Git LFS">
          {options.map((o) => (
            <label key={o.pattern} className="checkbox">
              <input type="radio" name="lfs-scope" checked={pattern === o.pattern} onChange={() => setPattern(o.pattern)} />
              {o.label}
              <span className="mono ignore-pattern">{o.pattern}</span>
            </label>
          ))}
        </div>
      )}
      <label className="settings-label ignore-pattern-label" htmlFor="lfs-pattern">
        Pattern
      </label>
      <div className="settings-row">
        <input
          id="lfs-pattern"
          className="mono"
          value={pattern}
          placeholder="*.psd"
          onChange={(e) => setPattern(e.target.value)}
          aria-invalid={!valid}
          spellCheck={false}
          autoComplete="off"
        />
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={lockable} onChange={(e) => setLockable(e.target.checked)} />
        Lockable: files must be locked before they are edited
      </label>
      <p className="settings-hint">
        Matching files are stored in Git LFS from their next commit on; commit <span className="mono">.gitattributes</span>{" "}
        along with them. Files committed before stay in the history as they are.
      </p>
    </Dialog>
  );
}

interface ForceUnlockDialogProps {
  lock: LfsLock;
  onUnlock: (lock: LfsLock) => void;
  onClose: () => void;
}

/** Confirms removing someone else's lock. */
export function ForceUnlockDialog({ lock, onUnlock, onClose }: ForceUnlockDialogProps) {
  const owner = lockOwner(lock);
  return (
    <Dialog
      id="lfs-force-unlock"
      title="Force Unlock"
      submitLabel="Force Unlock"
      danger
      canSubmit
      onSubmit={() => onUnlock(lock)}
      onClose={onClose}
    >
      <p className="settings-hint">
        <strong className="mono">{lock.path}</strong> is locked by {owner}. Remove the lock anyway?
      </p>
      <p className="settings-hint warning-text" role="note">
        Anyone can then push changes to it, and {owner}'s changes may conflict with them. Make sure {owner} is done
        with the file.
      </p>
    </Dialog>
  );
}

interface LockedCommitDialogProps {
  locked: { file: FileChange; lock: LfsLock }[];
  onCommit: () => void;
  onClose: () => void;
}

/** Warns before committing changes to files that someone else has locked. */
export function LockedCommitDialog({ locked, onCommit, onClose }: LockedCommitDialogProps) {
  const listed = locked.slice(0, MAX_LISTED);
  const one = locked.length === 1;
  return (
    <Dialog
      id="lfs-locked-commit"
      title="Files Locked by Others"
      submitLabel="Commit Anyway"
      canSubmit
      onSubmit={onCommit}
      onClose={onClose}
    >
      <p className="settings-hint">
        {one ? "Someone else has locked a file" : "Someone else has locked files"} you are about to commit:
      </p>
      <ul className="discard-list">
        {listed.map(({ file, lock }) => (
          <li key={file.path}>
            {file.path} <span className="lock-owner">— locked by {lockOwner(lock)}</span>
          </li>
        ))}
        {locked.length > listed.length && <li className="more">and {locked.length - listed.length} more</li>}
      </ul>
      <p className="settings-hint warning-text" role="note">
        Git LFS refuses to push changes to {one ? "this file" : "these files"} while {one ? "it is" : "they are"}{" "}
        locked, and they may conflict with the changes of whoever locked {one ? "it" : "them"}.
      </p>
    </Dialog>
  );
}
