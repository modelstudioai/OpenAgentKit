import type { AgentSummary } from "@openagentkit/sdk/protocol";
import { useKitClient } from "@openagentkit/sdk/providers/kit/react";
import { Button } from "@openagentpack/kit-chat-ui";
import * as Dialog from "@radix-ui/react-dialog";
import { Bot, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { skydiveHost } from "../../lib/host";
import type { NavigateFn } from "../../lib/use-route";

/** 由 Shell 保留一次展开意图，等新会话连上才消费，避免刷新或回退时再次展开。 */
export function useSkydiveEntry(sessionId: string | null, navigate: NavigateFn, reload: () => void) {
	const [target, setTarget] = useState<string | null>(null);
	useEffect(() => {
		setTarget((current) => (current === sessionId ? current : null));
	}, [sessionId]);
	const onOpened = useCallback(() => {
		setTarget((current) => (current === sessionId ? null : current));
	}, [sessionId]);
	return {
		enter(agent: string, session: string) {
			setTarget(session);
			navigate({ view: "chat", agent, session });
			reload();
		},
		onOpened: target && target === sessionId ? onOpened : undefined,
	};
}

export function SkySwitch({
	agents,
	enter,
}: {
	agents: AgentSummary[];
	enter: (agent: string, session: string) => void;
}) {
	const client = useKitClient();
	const { t } = useTranslation("chat");
	const [show, setShow] = useState(false);
	const [failed, fail] = useState(false);
	const [busy, pending] = useState(false);
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		const open = () => setShow(true);
		const off = skydiveHost()?.subscribe((message) => {
			if (message.kind === "open" && !message.session) open();
		});
		window.addEventListener("kit:sky-switch", open);
		return () => {
			mounted.current = false;
			off?.();
			window.removeEventListener("kit:sky-switch", open);
		};
	}, []);
	async function choose(agentSlug: string) {
		if (busy) return;
		pending(true);
		fail(false);
		try {
			const result = await client.createSession({ agentSlug });
			if (!mounted.current) return;
			setShow(false);
			enter(agentSlug, result.session_id);
		} catch {
			if (mounted.current) fail(true);
		} finally {
			if (mounted.current) pending(false);
		}
	}
	return (
		<Dialog.Root
			open={show}
			onOpenChange={(v) => {
				if (!busy) setShow(v);
			}}
		>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] place-items-center bg-[var(--kit-overlay)] p-4 data-[state=closed]:[animation:var(--kit-animate-overlay-out)] data-[state=open]:[animation:var(--kit-animate-overlay-in)]">
					<Dialog.Content className="flex max-h-[85dvh] w-full min-w-0 max-w-sm flex-col gap-3 rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-4 text-[length:var(--kit-text-label)] text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)] data-[state=closed]:[animation:var(--kit-animate-dialog-out)] data-[state=open]:[animation:var(--kit-animate-dialog-in)]">
						<div className="space-y-1">
							<Dialog.Title className="text-[length:var(--kit-text-heading)] font-medium">
								{t("sky.switch")}
							</Dialog.Title>
							<Dialog.Description className="text-[var(--kit-fg-muted)]">{t("sky.new")}</Dialog.Description>
						</div>
						<div className="max-h-64 min-h-0 space-y-1 overflow-y-auto overscroll-contain p-1">
							{agents
								.filter((a) => a.permission !== "read")
								.map((a) => (
									<Button
										key={a.slug}
										variant="ghost"
										disabled={busy}
										className="w-full"
										onClick={() => void choose(a.slug)}
									>
										<Bot aria-hidden="true" className="text-[var(--kit-fg-muted)]" />
										<span className="flex-1 truncate text-left" title={a.display_name}>
											{a.display_name}
										</span>
										<ChevronRight aria-hidden="true" className="text-[var(--kit-fg-muted)]" />
									</Button>
								))}
						</div>
						{failed && (
							<p role="alert" className="text-[var(--kit-danger)]">
								{t("sky.error")}
							</p>
						)}
						<Dialog.Close asChild>
							<Button variant="outline" className="self-end" disabled={busy}>
								{t("inbox.cancel")}
							</Button>
						</Dialog.Close>
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
