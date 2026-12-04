import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { basename } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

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

function rewriteAgentsViewPaths(body: string): string {
  return body
    .replaceAll('"/_app/', '"/agentsview/_app/')
    .replaceAll('"/assets/', '"/agentsview/assets/')
    .replaceAll('"/api/', '"/agentsview/api/')
    .replaceAll('href="/', 'href="/agentsview/')
    .replaceAll('src="/', 'src="/agentsview/');
}

function agentsViewDevProxy(): Plugin {
  const target = (
    process.env.AGENTSVIEW_PROXY_TARGET || "http://localhost:8090"
  ).replace(/\/$/, "");
  return {
    name: "agentsview-dev-proxy",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? "";
        if (rawUrl === "/agentsview") {
          res.writeHead(301, { Location: "/agentsview/" });
          res.end();
          return;
        }
        if (!rawUrl.startsWith("/agentsview/")) {
          next();
          return;
        }
        const upstreamUrl = `${target}${rawUrl.slice("/agentsview".length)}`;
        try {
          const headers = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (
              !value ||
              key === "host" ||
              key === "accept-encoding" ||
              key === "connection"
            )
              continue;
            headers.set(key, Array.isArray(value) ? value.join(", ") : value);
          }
          const hasBody =
            req.method && req.method !== "GET" && req.method !== "HEAD";
          const chunks: Buffer[] = [];
          if (hasBody) {
            for await (const chunk of req) {
              chunks.push(
                typeof chunk === "string" ? Buffer.from(chunk) : chunk,
              );
            }
          }
          const upstream = await fetch(upstreamUrl, {
            method: req.method,
            headers,
            body: hasBody ? Buffer.concat(chunks) : undefined,
            redirect: "manual",
          });
          const contentType = upstream.headers.get("content-type") ?? "";
          const outHeaders: Record<string, string> = {};
          upstream.headers.forEach((value, key) => {
            if (
              [
                "content-length",
                "content-encoding",
                "transfer-encoding",
                "x-frame-options",
                "content-security-policy",
              ].includes(key)
            )
              return;
            if (key === "location" && value.startsWith("/")) {
              outHeaders[key] = `/agentsview${value}`;
              return;
            }
            outHeaders[key] = value;
          });
          outHeaders["content-security-policy"] = "frame-ancestors 'self'";
          if (
            /^(text\/html|application\/javascript|text\/javascript|text\/css)/.test(
              contentType,
            )
          ) {
            const text = rewriteAgentsViewPaths(await upstream.text());
            res.writeHead(upstream.status, outHeaders);
            res.end(text);
          } else {
            const buf = Buffer.from(await upstream.arrayBuffer());
            res.writeHead(upstream.status, outHeaders);
            res.end(buf);
          }
        } catch {
          res.writeHead(502, { "content-type": "text/plain" });
          res.end("AgentsView upstream unavailable");
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), highlightingAssets(), agentsViewDevProxy()],
  build: {
    sourcemap: loadEnv(mode, process.cwd(), "VITE_").VITE_SENTRY_DSN
      ? "hidden"
      : false,
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (id.includes("/@tanstack/")) return "navigation";
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id))
            return "react";
          if (id.includes("/@base-ui/")) return "ui";
          if (
            id.includes("/node_modules/zod/") ||
            id.includes("/packages/contracts/")
          )
            return "contracts";
        },
      },
    },
  },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    proxy: {
      "/api": { target: "http://localhost:4100", changeOrigin: true },
      "/health": { target: "http://localhost:4100" },
    },
  },
}));
