import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Branches, LfsInfo, LfsLock } from "../api";
import { file } from "../test/tauri";
import { LfsBanner } from "./LfsBanner";
import { ForceUnlockDialog, LockedCommitDialog, TrackDialog } from "./LfsDialogs";
import { Sidebar } from "./Sidebar";

const lock = (path: string, ours: boolean): LfsLock => ({
  id: `id-${path}`,
  path,
  owner: ours ? "me" : "Ada",
  lockedAt: "2024-01-01T00:00:00Z",
  ours,
});

describe("TrackDialog", () => {
  it("offers patterns for a file, starting with its extension", async () => {
    const onTrack = vi.fn();
    render(<TrackDialog path="art/cover.psd" onTrack={onTrack} onClose={vi.fn()} />);
    const pattern = screen.getByRole("textbox", { name: "Pattern" });
    expect(pattern).toHaveValue("*.psd");
    await userEvent.click(screen.getByRole("radio", { name: /Only this file/ }));
    expect(pattern).toHaveValue("art/cover.psd");
    await userEvent.click(screen.getByRole("checkbox", { name: /Lockable/ }));
    await userEvent.click(screen.getByRole("button", { name: "Store in Git LFS" }));
    expect(onTrack).toHaveBeenCalledWith("art/cover.psd", true);
  });

  it("asks for any pattern and refuses an empty one", async () => {
    const onTrack = vi.fn();
    render(<TrackDialog path={null} onTrack={onTrack} onClose={vi.fn()} />);
    expect(screen.queryByRole("radio")).toBeNull();
    const submit = screen.getByRole("button", { name: "Store in Git LFS" });
    expect(submit).toBeDisabled();
    await userEvent.type(screen.getByRole("textbox", { name: "Pattern" }), " *.blend {Enter}");
    expect(onTrack).toHaveBeenCalledWith("*.blend", false);
  });
});

