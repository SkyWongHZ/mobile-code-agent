import { existsSync, statSync } from "node:fs";
import { defaultTestRepo } from "./paths.js";

export interface Project {
  alias: string;
  repo: string;
}

const projects: Record<string, string> = {
  test: defaultTestRepo,
  "mini-agent": "/Users/sky_wang/Documents/project/mini-agent",
};

export function resolveProject(alias: string): Project {
  const repo = projects[alias];
  if (!repo) {
    throw new Error(`Unknown project: ${alias}`);
  }

  if (!existsSync(repo) || !statSync(repo).isDirectory()) {
    throw new Error(`项目目录不存在: ${repo}`);
  }

  return { alias, repo };
}
