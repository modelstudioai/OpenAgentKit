import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
	root: fileURLToPath(new URL("./", import.meta.url)),
	base: "/pc/",
	plugins: [tailwindcss()],
	esbuild: { jsx: "automatic" },
	build: {
		outDir: fileURLToPath(new URL("dist", import.meta.url)),
		emptyOutDir: true,
	},
});