describe("ForceUnlockDialog", () => {
  it("names who holds the lock before removing it", async () => {
    const onUnlock = vi.fn();
    const theirs = lock("a.psd", false);
    render(<ForceUnlockDialog lock={theirs} onUnlock={onUnlock} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("a.psd is locked by Ada");
    await userEvent.click(screen.getByRole("button", { name: "Force Unlock" }));
    expect(onUnlock).toHaveBeenCalledWith(theirs);
  });
});

describe("LockedCommitDialog", () => {
  it("lists only the first files", () => {
    const locked = Array.from({ length: 12 }, (_, i) => ({ file: file(`f${i}.psd`), lock: lock(`f${i}.psd`, false) }));
    render(<LockedCommitDialog locked={locked} onCommit={vi.fn()} onClose={vi.fn()} />);
    const items = within(screen.getByRole("dialog")).getAllByRole("listitem");
    expect(items).toHaveLength(11);
    expect(items[10]).toHaveTextContent("and 2 more");
  });
});

describe("LfsBanner", () => {
  it("explains a missing Git LFS without offering to set it up", () => {
    render(<LfsBanner state="missing" busy={false} onSetUp={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("Git LFS isn't installed");
    expect(screen.queryByRole("button", { name: "Set Up Git LFS" })).toBeNull();
  });

  it("offers to set up an installed Git LFS", async () => {
    const onSetUp = vi.fn();
    const onDismiss = vi.fn();
    render(<LfsBanner state="not-set-up" busy={false} onSetUp={onSetUp} onDismiss={onDismiss} />);
    await userEvent.click(screen.getByRole("button", { name: "Set Up Git LFS" }));
    expect(onSetUp).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalled();
  });

  it("shows nothing when Git LFS is ready or unused", () => {
    const { container } = render(<LfsBanner state="ready" busy={false} onSetUp={vi.fn()} onDismiss={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("Sidebar's Git LFS group", () => {
  const branches: Branches = { local: [], remote: [], tags: [], remotes: [] };
  const lfs: LfsInfo = {
    version: "3.4.0",
    setUp: true,
    patterns: [
      { pattern: "*.psd", source: ".gitattributes", lockable: false },
      { pattern: "*.blend", source: "art/.gitattributes", lockable: true },
    ],
  };

  function setup(props: Partial<Parameters<typeof Sidebar>[0]> = {}) {
    const lfsHandlers = {
      onTrack: vi.fn(),
      onUntrack: vi.fn(),
      onLockFile: vi.fn(),
      onUnlock: vi.fn(),
      onRefreshLocks: vi.fn(),
    };
    const onCopyName = vi.fn();
    const noop = vi.fn();
    render(
      <Sidebar
        view="changes"
        onView={noop}
        changeCount={0}
        branches={branches}
        onSwitch={noop}
        onDelete={noop}
        stashes={[]}
        selectedStash={null}
        onSelectStash={noop}
        applyBlocked={null}
        onApplyStash={noop}
        onDropStash={noop}
        onAddRemote={noop}
        onFetchRemote={noop}
        onEditRemote={noop}
        onRemoveRemote={noop}
        onMerge={noop}
        mergeBlocked={null}
        onCopyName={onCopyName}
        onDeleteRemoteBranch={noop}
        onPushTag={noop}
        onCreateBranchFrom={noop}
        onRenameBranch={noop}
        onSetUpstream={noop}
        onClearUpstream={noop}
        onDeleteTag={noop}
        onDeleteRemoteTag={noop}
        lfs={lfs}
        locks={[lock("a.psd", false), lock("b.psd", true)]}
        lfsHandlers={lfsHandlers}
        {...props}
      />,
    );
    return { lfsHandlers, onCopyName };
  }

  it("lists the tracked patterns and the locked files with their owners", () => {
    setup();
    const patterns = screen.getByRole("list", { name: "Patterns stored in Git LFS" });
    expect(within(patterns).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["*.psd", "art/*.blendlockable"]);
    const locks = screen.getByRole("list", { name: "Files locked through Git LFS" });
    expect(within(locks).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["a.psdAda", "b.psdyou"]);
  });

  it("untracks a pattern and unlocks files from their context menus", async () => {
    const { lfsHandlers, onCopyName } = setup();
    fireEvent.contextMenu(screen.getByText("art/*.blend"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Stop Storing in Git LFS" }));
    expect(lfsHandlers.onUntrack).toHaveBeenCalledWith(lfs.patterns[1]);

    fireEvent.contextMenu(screen.getByText("a.psd"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Force Unlock…" }));
    expect(lfsHandlers.onUnlock).toHaveBeenCalledWith(expect.objectContaining({ path: "a.psd", ours: false }));
    fireEvent.contextMenu(screen.getByText("b.psd"));
    expect(screen.queryByRole("menuitem", { name: "Force Unlock…" })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Copy Path" }));
    expect(onCopyName).toHaveBeenCalledWith("b.psd");
  });

  it("tracks patterns, locks files and refreshes locks from the group", async () => {
    const { lfsHandlers } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Track Pattern…" }));
    expect(lfsHandlers.onTrack).toHaveBeenCalled();
    fireEvent.contextMenu(screen.getByRole("button", { name: /Git LFS/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Lock File…" }));
    expect(lfsHandlers.onLockFile).toHaveBeenCalled();
    fireEvent.contextMenu(screen.getByRole("button", { name: /Git LFS/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Refresh Locks" }));
    expect(lfsHandlers.onRefreshLocks).toHaveBeenCalled();
  });

  it("says when the locks couldn't be loaded, and hides the group without Git LFS", () => {
    setup({ locks: null, locksError: "Locking isn't supported" });
    expect(screen.getByTitle("Locking isn't supported")).toHaveTextContent("Locks unavailable");
  });

  it("is hidden for repositories that don't use Git LFS", () => {
    setup({ lfs: { ...lfs, patterns: [] }, locks: null });
    expect(screen.queryByText("Git LFS")).toBeNull();
  });

  it("can't track or lock without Git LFS installed", () => {
    setup({ lfs: { ...lfs, version: null }, locks: null });
    expect(screen.getByRole("button", { name: "Track Pattern…" })).toBeDisabled();
  });
});
