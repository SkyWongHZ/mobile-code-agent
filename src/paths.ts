import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const stateRoot = join(homedir(), ".mobile-code");
export const logsDir = join(stateRoot, "logs");
export const locksDir = join(stateRoot, "locks");
export const jobsDir = join(stateRoot, "jobs");
export const configPath = join(stateRoot, "config");
export const projectsPath = join(stateRoot, "projects.json");
export const jobCounterPath = join(stateRoot, "job-counter");
export const jobCounterLockPath = join(stateRoot, "job-counter.lock");

export const defaultTestRepo = join(homedir(), "Documents", "project", "mobile-code-test");

export function ensureStateDirs(): void {
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(logsDir, { recursive: true });
  mkdirSync(locksDir, { recursive: true });
  mkdirSync(jobsDir, { recursive: true });
}
