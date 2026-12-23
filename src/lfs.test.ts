import { describe, expect, it } from "vitest";
import { LfsInfo, LfsLock } from "./api";
import {
  escapeAttributePattern,
  lfsInstalled,
  lfsState,
  lockedByOthers,
  lockMap,
  lockTitle,
  patternLabel,
  trackOptions,
} from "./lfs";
import { file } from "./test/tauri";

const info = (partial: Partial<LfsInfo> = {}): LfsInfo => ({
  version: "3.4.0",
  setUp: true,
  patterns: [{ pattern: "*.psd", source: ".gitattributes", lockable: false }],
  ...partial,
});

const lock = (path: string, ours: boolean, owner: string | null = ours ? "me" : "Ada"): LfsLock => ({
  id: path,
  path,
  owner,
  lockedAt: "2024-01-01T00:00:00Z",
  ours,
});

describe("lfsState", () => {
  it("tells whether a repository using Git LFS can be handled", () => {
    expect(lfsState(null)).toBe("unused");
    expect(lfsState(info({ patterns: [] }))).toBe("unused");
    expect(lfsState(info({ patterns: [], version: null }))).toBe("unused");
    expect(lfsState(info({ version: null, setUp: false }))).toBe("missing");
    expect(lfsState(info({ setUp: false }))).toBe("not-set-up");
    expect(lfsState(info())).toBe("ready");
    expect(lfsInstalled(info({ patterns: [] }))).toBe(true);
    expect(lfsInstalled(info({ version: null }))).toBe(false);
    expect(lfsInstalled(null)).toBe(false);
  });
});

describe("trackOptions", () => {
  it("offers the extension first, then the file and its name", () => {
    expect(trackOptions("art/cover.psd")).toEqual([
      { label: "All .psd files", pattern: "*.psd" },
      { label: "Only this file", pattern: "art/cover.psd" },
      { label: "All files named cover.psd", pattern: "cover.psd" },
    ]);
  });

  it("anchors files in the root folder and skips names without an extension", () => {
    expect(trackOptions("big.bin").map((o) => o.pattern)).toEqual(["*.bin", "/big.bin"]);
    expect(trackOptions("data/blob").map((o) => o.pattern)).toEqual(["data/blob", "blob"]);
    expect(trackOptions(".env").map((o) => o.pattern)).toEqual(["/.env"]);
  });

  it("escapes glob characters and comments but leaves spaces to Git LFS", () => {
    expect(escapeAttributePattern("a*b?[c] d.psd")).toBe("a\\*b\\?\\[c] d.psd");
    expect(escapeAttributePattern("#x")).toBe("\\#x");
    expect(trackOptions("[x]/#y.psd")[1].pattern).toBe("\\[x]/\\#y.psd");
  });
});

describe("locks", () => {
  it("names who holds a lock", () => {
    expect(lockTitle(lock("a.psd", true))).toBe("Locked by you");
    expect(lockTitle(lock("a.psd", false))).toBe("Locked by Ada");
    expect(lockTitle(lock("a.psd", false, null))).toBe("Locked by someone else");
  });

  it("finds the files others have locked, by either path of a rename", () => {
    const locks = lockMap([lock("a.psd", false), lock("b.psd", true), lock("old.psd", false, "Bob")]);
    const found = lockedByOthers([file("a.psd"), file("b.psd"), file("c.psd"), file("new.psd", "R", "old.psd")], locks);
    expect(found.map(({ file, lock }) => [file.path, lock.owner])).toEqual([
      ["a.psd", "Ada"],
      ["new.psd", "Bob"],
    ]);
    expect(lockedByOthers([file("a.psd")], lockMap(null))).toEqual([]);
  });
});

describe("patternLabel", () => {
  it("shows a pattern relative to the repository root", () => {
    expect(patternLabel({ pattern: "*.psd", source: ".gitattributes" })).toBe("*.psd");
    expect(patternLabel({ pattern: "*.psd", source: "art/.gitattributes" })).toBe("art/*.psd");
    expect(patternLabel({ pattern: "/big.bin", source: "art/.gitattributes" })).toBe("art/big.bin");
  });
});
