import { appendFileSync } from "node:fs";
import { execa } from "execa";
import { readConfig } from "./config.js";
import { updateJobMetadata, type JobStatus } from "./jobs.js";
import { releaseRepoLock } from "./lock.js";
import { sendTelegramMessage } from "./telegram.js";
import { claudeArgsForTier, decorateTask, parseTier, type Tier } from "./tiers.js";

export interface WorkerOptions {
  jobId: string;
  tier: Tier;
  alias: string;
  repo: string;
  task: string;
  logPath: string;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) {
    return `${seconds}s`;
  }
  return `${minutes}m${seconds}s`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function gitText(repo: string, args: string[]): Promise<string> {
  const result = await execa("git", ["-C", repo, ...args], { reject: false });
  return result.stdout.trim();
}

async function gitOk(repo: string, args: string[]): Promise<void> {
  const result = await execa("git", ["-C", repo, ...args], {
    all: true,
    reject: false,
  });
  if (result.all) {
    console.log(result.all);
  }
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.all || result.stderr || result.stdout}`);
  }
}

async function currentBranch(repo: string): Promise<string> {
  const branch = await gitText(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return branch === "HEAD" ? "" : branch;
}

function extractJsonResult(output: string): string | null {
  const trimmed = output.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed) as { result?: unknown };
    if (typeof parsed.result === "string" && parsed.result.trim()) {
      return parsed.result.trim();
    }
  } catch {
    return null;
  }

  return null;
}

function extractSummary(output: string, diffSummary: string): string {
  const jsonResult = extractJsonResult(output);
  const searchText = jsonResult ?? output;
  const summaryMatch = /(?:^|\n)SUMMARY:\s*(.+)\s*$/m.exec(searchText);
  if (summaryMatch?.[1]?.trim()) {
    return summaryMatch[1].trim();
  }
  if (jsonResult) {
    return jsonResult.split(/\r?\n/).filter(Boolean).at(-1)?.trim() ?? jsonResult;
  }
  return diffSummary || "未提取到摘要";
}

function testConclusion(output: string, status: JobStatus): string {
  const lower = output.toLowerCase();
  if (!/(npm test|node --test|pnpm test|test|测试)/.test(lower)) {
    return "未跑测试";
  }
  if (status === "succeeded" && /(passed|pass|通过|ok)/i.test(output)) {
    return "测试通过";
  }
  if (status === "failed" || /(failed|fail|失败|not ok)/i.test(output)) {
    return "npm test 失败";
  }
  if (status === "timed_out") {
    return "测试状态未知(任务超时)";
  }
  return "已尝试测试";
}

async function diffStat(repo: string): Promise<{ stat: string; summary: string; files: string[] }> {
  const stat = await gitText(repo, ["diff", "--stat"]);
  const filesText = await gitText(repo, ["diff", "--name-only"]);
  const untrackedText = await gitText(repo, ["ls-files", "--others", "--exclude-standard"]);
  const trackedFiles = filesText ? filesText.split(/\r?\n/).filter(Boolean) : [];
  const untrackedFiles = untrackedText ? untrackedText.split(/\r?\n/).filter(Boolean) : [];
  const files = Array.from(new Set([...trackedFiles, ...untrackedFiles]));
  const trackedSummary = stat.split(/\r?\n/).filter(Boolean).at(-1)?.trim();
  const untrackedSummary =
    untrackedFiles.length > 0
      ? `${untrackedFiles.length} untracked file${untrackedFiles.length === 1 ? "" : "s"}`
      : "";
  const summary = [trackedSummary, untrackedSummary].filter(Boolean).join(", ") || "无改动";
  return { stat, summary, files };
}

function statusIcon(status: JobStatus): string {
  switch (status) {
    case "succeeded":
      return "✅";
    case "timed_out":
      return "⏱️";
    case "failed":
      return "❌";
    default:
      return "❌";
  }
}

function buildNotification(options: {
  status: JobStatus;
  alias: string;
  tier: Tier;
  duration: string;
  summary: string;
  diffSummary: string;
  test: string;
  branch: string;
  jobId: string;
  error: string | null;
}): string {
  const lines = [
    `${statusIcon(options.status)} ${options.alias} · claude · 档${options.tier} · ${options.duration}`,
    `─ 改了什么:${options.summary}`,
    `─ diff:${options.diffSummary} @ ${options.branch}`,
    `─ 测试:${options.test}`,
    `日志:mobile-code log ${options.jobId}`,
  ];
  if (options.error) {
    lines.splice(1, 0, `─ 错误:${options.error}`);
  }
  return lines.join("\n");
}

export async function runWorker(options: WorkerOptions): Promise<void> {
  const started = Date.now();
  const branch = `mobile/${options.jobId}`;
  let status: JobStatus = "failed";
  let summary = "未提取到摘要";
  let diffSummary = "无改动";
  let changedFiles: string[] = [];
  let test = "未跑测试";
  let output = "";
  let failure: string | null = null;

  try {
    const config = readConfig();
    updateJobMetadata(options.jobId, {
      pid: process.pid,
      status: "running",
      branch,
    });

    console.log(`[mobile-code] job=${options.jobId} alias=${options.alias} tier=${options.tier}`);
    console.log(`[mobile-code] repo=${options.repo}`);
    console.log(`[mobile-code] started=${new Date(started).toISOString()}`);

    const startBranch = await currentBranch(options.repo);
    const startHead = await gitText(options.repo, ["rev-parse", "--short", "HEAD"]);
    console.log(`[mobile-code] startBranch=${startBranch || "(detached)"} startHead=${startHead}`);

    await gitOk(options.repo, ["checkout", "-b", branch]);

    const prompt = decorateTask(options.tier, options.task);
    const claudeArgs = [
      "-p",
      "--output-format",
      "json",
      ...claudeArgsForTier(options.tier),
      prompt,
    ];

    console.log(`[mobile-code] claude ${claudeArgs.slice(0, -1).join(" ")} <task>`);
    const result = await execa("claude", claudeArgs, {
      cwd: options.repo,
      all: true,
      reject: false,
      timeout: config.workerTimeoutMs,
      stdin: "ignore",
      env: process.env,
    });

    output = result.all || result.stdout || "";
    if (output) {
      console.log(output);
    }

    const maybeTimedOut = (result as { timedOut?: boolean }).timedOut === true;
    status = maybeTimedOut ? "timed_out" : result.exitCode === 0 ? "succeeded" : "failed";
    if (status !== "succeeded" && !maybeTimedOut) {
      failure = `claude exited with code ${result.exitCode}`;
    }
  } catch (error) {
    const maybeTimedOut = (error as { timedOut?: boolean }).timedOut === true;
    status = maybeTimedOut ? "timed_out" : "failed";
    failure = errorMessage(error);
    const maybeOutput = error as { all?: string; stdout?: string; stderr?: string };
    output = [maybeOutput.all, maybeOutput.stdout, maybeOutput.stderr].filter(Boolean).join("\n");
    if (output) {
      console.log(output);
    }
    console.error(`[mobile-code] error=${failure}`);
  } finally {
    try {
      const diff = await diffStat(options.repo);
      diffSummary = diff.summary;
      changedFiles = diff.files;
      summary = extractSummary(output, diffSummary);
      test = testConclusion(output, status);
    } catch (error) {
      failure = failure ?? errorMessage(error);
    }

    const endedAt = new Date().toISOString();
    updateJobMetadata(options.jobId, {
      status,
      endedAt,
      changedFiles,
      summary,
      branch,
    });

    const body = buildNotification({
      status,
      alias: options.alias,
      tier: options.tier,
      duration: formatDuration(Date.now() - started),
      summary,
      diffSummary,
      test,
      branch,
      jobId: options.jobId,
      error: failure,
    });

    console.log("[mobile-code] notification");
    console.log(body);

    try {
      await sendTelegramMessage(readConfig(), body, options.logPath);
    } catch (error) {
      appendFileSync(
        options.logPath,
        `\n[telegram] 推送准备失败: ${errorMessage(error)}\n${body}\n`,
      );
    }

    releaseRepoLock(options.repo, options.jobId, process.pid);
  }
}

export function workerOptionsFromCommand(options: {
  job: string;
  workerTier: string;
  alias: string;
  repo: string;
  task: string;
  log: string;
}): WorkerOptions {
  return {
    jobId: options.job,
    tier: parseTier(options.workerTier),
    alias: options.alias,
    repo: options.repo,
    task: options.task,
    logPath: options.log,
  };
}
