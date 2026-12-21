import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
// Stamped at build time and shown in the sidebar, so a stale release is obvious.
const buildCommit = (() => {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
})();
const themeIcons = Array.from(
  readFileSync(
    new URL("./app/app.config.ts", import.meta.url),
    "utf8",
  ).matchAll(/i-heroicons-([a-z0-9-]+)/g),
  (match) => match[1],
);
export default defineNuxtConfig({
  compatibilityDate: "2025-12-01",
  runtimeConfig: {
    public: { buildTime: new Date().toISOString(), buildCommit },
  },
  ssr: false,
  hooks: {
    // Firefox applies default-src to speculative fetches. Load secondary views on demand.
    "build:manifest"(manifest) {
      for (const asset of Object.values(manifest)) asset.prefetch = false;
    },
  },
  devServer: { host: "0.0.0.0", port: 4786 },
  nitro: {
    preset: "node-listener",
    serveStatic: true,
    // In dev, Nitro can externalize the operations catalog and, when the
    // project root is a symlink, the server modules themselves.
    externals: {
      inline: [
        fileURLToPath(new URL("./operations/", import.meta.url)),
        fileURLToPath(new URL("./server/", import.meta.url)),
      ],
    },
  },
  serverHandlers: [
    "/healthz",
    "/api/**",
    "/v1/**",
    "/v2/**",
    "/v3/**",
    "/compute/**",
  ].map((route) => ({
    route,
    handler: fileURLToPath(new URL("./server/runtime/api.js", import.meta.url)),
  })),
  vite: {
    server: {
      fs: {
        // Keep Vite's defaults and exclude local fixture state and agent leases.
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem,key,p12,pfx,cer,der}",
          ".npmrc",
          ".yarnrc.yml",
          "**/.git/**",
          "**/.local/**",
          "**/.secrets/**",
          "**/client_secret_*.json",
          "**/queue/**",
          "**/*.sqlite*",
          "**/.agents/**",
        ],
      },
    },
  },
  devtools: { enabled: false },
  telemetry: false,
  modules: ["@nuxt/ui"],
  ui: { fonts: false, colorMode: true },
  colorMode: { preference: "light" },
  css: ["~/main.css", "~/theme.css"],
  icon: {
    provider: "none",
    clientBundle: {
      scan: false,
      icons: [
        "heroicons:square-3-stack-3d",
        ...themeIcons.map((name) => "heroicons:" + name),
        ...[
          "speaker-wave",
          "speaker-x-mark",
          "beaker",
          "lock-closed",
          "check-circle",
          "squares-2x2",
          "server",
          "square-3-stack-3d",
          "command-line",
          "circle-stack",
          "check-circle-solid",
          "x-circle-solid",
          "exclamation-circle-solid",
          "arrow-up-circle",
          "pause-circle",
          "users",
          "clock",
          "play",
          "code-bracket",
          "arrow-top-right-on-square",
          "cog-6-tooth",
          "chart-bar",
          "server-stack",
          "globe-alt",
          "radio",
          "queue-list",
          "document-text",
          "bolt",
          "archive-box",
          "cube",
          "arrow-path",
          "arrow-right",
          "x-mark",
          "check",
          "chevron-down",
          "chevron-right",
          "arrow-path",
          "cloud",
          "inbox-arrow-down",
          "user-circle",
          "inbox",
          "bell",
          "plus",
          "adjustments-horizontal",
          "shield-check",
          "key",
        ].map((name) => "heroicons:" + name),
      ],
    },
  },
  app: { head: { htmlAttrs: { lang: "en" }, title: "Iris · NotaryDash" } },
  experimental: { appManifest: false },
});
