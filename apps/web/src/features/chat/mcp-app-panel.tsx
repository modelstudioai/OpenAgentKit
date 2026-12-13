import { PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ChatMessage } from "@openagentkit/sdk/messages";
import { KitError, type McpAppResource } from "@openagentkit/sdk/protocol";
import { useKitClient } from "@openagentkit/sdk/providers/kit/react";
import { ErrorState, PillButton } from "@openagentpack/kit-chat-ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import sandboxHtml from "./mcp-app-sandbox.html?raw";
import { useMcpTrainingConfirmation } from "./mcp-training-confirm.tsx";

type AppLocation = { sessionId: string; callId: string };

function AppFrame({ sessionId, callId, resource }: AppLocation & { resource: McpAppResource }) {
	const client = useKitClient();
	const { t } = useTranslation("chat");
	const frame = useRef<HTMLIFrameElement>(null);
	const [height, setHeight] = useState<number>();
	const [failed, setFailed] = useState(false);
	const { submit, confirmation } = useMcpTrainingConfirmation(sessionId, callId);

	useEffect(() => {
		const element = frame.current;
		const target = element?.contentWindow;
		if (!element || !target) return;
		const lifecycle = new AbortController();
		const bridge = new AppBridge(null, { name: "OpenAgentKit", version: "1.0.0" }, { serverTools: {} });
		const report = () => {
			if (!lifecycle.signal.aborted) setFailed(true);
		};
		bridge.onsandboxready = () => {
			void bridge.sendSandboxResourceReady({ html: resource.html }).catch(report);
		};
		bridge.oninitialized = () => {
			void bridge
				.sendToolInput({ arguments: resource.input })
				.then(() => bridge.sendToolResult(CallToolResultSchema.parse(resource.result)))
				.catch(report);
		};
		bridge.onsizechange = ({ height: nextHeight }) => {
			if (typeof nextHeight === "number" && Number.isFinite(nextHeight) && nextHeight >= 0)
				setHeight(Math.ceil(nextHeight));
		};
		bridge.oncalltool = async (input, extra) => {
			const signal = AbortSignal.any([extra.signal, lifecycle.signal]);
			if (resource.kind === "training") {
				if (input.name === "training_submit") return submit(input.arguments, signal);
				if (!["training_options", "training_preview", "training_status"].includes(input.name))
					throw new KitError("forbidden", "该训练工具仅由可信宿主使用");
			}
			return CallToolResultSchema.parse(await client.callMcpAppTool(sessionId, callId, input, signal));
		};
		void bridge.connect(new PostMessageTransport(target, target)).then(() => {
			if (!lifecycle.signal.aborted) element.srcdoc = sandboxHtml;
		}, report);
		return () => {
			lifecycle.abort();
			void bridge.close().catch(() => undefined);
		};
	}, [callId, client, resource, sessionId, submit]);

	if (failed) return <p role="alert">{t("mcpApp.error")}</p>;
	return (
		<>
			<iframe
				className="block w-full max-h-[55vh] border-0"
				title={t("mcpApp.title")}
				sandbox="allow-scripts"
				ref={frame}
				height={height}
			/>
			{confirmation}
		</>
	);
}

function McpAppLoad({ sessionId, callId, retry }: AppLocation & { retry: () => void }) {
	const client = useKitClient();
	const { t } = useTranslation("chat");
	const [resource, setResource] = useState<McpAppResource>();
	const [failed, setFailed] = useState(false);
	const [open, setOpen] = useState(true);

	useEffect(() => {
		const request = new AbortController();
		void client.mcpApp(sessionId, callId, request.signal).then(
			(data) => {
				if (!request.signal.aborted) setResource(data);
			},
			(error) => {
				if (!request.signal.aborted && !(error instanceof KitError && error.code === "not_found")) setFailed(true);
			},
		);
		return () => request.abort();
	}, [callId, client, sessionId]);

	if (failed) return <ErrorState message={t("mcpApp.error")} onRetry={retry} />;
	if (!resource) return null;
	return (
		<section
			aria-label={t("mcpApp.title")}
			className="my-2 w-full overflow-hidden rounded-[var(--kit-radius-card)] border border-[var(--kit-border-subtle)]"
		>
			<div className="flex justify-end px-2 py-1">
				<PillButton onClick={() => setOpen((value) => !value)} aria-expanded={open} chevron={!open}>
					{t(open ? "mcpApp.close" : "mcpApp.open")}
				</PillButton>
			</div>
			{open && <AppFrame sessionId={sessionId} callId={callId} resource={resource} />}
		</section>
	);
}

function McpAppPanel({ sessionId, callId }: AppLocation) {
	const [attempt, setAttempt] = useState(0);
	return (
		<McpAppLoad key={attempt} sessionId={sessionId} callId={callId} retry={() => setAttempt((value) => value + 1)} />
	);
}

export function McpAppMessagePanels({
	sessionId,
	readOnly,
	message,
}: {
	sessionId: string | null;
	readOnly: boolean;
	message: ChatMessage;
}) {
	const client = useKitClient();
	if (!sessionId || readOnly || !client.supports("mcpApp")) return null;
	return message.parts.map((part) =>
		part.type === "tool" && part.mcp && part.status === "done" ? (
			<McpAppPanel key={`${sessionId}:${part.toolId}`} sessionId={sessionId} callId={part.toolId} />
		) : null,
	);
}
