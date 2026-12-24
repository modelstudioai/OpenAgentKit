import { ErrorState } from "@openagentpack/kit-chat-ui";
import i18n from "i18next";
import { createRoot } from "react-dom/client";
import styles from "./app.module.less";
import { App } from "./app.tsx";
import { initI18n } from "./i18n/index.ts";
import { restoreAdminOidc, takeAdminOidcCallback } from "./lib/admin-oidc.ts";
import { bootstrapAdmin } from "./lib/kit.ts";
import "./styles.css";
// 加载顺序约定（console AGENTS.md「UI 组件栈」）：Tailwind preflight 在前，antd 在后；
// antd 的 reset.css 不引入，全局重置统一归 Tailwind preflight。
import "antd/dist/antd.css";

const root = createRoot(document.getElementById("root") as HTMLElement);
// Keycloak 动态包会引用入口的预加载函数，入口求值期间不能等待它完成。
async function mountConsole() {
	try {
		await initI18n();
		const callback = takeAdminOidcCallback();
		const { config } = await bootstrapAdmin();
		const loginError =
			config.adminAuth || config.login
				? await restoreAdminOidc(config.adminAuth, callback, config.auth?.oidc, config.login?.admin)
				: undefined;
		root.render(<App login={config.login} auth={config.auth} adminAuth={config.adminAuth} loginError={loginError} />);
	} catch (error) {
		root.render(
			<main className={styles.bootstrapMain}>
				<ErrorState
					message={error instanceof Error ? error.message : i18n.t("runtime.configReadFailed")}
					onRetry={() => window.location.reload()}
				/>
			</main>,
		);
	}
}
void mountConsole();
