import { detectHost, resolveApiBaseUrl } from "@openagentkit/sdk/config";
import { ErrorState } from "@openagentpack/kit-chat-ui";
import i18n from "i18next";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { readyDesktop } from "./features/auth/desktop-session.ts";
import { ChatUILocaleBridge } from "./i18n/chat-ui-bridge.tsx";
import { initI18n } from "./i18n/index.ts";
import { bootstrapFailureMessage, isServerUnreachable } from "./lib/bootstrap-failure.ts";
import { brandingFromConfig } from "./lib/branding.ts";
import { bootstrapClient } from "./lib/kit.ts";
import "./styles.css";

const root = createRoot(document.getElementById("root") as HTMLElement);
await initI18n();

function connectionAddress(): string {
	try {
		const query = new URLSearchParams(window.location.search).get("api") ?? undefined;
		return resolveApiBaseUrl(query);
	} catch {
		return "";
	}
}

function showBootstrapFailure(error: unknown) {
	const unreachable = isServerUnreachable(error);
	const address = connectionAddress();
	root.render(
		<ChatUILocaleBridge>
			<main className="flex h-full items-center justify-center p-6">
				<div className="w-full max-w-xl">
					<ErrorState
						strings={unreachable ? { heading: i18n.t("serverUnreachableHeading") } : undefined}
						message={bootstrapFailureMessage({
							error,
							address,
							desktop: detectHost() === "desktop",
							fallback: i18n.t("bootstrapFailed"),
							body: i18n.t("serverUnreachableBody"),
							addressLine: i18n.t("serverUnreachableAddress", { address }),
							fixedAddress: i18n.t("serverAddressFixed"),
						})}
						onRetry={() => {
							if (window.kitDesktop?.role === "login") window.close();
							else void openExperience();
						}}
					/>
				</div>
			</main>
		</ChatUILocaleBridge>,
	);
}

let attempt = 0;

async function openExperience() {
	const current = ++attempt;
	try {
		await readyDesktop();
		const location = new URL(window.location.href);
		const beginEnterprise = window.kitDesktop?.role === "login" && location.searchParams.get("desktop-sso") === "1";
		if (beginEnterprise) {
			location.searchParams.delete("desktop-sso");
			window.history.replaceState(null, "", location);
		}
		const { controller, config, baseUrl } = await bootstrapClient();
		if (current !== attempt) {
			controller.dispose();
			return;
		}
		if (beginEnterprise) {
			await controller.start();
			await controller.loginWithOidc();
			return;
		}
		root.render(
			<ChatUILocaleBridge>
				<App baseUrl={baseUrl} controller={controller} branding={brandingFromConfig(config.branding, baseUrl)} />
			</ChatUILocaleBridge>,
		);
	} catch (error) {
		if (current !== attempt) return;
		showBootstrapFailure(error);
	}
}

void openExperience();
