import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { ALL_SYMBOLS } from "./src/data/holdings";

/**
 * GitHub Pages answers unknown paths with 404, so write a real page for every stock link.
 * `stock/X.html` serves /stock/X and `stock/X/index.html` serves /stock/X/.
 */
function stockPages(): Plugin {
  let outDir = "dist";
  return {
    name: "stock-pages",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const html = fs.readFileSync(path.join(outDir, "index.html"));
      for (const symbol of ALL_SYMBOLS) {
        const dir = path.join(outDir, "stock", symbol);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "index.html"), html);
        fs.writeFileSync(`${dir}.html`, html);
      }
    },
  };
}

export default defineConfig({
  base: "/parent-holdings/",
  plugins: [react(), stockPages()],
});
