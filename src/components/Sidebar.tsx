import { Fragment, MouseEvent, ReactNode, useCallback, useState } from "react";
import { Branch, Branches, LfsInfo, LfsLock, LfsPattern, Remote, Stash } from "../api";
import { SwitchTarget, targetForRemote } from "../branches";
import { BranchTreeNode, buildBranchTree } from "../branchTree";
import { lfsInstalled, lockOwner, lockTitle, patternLabel } from "../lfs";
import { groupRemoteBranches } from "../remote";
import { formatTrack, fullDate, relativeTime } from "../util";
import { ContextMenu, MenuEntry, MenuItem, SEPARATOR } from "./ContextMenu";
import { Chevron } from "./Chevron";
import { LockMark } from "./FileList";
import { FolderIcon } from "./FolderIcon";

export type View = "changes" | "history" | "stash";

interface SidebarProps {
  view: View;
  onView: (v: View) => void;
  changeCount: number;
  branches: Branches | null;
  onSwitch: (target: SwitchTarget) => void;
  /** Asks to delete a local branch; the owner confirms. */
  onDelete: (branch: Branch) => void;
  stashes: Stash[] | null;
  /** The stash shown in the stash view. */
  selectedStash: string | null;
  onSelectStash: (stash: Stash) => void;
  /** Why stashes can't be applied right now; null when they can. */
  applyBlocked: string | null;
  onApplyStash: (stash: Stash, pop: boolean) => void;
  /** Asks to delete a stash; the owner confirms. */
  onDropStash: (stash: Stash) => void;
  /** Asks for a new remote. */
  onAddRemote: () => void;
  onFetchRemote: (remote: Remote) => void;
  /** Asks for a remote's new URL, or its new name. */
  onEditRemote: (remote: Remote, field: "url" | "name") => void;
  /** Asks to remove a remote; the owner confirms. */
  onRemoveRemote: (remote: Remote) => void;
  /** Asks to merge a branch, e.g. "origin/feature", into the current branch. */
  onMerge: (name: string) => void;
  /** Why nothing can be merged into the current branch right now; null when it can. */
  mergeBlocked: string | null;
  onCopyName: (name: string) => void;
  /** Asks to delete a remote branch on its remote; the owner confirms. */
  onDeleteRemoteBranch: (branch: Branch) => void;
  onPushTag: (tag: Branch, remote: string) => void;
  /** Asks for the name of a new branch starting at `start`, a local or remote branch. */
  onCreateBranchFrom: (start: string) => void;
  /** Asks for a local branch's new name. */
  onRenameBranch: (branch: Branch) => void;
  /** Asks which remote branch a local branch tracks. */
  onSetUpstream: (branch: Branch) => void;
  onClearUpstream: (branch: Branch) => void;
  /** Asks to delete a tag; the owner confirms. */
  onDeleteTag: (tag: Branch) => void;
  /** Asks to delete a tag on a remote; the owner confirms and asks which remote. */
  onDeleteRemoteTag: (tag: Branch) => void;
  /** Git LFS in this repository; the Git LFS group shows when it stores files there or has locks. */
  lfs?: LfsInfo | null;
  /** The locked files, null until they were loaded. */
  locks?: LfsLock[] | null;
  /** Why the locks couldn't be loaded, e.g. the server doesn't support them. */
  locksError?: string | null;
  locksLoading?: boolean;
  lfsHandlers?: LfsHandlers;
}

/** What the Git LFS group can ask for; the owner runs it. */
export interface LfsHandlers {
  /** Asks for a pattern to store in Git LFS. */
  onTrack: () => void;
  onUntrack: (pattern: LfsPattern) => void;
  /** Asks which file to lock. */
  onLockFile: () => void;
  /** Unlocks the user's own lock, or asks before removing someone else's. */
  onUnlock: (lock: LfsLock) => void;
  onRefreshLocks: () => void;
}

