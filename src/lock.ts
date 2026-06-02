import { createHash } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ensureStateDirs, locksDir } from "./paths.js";

export interface RepoLock {
  jobId: string;
  pid: number;
  repo: string;
  alias: string;
  createdAt: string;
}

export interface LockOccupied {
  ok: false;
  lock: RepoLock;
}

export interface LockAcquired {
  ok: true;
  lockPath: string;
  lock: RepoLock;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

function safeRepoLockName(repo: string): string {
  const hash = createHash("sha1").update(repo).digest("hex").slice(0, 12);
  const base = basename(repo).replace(/[^a-zA-Z0-9._-]/g, "-");
  return `${base}-${hash}.lock`;
}

export function repoLockPath(repo: string): string {
  return join(locksDir, safeRepoLockName(repo));
}

function readLock(lockPath: string): RepoLock | null {
  try {
    return JSON.parse(readFileSync(lockPath, "utf8")) as RepoLock;
  } catch {
    return null;
  }
}

function writeLock(lockPath: string, lock: RepoLock, flag: "wx" | "w"): void {
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, { flag, mode: 0o600 });
}

export function acquireRepoLock(
  repo: string,
  alias: string,
  jobId: string,
  pid = process.pid,
): LockAcquired | LockOccupied {
  ensureStateDirs();
  const lockPath = repoLockPath(repo);

  while (existsSync(lockPath)) {
    const existing = readLock(lockPath);
    if (existing && isPidAlive(existing.pid)) {
      return { ok: false, lock: existing };
    }

    try {
      unlinkSync(lockPath);
    } catch {
      // Another process may have recovered the stale lock first; retry the loop.
    }
  }

  const lock: RepoLock = {
    jobId,
    pid,
    repo,
    alias,
    createdAt: new Date().toISOString(),
  };

  try {
    writeLock(lockPath, lock, "wx");
    return { ok: true, lockPath, lock };
  } catch {
    const existing = readLock(lockPath);
    if (existing && isPidAlive(existing.pid)) {
      return { ok: false, lock: existing };
    }
    throw new Error(`无法创建仓库锁: ${lockPath}`);
  }
}

export function updateRepoLockPid(repo: string, jobId: string, pid: number): void {
  const lockPath = repoLockPath(repo);
  const existing = readLock(lockPath);
  if (!existing || existing.jobId !== jobId) {
    throw new Error(`仓库锁所有权已变化,不能更新 pid: ${lockPath}`);
  }
  writeLock(lockPath, { ...existing, pid }, "w");
}

export function releaseRepoLock(repo: string, jobId: string, pid = process.pid): void {
  const lockPath = repoLockPath(repo);
  const existing = readLock(lockPath);
  if (!existing) {
    return;
  }
  if (existing.jobId !== jobId || existing.pid !== pid) {
    return;
  }
  unlinkSync(lockPath);
}
