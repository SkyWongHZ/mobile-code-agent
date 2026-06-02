import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    "mobile-code": "src/cli.ts",
  },
  format: ["esm"],
  target: "node20",
  platform: "node",
  bundle: true,
  clean: true,
  dts: false,
  sourcemap: false,
  banner: {
    js: [
      "#!/usr/bin/env node",
      'import { createRequire as __mobileCodeCreateRequire } from "node:module";',
      "const require = __mobileCodeCreateRequire(import.meta.url);",
    ].join("\n"),
  },
  noExternal: ["commander", "execa", "grammy"],
});
