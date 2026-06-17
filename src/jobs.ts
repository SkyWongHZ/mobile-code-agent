import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ensureStateDirs, jobCounterLockPath, jobCounterPath, jobsDir } from "./paths.js";
import type { Tier } from "./tiers.js";

export type JobStatus = "accepted" | "running" | "succeeded" | "failed" | "timed_out";

export interface JobMetadata {
  jobId: string;
  alias: string;
  repo: string;
  branch: string | null;
  pid: number | null;
  status: JobStatus;
  startedAt: string;
  endedAt: string | null;
  tier: Tier;
  backend: string;
  // Short SHA of HEAD when the mobile/<job> branch was created, before the agent
  // ran. Used by `commit` to reset away any commits the agent self-made (codex).
  startHead: string | null;
  logPath: string;
  changedFiles: string[];
  summary: string | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jobPath(jobId: string): string {
  return join(jobsDir, `${jobId}.json`);
}

async function acquireCounterLock(): Promise<() => void> {
  ensureStateDirs();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const fd = openSync(jobCounterLockPath, "wx");
      writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      return () => {
        closeSync(fd);
        try {
          unlinkSync(jobCounterLockPath);
        } catch {
          // The lock may already have been cleaned up by a stale-lock recovery path.
        }
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw error;
      }

      try {
        const ageMs = Date.now() - statSync(jobCounterLockPath).mtimeMs;
        if (ageMs > 30_000) {
          unlinkSync(jobCounterLockPath);
          continue;
        }
      } catch {
        continue;
      }

      await sleep(50);
    }
  }

  throw new Error(`无法获取 job counter lock: ${jobCounterLockPath}`);
}

export async function allocateJobId(): Promise<string> {
  const release = await acquireCounterLock();
  try {
    const current = existsSync(jobCounterPath)
      ? Number.parseInt(readFileSync(jobCounterPath, "utf8").trim(), 10)
      : 0;
    const next = Number.isFinite(current) ? current + 1 : 1;
    const tempPath = `${jobCounterPath}.${process.pid}.tmp`;
    writeFileSync(tempPath, `${next}\n`, { mode: 0o600 });
    renameSync(tempPath, jobCounterPath);
    return String(next);
  } finally {
    release();
  }
}

export function createJobMetadata(metadata: JobMetadata): void {
  ensureStateDirs();
  writeJobMetadata(metadata.jobId, metadata);
}

export function readJobMetadata(jobId: string): JobMetadata {
  return JSON.parse(readFileSync(jobPath(jobId), "utf8")) as JobMetadata;
}

export function updateJobMetadata(jobId: string, patch: Partial<JobMetadata>): JobMetadata {
  const existing = readJobMetadata(jobId);
  const next: JobMetadata = { ...existing, ...patch };
  writeJobMetadata(jobId, next);
  return next;
}

export function writeJobMetadata(jobId: string, metadata: JobMetadata): void {
  ensureStateDirs();
  const target = jobPath(jobId);
  const tempPath = `${target}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(metadata, null, 2)}\n`, { mode: 0o600 });
  renameSync(tempPath, target);
}

export function findLatestJobId(): string | null {
  ensureStateDirs();
  const jobs = readdirSync(jobsDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const fullPath = join(jobsDir, name);
      return { jobId: name.slice(0, -5), mtimeMs: statSync(fullPath).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  return jobs[0]?.jobId ?? null;
}
