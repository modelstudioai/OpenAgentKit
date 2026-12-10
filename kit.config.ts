import type { KitConfig } from "./scripts/kit-config.ts";

export default {
	defaults: {
		provider: { gateway: "auto" },
		auth: { sso: { enabled: true } },
		server: { port: 8787 },
		web: { devPort: 5173 },
		storage: { driver: "sqlite" },
	},
	development: {},
	production: {},
} satisfies KitConfig;
