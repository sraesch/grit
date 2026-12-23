import { FileChange, LfsInfo, LfsLock } from "./api";

/**
 * How ready a repository is for Git LFS: it doesn't use it, Git LFS isn't installed, it is installed
 * but `git lfs install` never ran, or everything is in place.
 */
export type LfsState = "unused" | "missing" | "not-set-up" | "ready";

export function lfsState(info: LfsInfo | null): LfsState {
  if (!info || info.patterns.length === 0) return "unused";
  if (!info.version) return "missing";
  return info.setUp ? "ready" : "not-set-up";
}

/** Whether patterns can be tracked and files locked: Git LFS is installed. */
export const lfsInstalled = (info: LfsInfo | null) => !!info?.version;

export interface TrackOption {
  /** Describes what the pattern matches, e.g. "All .psd files". */
  label: string;
  pattern: string;
}

/**
 * Escapes a literal name for a `.gitattributes` pattern: glob characters, backslashes and a leading
 * "#" (a comment). Git LFS writes spaces as `[[:space:]]` itself.
 */
export function escapeAttributePattern(name: string): string {
  const escaped = name.replace(/[\\*?[]/g, (c) => `\\${c}`);
  return escaped.startsWith("#") ? `\\${escaped}` : escaped;
}

/**
 * The patterns offered for storing a file in Git LFS, the most useful first: its extension, then only
 * this file, then every file of its name. They are written to the root `.gitattributes`.
 */
export function trackOptions(path: string): TrackOption[] {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const escapedPath = path.split("/").map(escapeAttributePattern).join("/");
  const options: TrackOption[] = [];
  // A leading dot starts a name (".env"), not an extension.
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    const ext = name.slice(dot + 1);
    options.push({ label: `All .${ext} files`, pattern: `*.${escapeAttributePattern(ext)}` });
  }
  // A leading slash anchors a file in the root folder; a path with a slash is anchored anyway.
  options.push({ label: "Only this file", pattern: path.includes("/") ? escapedPath : `/${escapedPath}` });
  if (path.includes("/")) options.push({ label: `All files named ${name}`, pattern: escapeAttributePattern(name) });
  return options;
}

/** The locks by path. */
export function lockMap(locks: LfsLock[] | null): ReadonlyMap<string, LfsLock> {
  return new Map((locks ?? []).map((l) => [l.path, l]));
}

/** Who holds a lock, for tooltips: "you" or the owner's name. */
export const lockOwner = (lock: LfsLock) => (lock.ours ? "you" : (lock.owner ?? "someone else"));

export const lockTitle = (lock: LfsLock) => `Locked by ${lockOwner(lock)}`;

/** The files someone else has locked, with their lock; a renamed file counts by either path. */
export function lockedByOthers(
  files: FileChange[],
  locks: ReadonlyMap<string, LfsLock>,
): { file: FileChange; lock: LfsLock }[] {
  const found: { file: FileChange; lock: LfsLock }[] = [];
  for (const file of files) {
    const lock = [file.path, file.origPath].map((p) => (p ? locks.get(p) : undefined)).find((l) => l && !l.ours);
    if (lock) found.push({ file, lock });
  }
  return found;
}

/** The pattern as it applies from the repository root, e.g. "assets/*.psd" for one in assets/.gitattributes. */
export function patternLabel(p: { pattern: string; source: string }): string {
  const dir = p.source.slice(0, p.source.lastIndexOf("/") + 1);
  return dir ? `${dir}${p.pattern.replace(/^\//, "")}` : p.pattern;
}
