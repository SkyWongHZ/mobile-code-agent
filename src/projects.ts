import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { defaultTestRepo, projectsPath } from "./paths.js";

export interface Project {
  alias: string;
  repo: string;
}

// Built-in defaults only. Real project aliases live outside the repo in
// ~/.mobile-code/projects.json so local paths never get committed. Register new
// projects with `mobile-code 注册 <alias> <path>` (writes the JSON, no rebuild).
const builtinProjects: Record<string, string> = {
  test: defaultTestRepo,
};

function readProjectsFile(): Record<string, string> {
  if (!existsSync(projectsPath)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(projectsPath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const result: Record<string, string> = {};
      for (const [alias, repo] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof repo === "string") {
          result[alias] = repo;
        }
      }
      return result;
    }
  } catch (error) {
    throw new Error(
      `无法解析 ${projectsPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return {};
}

export function loadProjects(): Record<string, string> {
  // User-registered aliases override built-ins.
  return { ...builtinProjects, ...readProjectsFile() };
}

export function resolveProject(alias: string): Project {
  const repo = loadProjects()[alias];
  if (!repo) {
    throw new Error(`Unknown project: ${alias}`);
  }

  if (!existsSync(repo) || !statSync(repo).isDirectory()) {
    throw new Error(`项目目录不存在: ${repo}`);
  }

  return { alias, repo };
}

export function registerProject(alias: string, repo: string): Project {
  if (!alias.trim()) {
    throw new Error("alias 不能为空");
  }
  if (!existsSync(repo) || !statSync(repo).isDirectory()) {
    throw new Error(`项目目录不存在: ${repo}`);
  }

  const current = readProjectsFile();
  current[alias] = repo;
  mkdirSync(dirname(projectsPath), { recursive: true });
  writeFileSync(projectsPath, `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600 });

  return { alias, repo };
}