/** Checking out a tag: its commit, without a branch. */
const tagTarget = (tag: Branch): SwitchTarget => ({ kind: "commit", name: `refs/tags/${tag.name}` });

/** Left padding of a tree row, in pixels: `base` for top-level rows, deeper rows indented further. */
const indentOf = (base: number, depth: number) => base + depth * 14;

/** A set of collapsed keys with a toggle; everything not in it is expanded. */
function useCollapsed(): [Set<string>, (key: string) => void] {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = useCallback(
    (key: string) =>
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    [],
  );
  return [collapsed, toggle];
}

interface BranchTreeProps<T> {
  nodes: BranchTreeNode<T>[];
  /** Left padding of top-level branch rows, in pixels. */
  indent: number;
  depth?: number;
  /** Folder paths (with `keyPrefix`) that are collapsed. */
  collapsed: Set<string>;
  onToggle: (key: string) => void;
  /** Distinguishes the folders of different trees sharing `collapsed`. */
  keyPrefix?: string;
  keyOf: (item: T) => string;
  /** Renders a branch row; `name` is its last path segment, `padding` its left padding. */
  renderLeaf: (item: T, name: string, padding: number) => ReactNode;
}

/** Branches nested in collapsible folders by the segments of their names, e.g. "ftr/gitignore". */
function BranchTree<T>({ nodes, indent, depth = 0, collapsed, onToggle, keyPrefix = "", keyOf, renderLeaf }: BranchTreeProps<T>) {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === "leaf") return <Fragment key={keyOf(node.item)}>{renderLeaf(node.item, node.name, indentOf(indent, depth))}</Fragment>;
        const key = `${keyPrefix}${node.path}/`;
        const expanded = !collapsed.has(key);
        return (
          <li key={`folder:${node.path}`} className="branch-folder">
            <button
              className="folder-row"
              aria-expanded={expanded}
              aria-label={node.name}
              title={`${node.path}/`}
              style={{ paddingLeft: indentOf(indent, depth) - 4 }}
              onClick={() => onToggle(key)}
            >
              <Chevron open={expanded} />
              <FolderIcon open={expanded} />
              <span className="branch-name">{node.name}</span>
              <span className="folder-count">{node.count}</span>
            </button>
            {expanded && (
              <ul aria-label={`Branches in ${node.path}`}>
                <BranchTree
                  nodes={node.children}
                  indent={indent}
                  depth={depth + 1}
                  collapsed={collapsed}
                  onToggle={onToggle}
                  keyPrefix={keyPrefix}
                  keyOf={keyOf}
                  renderLeaf={renderLeaf}
                />
              </ul>
            )}
          </li>
        );
      })}
    </>
  );
}

interface RemotesGroupProps {
  branches: Branches;
  onActivate: (b: Branch) => void;
  onAdd: () => void;
  onBranchMenu: (b: Branch, e: MouseEvent) => void;
  /** Right-click on the group's title. */
  onGroupMenu: (e: MouseEvent) => void;
  onRemoteMenu: (remote: Remote, e: MouseEvent) => void;
}

