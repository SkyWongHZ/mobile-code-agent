import { spawn } from "node:child_process";
import { openSync, closeSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { execa } from "execa";

const __filename = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(__filename));
const defaultTestRepo = join(homedir(), "Documents", "project", "mobile-code-test");
const stateRoot = join(homedir(), ".mobile-code");
const logsDir = join(stateRoot, "logs");

function readVersion(): string {
  const packageJsonPath = join(repoRoot, "package.json");
  const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { version?: string };
  return packageJson.version ?? "0.0.0";
}

function requireTask(task: string): string {
  const trimmed = task.trim();
  if (!trimmed) {
    throw new Error("任务不能为空");
  }
  return trimmed;
}

async function runEcho(task: string): Promise<void> {
  const trimmed = requireTask(task);
  if (!existsSync(defaultTestRepo)) {
    throw new Error(`测试仓库不存在: ${defaultTestRepo}`);
  }

  const result = await execa("claude", ["-p", trimmed], {
    cwd: defaultTestRepo,
    all: true,
  });

  if (result.all) {
    process.stdout.write(result.all);
    if (!result.all.endsWith("\n")) {
      process.stdout.write("\n");
    }
  }
}

function runDetachProbeParent(): void {
  mkdirSync(logsDir, { recursive: true });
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

async function main(): Promise<void> {
  const program = new Command();

  program
    .name("mobile-code")
    .description("Run local Claude Code tasks from a phone-triggered Hermes route.")
    .version(readVersion());

  program
    .command("ping")
    .description("Print a simple health check line.")
    .action(() => {
      console.log(`mobile-code ok · v${readVersion()} · ${new Date().toISOString()}`);
    });

  program
    .command("echo")
    .description("Phase 0: synchronously run claude -p in the test repo.")
    .argument("<task>", "Task text to pass to claude -p.")
    .action(async (task: string) => {
      await runEcho(task);
    });

  program
    .command("detach-probe")
    .description("Phase 0: verify detached stdio behavior without running Claude.")
    .action(() => {
      runDetachProbeParent();
    });

  program
    .command("__probe-child")
    .argument("<logPath>")
    .allowExcessArguments(false)
    .action(async (logPath: string) => {
      await runDetachProbeChild(logPath);
    });

  await program.parseAsync(process.argv);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
