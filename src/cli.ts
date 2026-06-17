import { spawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { execa } from "execa";
import { readConfig } from "./config.js";
import {
  allocateJobId,
  createJobMetadata,
  findLatestJobId,
  readJobMetadata,
  updateJobMetadata,
} from "./jobs.js";
import { getBackend } from "./backends/index.js";
import { acquireRepoLock, releaseRepoLock, updateRepoLockPid } from "./lock.js";
import { ensureStateDirs, logsDir, defaultTestRepo } from "./paths.js";
import { loadProjects, registerProject, resolveProject } from "./projects.js";
import { parseTier, type Tier } from "./tiers.js";
import { runWorker, workerOptionsFromCommand } from "./worker.js";

const __filename = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(__filename));

function readVersion(): string {
  const packageJsonPath = join(repoRoot, "package.json");
  const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { version?: string };
  return packageJson.version ?? "0.0.0";
}

function requireTask(task: string | string[] | undefined): string {
  const raw = Array.isArray(task) ? task.join(" ") : (task ?? "");
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("任务不能为空");
  }
  return trimmed;
}

function appendInvocation(): void {
  ensureStateDirs();
  const line = JSON.stringify({
    at: new Date().toISOString(),
    cwd: process.cwd(),
    argv: process.argv.slice(2),
  });
  appendFileSync(join(logsDir, "invocations.log"), `${line}\n`, { mode: 0o600 });
}

async function ensureGitRepo(repo: string): Promise<void> {
  const result = await execa("git", ["-C", repo, "rev-parse", "--is-inside-work-tree"], {
    reject: false,
  });
  if (result.exitCode !== 0 || result.stdout.trim() !== "true") {
    throw new Error(`项目不是 git 仓库: ${repo}`);
  }
}

async function runEcho(task: string | string[]): Promise<void> {
  const trimmed = requireTask(task);
  if (!existsSync(defaultTestRepo)) {
    throw new Error(`测试仓库不存在: ${defaultTestRepo}`);
  }

  const result = await execa("claude", ["-p", trimmed], {
    cwd: defaultTestRepo,
    all: true,
    stdin: "ignore",
  });

  if (result.all) {
    process.stdout.write(result.all);
    if (!result.all.endsWith("\n")) {
      process.stdout.write("\n");
    }
  }
}

function runDetachProbeParent(): void {
  ensureStateDirs();
  const logPath = join(logsDir, `detach-probe-${Date.now()}.log`);
  const logFd = openSync(logPath, "a");

  const child = spawn(process.execPath, [__filename, "__probe-child", logPath], {
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
  child.unref();
  closeSync(logFd);

  console.log(`detach-probe accepted; child pid=${child.pid}; log=${logPath}`);
}

async function runDetachProbeChild(logPath: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 500));
  console.log(`detach-probe child wrote log=${logPath} at ${new Date().toISOString()}`);
}

