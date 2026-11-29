import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
	root: fileURLToPath(new URL("./", import.meta.url)),
	base: "/live2d/",
	plugins: [tailwindcss()],
	esbuild: { jsx: "automatic" },
});
