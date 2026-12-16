import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

function getBuildCommit(): string {
  const buildCommit = process.env.CONCORD_BUILD_COMMIT?.trim();
  if (buildCommit) return buildCommit;

  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: fileURLToPath(new URL(".", import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

// These modules export static data. Keep their lazy import boundaries without
// asking the browser's JS parser to compile the embedded grammar or WASM text.
function highlightingAssets(): Plugin {
  return {
    name: "highlighting-assets",
    apply: "build",
    async load(id) {
      const grammar = /\/@shikijs\/langs\/dist\/(?:cpp|emacs-lisp)\.mjs$/.test(
        id,
      );
      const wasm = id.endsWith("/@pierre/highlights/dist/highlights.wasm.mjs");
      if (!grammar && !wasm) return null;
      const { default: data } = await import(pathToFileURL(id).href);
      const asset = this.emitFile({
        type: "asset",
        name: `${basename(id, ".mjs")}.${grammar ? "json" : "txt"}`,
        source: grammar ? JSON.stringify(data) : data,
      });
      return `const response = await fetch(import.meta.ROLLUP_FILE_URL_${asset});
        if (!response.ok) throw new Error("Could not load syntax highlighting data: " + response.status);
        export default await response.${grammar ? "json" : "text"}();`;
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    react({
      babel: {
        plugins: [
          ["babel-plugin-react-compiler", { compilationMode: "annotation" }],
        ],
      },
    }),
    tailwindcss(),
    highlightingAssets(),
  ],
  define: {
    __CONCORD_BUILD_COMMIT__: JSON.stringify(getBuildCommit()),
  },
  build: {
    sourcemap: loadEnv(mode, process.cwd(), "VITE_").VITE_SENTRY_DSN
      ? "hidden"
      : false,
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (/\/@tanstack\/(react-)?charts\//.test(id)) return "charts";
          if (id.includes("/@tanstack/")) return "navigation";
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id))
            return "react";
          if (id.includes("vite/preload-helper")) return "preload-helper";
          if (id.includes("/@ui-sdk/")) return "ui";
          if (
            id.includes("/node_modules/zod/") ||
            id.includes("/packages/contracts/")
          )
            return "contracts";
          return undefined;
        },
      },
    },
  },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    proxy: {
      "/api": { target: "http://localhost:4100", changeOrigin: true, ws: true },
      "/agentsview/": {
        target: process.env.CONCORD_WEB_PROXY_TARGET || "http://localhost:4180",
      },
      "/health": { target: "http://localhost:4100" },
    },
  },
}));
