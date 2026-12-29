import { cloudflare } from "@cloudflare/vite-plugin";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { devResolverMiddleware } from "./src/server/dev-resolver-middleware.ts";

// Over plain-HTTP IPs browsers omit Sec-Fetch-Dest, so dev middleware can
// 404 `*.json?import` module requests. Mark them as scripts first.
function markModuleImportsAsScripts(): Plugin {
  return {
    name: "beacon:mark-module-imports-as-scripts",
    apply: "serve",
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (
          !req.headers["sec-fetch-dest"] &&
          /[?&]import\b/.test(req.url ?? "")
        ) {
          req.headers["sec-fetch-dest"] = "script";
        }
        next();
      });
    },
  };
}

const config = defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  optimizeDeps: {
    exclude: ["maplibre-gl"],
  },
  plugins: [
    devtools({
      injectSource: {
        enabled: true,
        ignore: { components: [/AgGrid/i] },
      },
    }),
    markModuleImportsAsScripts(),
    devResolverMiddleware(),
    cloudflare({
      viteEnvironment: { name: "ssr" },
      // Share local D1 state with `wrangler d1 ... --local`.
      persistState: { path: ".wrangler/state" },
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
    babel({
      presets: [reactCompilerPreset()],
    }),
  ],
  server: {
    host: true,
  },
});
export default config;
