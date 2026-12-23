import { LfsState } from "../lfs";

interface LfsBannerProps {
  /** Only "missing" and "not-set-up" show a banner. */
  state: LfsState;
  busy: boolean;
  /** Runs `git lfs install` and downloads the files stored in Git LFS. */
  onSetUp: () => void;
  onDismiss: () => void;
}

/**
 * Says when a repository stores files in Git LFS but Git LFS can't handle them: it isn't installed,
 * or it was never set up for the user. Its files are then checked out as small pointer files.
 */
export function LfsBanner({ state, busy, onSetUp, onDismiss }: LfsBannerProps) {
  if (state !== "missing" && state !== "not-set-up") return null;
  return (
    <div className="operation-banner lfs-banner" role="status">
      <div className="operation-text">
        {state === "missing" ? (
          <>
            <strong>Git LFS isn't installed</strong>
            <span>
              This repository stores files in Git LFS. Without it, they are checked out as small pointer files instead of
              the files, and changes to them aren't stored correctly. Install Git LFS from git-lfs.com and run{" "}
              <span className="mono">git lfs install</span>, then refresh.
            </span>
          </>
        ) : (
          <>
            <strong>Git LFS isn't set up</strong>
            <span>
              This repository stores files in Git LFS, but Git LFS was never set up for your user account, so they may be
              checked out as small pointer files. Setting it up runs <span className="mono">git lfs install</span> and
              downloads the files.
            </span>
          </>
        )}
      </div>
      {state === "not-set-up" && (
        <button
          className="small primary"
          disabled={busy}
          title="Run git lfs install, which configures Git LFS for your user account, and download the files"
          onClick={onSetUp}
        >
          Set Up Git LFS
        </button>
      )}
      <button className="small" onClick={onDismiss} title="Hide this message until the repository is opened again">
        Dismiss
      </button>
    </div>
  );
}
