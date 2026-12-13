import { EmptyState } from "@openagentpack/kit-chat-ui";
import { createRoot } from "react-dom/client";
import { ChatUILocaleBridge, initI18n } from "web/experience";
import { bootWorkstation } from "./api.ts";
import { Workstation } from "./app.tsx";
import { useWorkstationText } from "./i18n/index.ts";
import "./styles.css";

function Startup({ error }: { error?: string }) {
	const t = useWorkstationText();
	return (
		<main className="grid h-full place-items-center p-5">
			{error === undefined ? (
				<EmptyState title={t("loading")} loading />
			) : (
				<EmptyState title={t("startupError")} hint={error} />
			)}
		</main>
	);
}

const container = document.getElementById("root");
if (!container) throw new Error("Missing Workstation root");
const root = createRoot(container);
await initI18n();
root.render(
	<ChatUILocaleBridge>
		<Startup />
	</ChatUILocaleBridge>,
);
try {
	const boot = await bootWorkstation();
	root.render(
		<ChatUILocaleBridge>
			<Workstation {...boot} />
		</ChatUILocaleBridge>,
	);
} catch (error) {
	root.render(
		<ChatUILocaleBridge>
			<Startup error={error instanceof Error ? error.message : String(error)} />
		</ChatUILocaleBridge>,
	);
}
