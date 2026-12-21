import type { MemberUsageLimitView } from "@openagentkit/sdk/protocol";
import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import { initI18n } from "../../i18n/index.ts";
import MemberUsageView from "./member-usage-view.vue";

it("跨过计量切换和重置时间不主动刷新，手动与恢复前台仍可刷新", async () => {
	await initI18n();
	const metric = { limit: null, used: 20, remaining: null, status: "ok" } as const;
	const view: MemberUsageLimitView = {
		member_id: "member",
		month: "2026-10",
		reset_at: "2026-11-01T00:00:00Z",
		cutover_at: "2026-10-26T16:00:00Z",
		accounting_started_at: "2026-10-26T00:00:00Z",
		limits: { monthly_tokens: null, monthly_active_seconds: null, daily_tokens: null, daily_active_seconds: null },
		override: null,
		tokens: metric,
		active_seconds: metric,
		day_state: { day: "2026-10-26", reset_at: "2026-10-27T00:00:00Z", tokens: metric, active_seconds: metric },
		daily: [{ day: "2026-10-26", tokens: 20, active_seconds: 20 }],
	};
	const onReload = vi.fn();
	vi.useFakeTimers({ now: new Date("2026-10-26T15:59:00Z") });
	try {
		const wrapper = mount(MemberUsageView, { props: { view, loading: false, error: null, onReload } });
		try {
			vi.advanceTimersByTime(24 * 60 * 60 * 1000);
			expect(onReload).not.toHaveBeenCalled();
			await wrapper.get("header button").trigger("click");
			expect(onReload).toHaveBeenCalledTimes(1);
			window.dispatchEvent(new Event("focus"));
			document.dispatchEvent(new Event("visibilitychange"));
			vi.advanceTimersByTime(300);
			expect(onReload).toHaveBeenCalledTimes(2);
			window.dispatchEvent(new Event("focus"));
		} finally {
			wrapper.unmount();
		}
		vi.advanceTimersByTime(300);
		expect(onReload).toHaveBeenCalledTimes(2);
	} finally {
		vi.useRealTimers();
	}
});