async function runGit(repo: string, args: string[]): Promise<string> {
  const result = await execa("git", ["-C", repo, ...args], {
    all: true,
    reject: false,
  });
  if (result.all) {
    process.stdout.write(result.all);
    if (!result.all.endsWith("\n")) {
      process.stdout.write("\n");
    }
  }
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed`);
  }
  return result.all ?? result.stdout;
}

async function gitText(repo: string, args: string[]): Promise<string> {
  const result = await execa("git", ["-C", repo, ...args], { reject: false });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

async function currentBranch(repo: string): Promise<string> {
  const branch = await gitText(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return branch === "HEAD" ? "" : branch;
}

async function runTaskForeground(
  alias: string,
  task: string | string[] | undefined,
  tier: Tier,
  backendArg?: string,
): Promise<void> {
  const trimmedTask = requireTask(task);
  const project = resolveProject(alias);
  await ensureGitRepo(project.repo);
  const config = readConfig();
  const backend = (backendArg ?? config.defaultBackend ?? "claude").trim().toLowerCase();
  getBackend(backend); // validate; throws on unknown backend

  const jobId = await allocateJobId();
  const lock = acquireRepoLock(project.repo, project.alias, jobId);
  if (!lock.ok) {
    console.log(`该仓库 job#${lock.lock.jobId} 正在跑,稍后再试`);
    return;
  }

  const logPath = join(logsDir, `${jobId}.log`);
  const branch = `mobile/${jobId}`;
  let lockPid = process.pid;
  createJobMetadata({
    jobId,
    alias: project.alias,
    repo: project.repo,
    branch,
    pid: null,
    status: "accepted",
    startedAt: new Date().toISOString(),
    endedAt: null,
    tier,
    backend,
    startHead: null,
    logPath,
    changedFiles: [],
    summary: null,
  });

  const logFd = openSync(logPath, "a", 0o600);
  try {
    writeSync(logFd, `[mobile-code] accepted job=${jobId} alias=${project.alias} repo=${project.repo}\n`);
    const child = spawn(
      process.execPath,
      [
        __filename,
        "__worker",
        "--job",
        jobId,
        "--worker-tier",
        String(tier),
        "--worker-backend",
        backend,
        "--alias",
        project.alias,
        "--repo",
        project.repo,
        "--task",
        trimmedTask,
        "--log",
        logPath,
      ],
      {
        detached: true,
        stdio: ["ignore", logFd, logFd],
        env: {
          ...process.env,
          HOME: process.env.HOME,
          PATH: process.env.PATH,
        },
      },
    );

    if (!child.pid) {
      throw new Error("无法启动 worker: child pid missing");
    }

    updateRepoLockPid(project.repo, jobId, child.pid);
    lockPid = child.pid;
    updateJobMetadata(jobId, { pid: child.pid, status: "running" });
    child.unref();
    console.log(`已受理 job#${jobId},跑完推 Telegram。查日志:mobile-code log ${jobId}`);
  } catch (error) {
    releaseRepoLock(project.repo, jobId, lockPid);
    updateJobMetadata(jobId, {
      status: "failed",
      endedAt: new Date().toISOString(),
      summary: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    closeSync(logFd);
  }
}

async function runCommit(alias: string, message: string | string[]): Promise<void> {
  const project = resolveProject(alias);
  await ensureGitRepo(project.repo);
  const commitMessage = requireTask(message);

  await runGit(project.repo, ["status"]);

  // Mitigation for the codex backend: its workspace-write sandbox can `git commit`
  // on its own, which would bypass the "commit is an explicit user step" rule.
  // Before our commit, undo any commits the worker self-made (keep the changes),
  // so the user's commit is the only one. Restricted to codex so claude is untouched.
  const branch = await currentBranch(project.repo);
  const jobMatch = /^mobile\/(.+)$/.exec(branch);
  if (jobMatch) {
    try {
      const meta = readJobMetadata(jobMatch[1]);
      if (meta.backend === "codex" && meta.startHead) {
        const head = await gitText(project.repo, ["rev-parse", "--short", "HEAD"]);
        if (head !== meta.startHead) {
          await runGit(project.repo, ["reset", "--soft", meta.startHead]);
          console.log(
            `[mobile-code] 已撤销 worker 自建 commit(reset --soft ${meta.startHead}),改动保留在工作区`,
          );
        }
      }
    } catch {
      // No metadata for this branch (e.g. a manual branch); skip the mitigation.
    }
  }

  const porcelain = await gitText(project.repo, ["status", "--porcelain"]);
  if (!porcelain) {
    console.log("没有可提交的改动");
    return;
  }

  await runGit(project.repo, ["add", "-A"]);
  await runGit(project.repo, ["commit", "-m", commitMessage]);
  const hash = await gitText(project.repo, ["rev-parse", "--short", "HEAD"]);
  console.log(`已提交 ${hash} @ ${branch}`);
  // Advance the base so a second commit on this branch won't reset the first.
  if (jobMatch) {
    try {
      updateJobMetadata(jobMatch[1], { startHead: hash });
    } catch {
      // metadata may not exist; non-fatal.
    }
  }
}

async function runPush(alias: string): Promise<void> {
  const project = resolveProject(alias);
  await ensureGitRepo(project.repo);

  const remotes = await gitText(project.repo, ["remote"]);
  if (!remotes) {
    throw new Error("当前仓库没有 git remote,无法 push");
  }

  const branch = await currentBranch(project.repo);
  if (!branch) {
    throw new Error("当前处于 detached HEAD,无法确定要推送的分支");
  }

  const upstream = await execa(
    "git",
    ["-C", project.repo, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    { reject: false },
  );

  if (upstream.exitCode === 0) {
    await runGit(project.repo, ["push"]);
  } else {
    await runGit(project.repo, ["push", "--set-upstream", "origin", branch]);
  }
}

function runLog(jobIdArg: string | undefined): void {
  const jobId = jobIdArg ?? findLatestJobId();
  if (!jobId) {
    throw new Error("没有找到任何 job 日志");
  }

  const metadata = readJobMetadata(jobId);
  if (!existsSync(metadata.logPath)) {
    throw new Error(`日志文件不存在: ${metadata.logPath}`);
  }
  process.stdout.write(readFileSync(metadata.logPath, "utf8"));
}

function registerRunShortcut(
  program: Command,
  name: string,
  aliases: string[],
  tier: Tier,
  description: string,
): void {
  program
    .command(`${name} <alias> <task...>`)
    .aliases(aliases)
    .description(description)
    .action(async (alias: string, taskParts: string[]) => {
      const backend = program.opts<{ backend?: string }>().backend;
      await runTaskForeground(alias, taskParts, tier, backend);
    });
}

async function main(): Promise<void> {
  appendInvocation();

  const program = new Command();

  program
    .name("mobile-code")
    .description("Run local Claude Code tasks from a phone-triggered Hermes route.")
    .version(readVersion())
    .option("-t, --tier <tier>", "Permission tier for run tasks: 1 or 2.", "2")
    .option("--backend <backend>", "Execution backend for run tasks: claude or codex.")
    .argument("[alias]", "Project alias for a run task.")
    .argument("[task...]", "Task text for a run task.")
    .showHelpAfterError();

  program
    .command("ping")
    .description("Print a simple health check line.")
    .action(() => {
      console.log(`mobile-code ok · v${readVersion()} · ${new Date().toISOString()}`);
    });

  program
    .command("echo")
    .description("Phase 0: synchronously run claude -p in the test repo.")
    .argument("<task...>", "Task text to pass to claude -p.")
    .action(async (taskParts: string[]) => {
      await runEcho(taskParts);
    });

  program
    .command("detach-probe")
    .description("Phase 0: verify detached stdio behavior without running Claude.")
    .action(() => {
      runDetachProbeParent();
    });

  registerRunShortcut(program, "read", ["ask", "plan", "看", "查", "读", "分析", "总结"], 1, "Run a read-only Claude task.");
  registerRunShortcut(program, "edit", ["work", "do", "fix", "改", "修", "做", "实现", "新增"], 2, "Run an edit-capable Claude task.");

  program
    .command("commit")
    .aliases(["save", "提交"])
    .description("Commit current changes in a project branch without pushing.")
    .argument("<alias>", "Project alias.")
    .argument("<message...>", "Git commit message.")
    .action(async (alias: string, messageParts: string[]) => {
      await runCommit(alias, messageParts);
    });

  program
    .command("push")
    .aliases(["ship", "推送"])
    .description("Push the current project branch.")
    .argument("<alias>", "Project alias.")
    .action(async (alias: string) => {
      await runPush(alias);
    });

  program
    .command("register")
    .aliases(["注册"])
    .description("Register a project alias -> repo path in ~/.mobile-code/projects.json.")
    .argument("<alias>", "Project alias.")
    .argument("<path>", "Absolute path to the local repo.")
    .action((alias: string, path: string) => {
      const project = registerProject(alias, resolve(path));
      console.log(`已注册 ${project.alias} -> ${project.repo}`);
    });

  program
    .command("projects")
    .aliases(["项目"])
    .description("List registered project aliases.")
    .action(() => {
      const projects = loadProjects();
      const entries = Object.entries(projects);
      if (entries.length === 0) {
        console.log("没有已注册的项目");
        return;
      }
      for (const [alias, repo] of entries) {
        console.log(`${alias} -> ${repo}`);
      }
    });

  program
    .command("log")
    .aliases(["logs", "日志"])
    .description("Print a job log. Defaults to the latest job.")
    .argument("[job]", "Job id.")
    .action((job: string | undefined) => {
      runLog(job);
    });

  program
    .command("__probe-child", { hidden: true })
    .argument("<logPath>")
    .allowExcessArguments(false)
    .action(async (logPath: string) => {
      await runDetachProbeChild(logPath);
    });

  program
    .command("__worker", { hidden: true })
    .requiredOption("--job <job>")
    .requiredOption("--worker-tier <tier>")
    .requiredOption("--worker-backend <backend>")
    .requiredOption("--alias <alias>")
    .requiredOption("--repo <repo>")
    .requiredOption("--task <task>")
    .requiredOption("--log <log>")
    .action(async (options: Record<string, string>) => {
      await runWorker(
        workerOptionsFromCommand({
          job: options.job,
          workerTier: options.workerTier,
          backend: options.workerBackend,
          alias: options.alias,
          repo: options.repo,
          task: options.task,
          log: options.log,
        }),
      );
    });

  program.action(async (alias: string | undefined, task: string[] | undefined) => {
    if (!alias) {
      program.help();
      return;
    }
    const opts = program.opts<{ tier: string; backend?: string }>();
    const tier = parseTier(opts.tier);
    await runTaskForeground(alias, task, tier, opts.backend);
  });

  await program.parseAsync(process.argv);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
