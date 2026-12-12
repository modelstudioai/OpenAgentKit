import type { MemberAuthController, MemberAuthSnapshot } from "@openagentkit/sdk/auth";
import { useCallback, useEffect, useRef, useState } from "react";
import { finishLogin, requestDesktopLogin } from "./desktop-session.ts";

type Phase = "idle" | "pending" | "cancelled" | "failed" | "confirmed";
export function useDesktopLogin(controller: MemberAuthController, state: MemberAuthSnapshot) {
	const host = typeof window === "undefined" ? undefined : window.kitDesktop;
	const [phase, setPhase] = useState<Phase>("idle");
	const active = useRef(false);
	const run = useCallback(() => {
		if (!host || active.current) return;
		active.current = true;
		setPhase("pending");
		const task =
			host.role === "main" ? requestDesktopLogin(host, controller) : finishLogin(host, controller).then(() => true);
		void task
			.then(
				(done) => setPhase(done ? "confirmed" : "cancelled"),
				() => setPhase("failed"),
			)
			.finally(() => {
				active.current = false;
			});
	}, [host, controller]);

	useEffect(() => {
		if (!host || state.pending) return;
		if (host.role === "main" && state.status === "signed-out" && (phase === "idle" || phase === "confirmed")) run();
		if (host.role === "login" && state.status === "signed-in" && phase === "idle") run();
	}, [run, host, phase, state.pending, state.status]);

	if (!host) return null;
	if (host.role === "login" && state.status !== "signed-in") return null;
	if (host.role === "main" && state.status === "signed-in" && (phase === "idle" || phase === "confirmed")) return null;
	if (state.status === "checking") return null;
	return {
		phase: state.status === "error" ? "failed" : phase,
		retry: () => {
			if (host.role === "login" || state.status === "error") void controller.retry().then(() => setPhase("idle"));
			else run();
		},
	};
}