/** The remotes, each with its remote branches; right-click a remote to fetch, edit or remove it. */
function RemotesGroup({ branches, onActivate, onAdd, onBranchMenu, onGroupMenu, onRemoteMenu }: RemotesGroupProps) {
  const [open, setOpen] = useState(false);
  // Remotes and their folders are expanded unless collapsed.
  const [collapsed, toggle] = useCollapsed();
  const [collapsedFolders, toggleFolder] = useCollapsed();
  const groups = groupRemoteBranches(branches.remote, branches.remotes);

  return (
    <div className="branch-group">
      <div
        className="group-header"
        onContextMenu={(e) => {
          e.preventDefault();
          onGroupMenu(e);
        }}
      >
        <button className="group-title" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Chevron open={open} />
          Remotes
          <span className="count">{groups.length}</span>
        </button>
        <button className="group-add" aria-label="Add Remote…" title="Add Remote…" onClick={onAdd}>
          +
        </button>
      </div>
      {open && (
        <ul>
          {groups.map(({ remote, url, branches: items }) => {
            const expanded = !collapsed.has(remote);
            const known = url !== null ? { name: remote, url } : null;
            return (
              <li key={remote} className="remote-group">
                <button
                  className="remote-row"
                  aria-expanded={expanded}
                  title={url ?? "This remote no longer exists"}
                  onClick={() => toggle(remote)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (known) onRemoteMenu(known, e);
                  }}
                >
                  <Chevron open={expanded} />
                  <span className="branch-name">{remote}</span>
                </button>
                {expanded && (
                  <ul aria-label={`Branches on ${remote}`}>
                    {items.length === 0 && <li className="empty-remote">No branches fetched</li>}
                    <BranchTree
                      nodes={buildBranchTree(items, (i) => i.shortName)}
                      indent={40}
                      collapsed={collapsedFolders}
                      onToggle={toggleFolder}
                      keyPrefix={`${remote}\0`}
                      keyOf={(i) => i.branch.name}
                      renderLeaf={({ branch: b }, name, padding) => (
                        <li
                          key={b.name}
                          style={{ paddingLeft: padding }}
                          onDoubleClick={() => onActivate(b)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            onBranchMenu(b, e);
                          }}
                          title={`${b.name}\nDouble-click to switch to a local branch tracking this one`}
                        >
                          <span className="branch-name">{name}</span>
                        </li>
                      )}
                    />
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

interface LfsGroupProps {
  lfs: LfsInfo | null;
  locks: LfsLock[] | null;
  locksError: string | null;
  locksLoading: boolean;
  handlers: LfsHandlers;
  onCopy: (text: string) => void;
}

/** The patterns stored in Git LFS and the locked files; right-click them to untrack or unlock. */
function LfsGroup({ lfs, locks, locksError, locksLoading, handlers, onCopy }: LfsGroupProps) {
  const [open, setOpen] = useState(true);
  const [collapsed, toggle] = useCollapsed();
  const [menu, setMenu] = useState<{ items: MenuEntry[]; label: string; x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const installed = lfsInstalled(lfs);
  const notInstalled = "Git LFS isn't installed";
  const patterns = lfs?.patterns ?? [];
  const lockList = locks ?? [];

  const openMenu = (e: MouseEvent, label: string, items: MenuEntry[]) => {
    e.preventDefault();
    setMenu({ items, label, x: e.clientX, y: e.clientY });
  };
  const groupItems = (): MenuEntry[] => [
    { label: "Track Pattern…", disabled: !installed, title: installed ? undefined : notInstalled, onSelect: handlers.onTrack },
    { label: "Lock File…", disabled: !installed, title: installed ? undefined : notInstalled, onSelect: handlers.onLockFile },
    { label: "Refresh Locks", disabled: !installed || locksLoading, onSelect: handlers.onRefreshLocks },
  ];
  const patternItems = (p: LfsPattern): MenuEntry[] => [
    {
      label: "Stop Storing in Git LFS",
      disabled: !installed,
      title: installed ? `Remove it from ${p.source}` : notInstalled,
      onSelect: () => handlers.onUntrack(p),
    },
    { label: "Copy Pattern", onSelect: () => onCopy(p.pattern) },
  ];
  const lockItems = (lock: LfsLock): MenuEntry[] => [
    lock.ours
      ? { label: "Unlock", onSelect: () => handlers.onUnlock(lock) }
      : { label: "Force Unlock…", danger: true, title: lockTitle(lock), onSelect: () => handlers.onUnlock(lock) },
    { label: "Copy Path", onSelect: () => onCopy(lock.path) },
  ];

  return (
    <div className="branch-group">
      <div className="group-header" onContextMenu={(e) => openMenu(e, "Git LFS", groupItems())}>
        <button className="group-title" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Chevron open={open} />
          Git LFS
        </button>
        <button
          className="group-add"
          aria-label="Track Pattern…"
          title={installed ? "Store files matching a pattern in Git LFS" : notInstalled}
          disabled={!installed}
          onClick={handlers.onTrack}
        >
          +
        </button>
      </div>
      {open && (
        <ul>
          <li className="remote-group">
            <button
              className="remote-row"
              aria-expanded={!collapsed.has("patterns")}
              title="Files matching these patterns are stored in Git LFS"
              onClick={() => toggle("patterns")}
              onContextMenu={(e) => openMenu(e, "Git LFS", groupItems())}
            >
              <Chevron open={!collapsed.has("patterns")} />
              <span className="branch-name">Tracked patterns</span>
              <span className="folder-count">{patterns.length}</span>
            </button>
            {!collapsed.has("patterns") && (
              <ul aria-label="Patterns stored in Git LFS">
                {patterns.length === 0 && <li className="empty-remote">No patterns</li>}
                {patterns.map((p) => (
                  <li
                    key={`${p.source}\0${p.pattern}`}
                    className="lfs-pattern"
                    title={`${p.pattern} in ${p.source}${p.lockable ? "\nLockable: lock files before editing them" : ""}`}
                    onContextMenu={(e) => openMenu(e, `Pattern ${p.pattern}`, patternItems(p))}
                  >
                    <span className="branch-name mono">{patternLabel(p)}</span>
                    {p.lockable && <span className="lfs-lockable">lockable</span>}
                  </li>
                ))}
              </ul>
            )}
          </li>
          <li className="remote-group">
            <button
              className="remote-row"
              aria-expanded={!collapsed.has("locks")}
              title="Files locked through Git LFS"
              onClick={() => toggle("locks")}
              onContextMenu={(e) => openMenu(e, "Git LFS", groupItems())}
            >
              <Chevron open={!collapsed.has("locks")} />
              <span className="branch-name">Locked files</span>
              {locksLoading ? (
                <span className="spinner lfs-spinner" role="img" aria-label="Loading locks" />
              ) : (
                <span className="folder-count">{locks ? lockList.length : "–"}</span>
              )}
            </button>
            {!collapsed.has("locks") && (
              <ul aria-label="Files locked through Git LFS">
                {locksError ? (
                  <li className="empty-remote" title={locksError}>
                    Locks unavailable
                  </li>
                ) : (
                  locks && lockList.length === 0 && <li className="empty-remote">No locked files</li>
                )}
                {lockList.map((lock) => (
                  <li
                    key={lock.id}
                    className="lfs-lock"
                    title={`${lock.path}\n${lockTitle(lock)}${lock.lockedAt ? ` on ${new Date(lock.lockedAt).toLocaleString()}` : ""}`}
                    onContextMenu={(e) => openMenu(e, `Lock ${lock.path}`, lockItems(lock))}
                  >
                    <LockMark lock={lock} />
                    <span className="branch-name">{lock.path}</span>
                    <span className="stash-time">{lockOwner(lock)}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        </ul>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} label={menu.label} items={menu.items} onClose={closeMenu} />}
    </div>
  );
}

interface StashGroupProps {
  stashes: Stash[];
  selected: string | null;
  onSelect: (stash: Stash) => void;
  onMenu: (stash: Stash, e: MouseEvent) => void;
}

/** The stashes, newest first; click one to see its changes, right-click to apply or delete it. */
function StashGroup({ stashes, selected, onSelect, onMenu }: StashGroupProps) {
  const [open, setOpen] = useState(true);
  return (
    <div className="branch-group">
      <button className="group-title" onClick={() => setOpen(!open)}>
        <Chevron open={open} />
        Stashes
        <span className="count">{stashes.length}</span>
      </button>
      {open && (
        <ul>
          {stashes.map((s) => (
            <li
              key={s.sha}
              className={s.sha === selected ? "selected" : undefined}
              onClick={() => onSelect(s)}
              onContextMenu={(e) => onMenu(s, e)}
              title={`${s.message}\nstash@{${s.index}}${s.branch ? ` on ${s.branch}` : ""}, ${fullDate(s.time)}`}
            >
              <span className="branch-name">{s.message}</span>
              <span className="stash-time">{relativeTime(s.time)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BranchGroup({
  title,
  items,
  onActivate,
  activateHint,
  onMenu,
  defaultOpen = true,
}: {
  title: string;
  items: Branch[];
  onActivate?: (b: Branch) => void;
  activateHint?: string;
  /** Right-click on a branch. */
  onMenu?: (b: Branch, e: MouseEvent) => void;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [collapsed, toggle] = useCollapsed();
  return (
    <div className="branch-group">
      <button className="group-title" onClick={() => setOpen(!open)}>
        <Chevron open={open} />
        {title}
        <span className="count">{items.length}</span>
      </button>
      {open && (
        <ul>
          <BranchTree
            nodes={buildBranchTree(items, (b) => b.name)}
            indent={24}
            collapsed={collapsed}
            onToggle={toggle}
            keyOf={(b) => b.name}
            renderLeaf={(b, name, padding) => (
              <li
                key={b.name}
                className={b.current ? "current" : undefined}
                style={{ paddingLeft: padding }}
                onDoubleClick={() => onActivate?.(b)}
                onContextMenu={onMenu && ((e) => onMenu(b, e))}
                title={[
                  [b.name, b.upstream && `→ ${b.upstream}`, b.track].filter(Boolean).join("  "),
                  !b.current && activateHint,
                ]
                  .filter(Boolean)
                  .join("\n")}
              >
                <span className="branch-name">{name}</span>
                {b.track && <span className="track">{formatTrack(b.track)}</span>}
              </li>
            )}
          />
        </ul>
      )}
    </div>
  );
}

export function Sidebar({
  view,
  onView,
  changeCount,
  branches,
  onSwitch,
  onDelete,
  stashes,
  selectedStash,
  onSelectStash,
  applyBlocked,
  onApplyStash,
  onDropStash,
  onAddRemote,
  onFetchRemote,
  onEditRemote,
  onRemoveRemote,
  onMerge,
  mergeBlocked,
  onCopyName,
  onDeleteRemoteBranch,
  onPushTag,
  onCreateBranchFrom,
  onRenameBranch,
  onSetUpstream,
  onClearUpstream,
  onDeleteTag,
  onDeleteRemoteTag,
  lfs = null,
  locks = null,
  locksError = null,
  locksLoading = false,
  lfsHandlers,
}: SidebarProps) {
  const [remoteBranchMenu, setRemoteBranchMenu] = useState<{ branch: Branch; x: number; y: number } | null>(null);
  const closeRemoteBranchMenu = useCallback(() => setRemoteBranchMenu(null), []);
  const [menu, setMenu] = useState<{ branch: Branch; x: number; y: number } | null>(null);
  // A remote's menu, or with no remote the Remotes group's.
  const [remoteMenu, setRemoteMenu] = useState<{ remote: Remote | null; x: number; y: number } | null>(null);
  const closeRemoteMenu = useCallback(() => setRemoteMenu(null), []);
  const [stashMenu, setStashMenu] = useState<{ stash: Stash; x: number; y: number } | null>(null);
  const [tagMenu, setTagMenu] = useState<{ tag: Branch; x: number; y: number } | null>(null);
  const closeTagMenu = useCallback(() => setTagMenu(null), []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const closeStashMenu = useCallback(() => setStashMenu(null), []);

  /** Whether the current branch is the local branch a remote branch would switch to. */
  function checkedOut(b: Branch): boolean {
    if (!branches) return false;
    const target = targetForRemote(branches, b);
    return target.kind === "local" && branches.local.some((l) => l.name === target.name && l.current);
  }

  function remoteBranchMenuItems(b: Branch): MenuItem[] {
    const current = branches?.local.find((l) => l.current)?.name;
    const isCurrent = checkedOut(b);
    return [
      {
        label: "Checkout",
        disabled: isCurrent,
        title: isCurrent ? "The current branch tracks this one" : "Switch to a local branch tracking this one",
        onSelect: () => branches && onSwitch(targetForRemote(branches, b)),
      },
      { label: "New Branch from Here…", onSelect: () => onCreateBranchFrom(b.name) },
      {
        label: current ? `Merge into ${current}…` : "Merge into Current Branch…",
        disabled: !!mergeBlocked,
        title: mergeBlocked ?? undefined,
        onSelect: () => onMerge(b.name),
      },
      { label: "Copy Name", onSelect: () => onCopyName(b.name) },
      { label: "Delete Remote Branch…", danger: true, onSelect: () => onDeleteRemoteBranch(b) },
    ];
  }

  function tagMenuItems(tag: Branch): MenuEntry[] {
    const remotes = branches?.remotes ?? [];
    const noRemotes = "This repository has no remotes";
    return [
      { label: "Check Out", onSelect: () => onSwitch(tagTarget(tag)) },
      SEPARATOR,
      ...(remotes.length > 0
        ? remotes.map((r) => ({ label: `Push to ${r.name}`, onSelect: () => onPushTag(tag, r.name) }))
        : [{ label: "Push", disabled: true, title: noRemotes, onSelect: () => {} }]),
      { label: "Copy Name", onSelect: () => onCopyName(tag.name) },
      SEPARATOR,
      { label: "Delete Tag…", danger: true, onSelect: () => onDeleteTag(tag) },
      {
        label: "Delete on Remote…",
        danger: true,
        disabled: remotes.length === 0,
        title: remotes.length === 0 ? noRemotes : undefined,
        onSelect: () => onDeleteRemoteTag(tag),
      },
    ];
  }

  function remoteMenuItems(remote: Remote | null): MenuItem[] {
    if (!remote) return [{ label: "Add Remote…", onSelect: onAddRemote }];
    return [
      { label: "Fetch", onSelect: () => onFetchRemote(remote) },
      { label: "Edit URL…", onSelect: () => onEditRemote(remote, "url") },
      { label: "Rename…", onSelect: () => onEditRemote(remote, "name") },
      { label: "Remove…", danger: true, onSelect: () => onRemoveRemote(remote) },
      { label: "Add Remote…", onSelect: onAddRemote },
    ];
  }

  return (
    <nav className="sidebar">
      <div className="nav-items">
        <button className={view === "changes" ? "active" : undefined} onClick={() => onView("changes")}>
          Local changes
          {changeCount > 0 && <span className="count accent">{changeCount}</span>}
        </button>
        <button className={view === "history" ? "active" : undefined} onClick={() => onView("history")}>
          All commits
        </button>
      </div>
      {branches && (
        <div className="branch-tree">
          <BranchGroup
            title="Branches"
            items={branches.local}
            onActivate={(b) => !b.current && onSwitch({ kind: "local", name: b.name })}
            activateHint="Double-click to switch to this branch"
            onMenu={(branch, e) => {
              e.preventDefault();
              setMenu({ branch, x: e.clientX, y: e.clientY });
            }}
          />
          <RemotesGroup
            branches={branches}
            onActivate={(b) => {
              if (!checkedOut(b)) onSwitch(targetForRemote(branches, b));
            }}
            onBranchMenu={(branch, e) => setRemoteBranchMenu({ branch, x: e.clientX, y: e.clientY })}
            onAdd={onAddRemote}
            onGroupMenu={(e) => setRemoteMenu({ remote: null, x: e.clientX, y: e.clientY })}
            onRemoteMenu={(remote, e) => setRemoteMenu({ remote, x: e.clientX, y: e.clientY })}
          />
          <BranchGroup
            title="Tags"
            items={branches.tags}
            defaultOpen={false}
            onActivate={(tag) => onSwitch(tagTarget(tag))}
            activateHint="Double-click to check out this tag"
            onMenu={(tag, e) => {
              e.preventDefault();
              setTagMenu({ tag, x: e.clientX, y: e.clientY });
            }}
          />
          {lfsHandlers && ((lfs?.patterns.length ?? 0) > 0 || (locks?.length ?? 0) > 0) && (
            <LfsGroup
              lfs={lfs}
              locks={locks}
              locksError={locksError}
              locksLoading={locksLoading}
              handlers={lfsHandlers}
              onCopy={onCopyName}
            />
          )}
          {stashes && stashes.length > 0 && (
            <StashGroup
              stashes={stashes}
              selected={view === "stash" ? selectedStash : null}
              onSelect={onSelectStash}
              onMenu={(stash, e) => {
                e.preventDefault();
                setStashMenu({ stash, x: e.clientX, y: e.clientY });
              }}
            />
          )}
        </div>
      )}
      {stashMenu && (
        <ContextMenu
          x={stashMenu.x}
          y={stashMenu.y}
          label={`Stash ${stashMenu.stash.message}`}
          items={[
            {
              label: "Apply Stash",
              disabled: !!applyBlocked,
              title: applyBlocked ?? undefined,
              onSelect: () => onApplyStash(stashMenu.stash, false),
            },
            {
              label: "Pop Stash",
              disabled: !!applyBlocked,
              title: applyBlocked ?? "Apply the changes and delete the stash",
              onSelect: () => onApplyStash(stashMenu.stash, true),
            },
            { label: "Delete Stash…", danger: true, onSelect: () => onDropStash(stashMenu.stash) },
          ]}
          onClose={closeStashMenu}
        />
      )}
      {remoteBranchMenu && (
        <ContextMenu
          x={remoteBranchMenu.x}
          y={remoteBranchMenu.y}
          label={`Remote branch ${remoteBranchMenu.branch.name}`}
          items={remoteBranchMenuItems(remoteBranchMenu.branch)}
          onClose={closeRemoteBranchMenu}
        />
      )}
      {tagMenu && (
        <ContextMenu
          x={tagMenu.x}
          y={tagMenu.y}
          label={`Tag ${tagMenu.tag.name}`}
          items={tagMenuItems(tagMenu.tag)}
          onClose={closeTagMenu}
        />
      )}
      {remoteMenu && (
        <ContextMenu
          x={remoteMenu.x}
          y={remoteMenu.y}
          label={remoteMenu.remote ? `Remote ${remoteMenu.remote.name}` : "Remotes"}
          items={remoteMenuItems(remoteMenu.remote)}
          onClose={closeRemoteMenu}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`Branch ${menu.branch.name}`}
          items={[
            {
              label: "Checkout",
              disabled: menu.branch.current,
              title: menu.branch.current ? "This is the current branch" : undefined,
              onSelect: () => onSwitch({ kind: "local", name: menu.branch.name }),
            },
            { label: "New Branch from Here…", onSelect: () => onCreateBranchFrom(menu.branch.name) },
            { label: "Rename…", onSelect: () => onRenameBranch(menu.branch) },
            SEPARATOR,
            {
              label: "Set Upstream…",
              title: menu.branch.upstream ? `Tracks ${menu.branch.upstream}` : "Tracks no remote branch",
              onSelect: () => onSetUpstream(menu.branch),
            },
            ...(menu.branch.upstream
              ? [{ label: "Clear Upstream", onSelect: () => onClearUpstream(menu.branch) }]
              : []),
            SEPARATOR,
            {
              label: "Delete Branch…",
              danger: true,
              disabled: menu.branch.current,
              title: menu.branch.current ? "Switch to another branch before deleting this one" : undefined,
              onSelect: () => onDelete(menu.branch),
            },
          ]}
          onClose={closeMenu}
        />
      )}
    </nav>
  );
}
