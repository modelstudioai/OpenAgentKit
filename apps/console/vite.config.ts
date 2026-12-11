import { env } from "node:process";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { resolveServerDevOrigin } from "../../scripts/dev-web-port.ts";

export default defineConfig({
	plugins: [react(), tailwindcss()],
	server: { port: 5174, proxy: { "/api": resolveServerDevOrigin(env.PORT) } },
	build: { outDir: "dist", sourcemap: true },
});
