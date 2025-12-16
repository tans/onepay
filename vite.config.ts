import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  root: "src/client",
  plugins: [svelte()],
  build: {
    outDir: "../../dist/client",
    emptyOutDir: true,
  },
});

