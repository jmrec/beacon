import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, type Plugin } from "vite";

// Over plain-HTTP IPs browsers omit Sec-Fetch-Dest, so Nitro's dev middleware
// 404s `*.json?import` module requests. Mark them as scripts first.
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
    nitro({ plugins: ["./src/server/poller-plugin.ts"] }),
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
