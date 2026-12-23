import type { MemberUsageLimitView } from "@openagentkit/sdk/protocol";
import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import { initI18n } from "../../i18n/index.ts";
import MemberUsageView from "./member-usage-view.vue";

function usageView(): MemberUsageLimitView {
	const metric = { limit: null, used: 20, remaining: null, status: "ok" } as const;
	return {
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
}

it("跨过计量切换和重置时间不主动刷新，手动与恢复前台仍可刷新", async () => {
	await initI18n();
	const view = usageView();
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

it("时长卡显示暂记和缺口，未知的零小计不显示为零消耗，补齐后恢复正常展示", async () => {
	const i18n = await initI18n();
	await i18n.changeLanguage("zh-CN");
	const view = usageView();
	view.accounting_version = "event_v1";
	view.limits.daily_active_seconds = 60;
	view.limits.monthly_active_seconds = 120;
	view.active_seconds = {
		limit: 120,
		used: 50.125,
		remaining: 69.875,
		status: "ok",
		provisional_seconds: 10.125,
		incomplete: true,
	};
	view.day_state.active_seconds = { limit: 60, used: 0, remaining: 60, status: "ok", incomplete: true };
	const wrapper = mount(MemberUsageView, { props: { view, loading: false, error: null } });
	try {
		const monthly = wrapper.get('[data-testid="limit-active_seconds"]');
		const daily = wrapper.get('[data-testid="limit-daily-active_seconds"]');
		expect(monthly.text()).toContain("50.125 秒");
		expect(monthly.text()).toContain("10.125 秒暂记");
		expect(monthly.text()).toContain("暂余 69.875 秒");
		expect(monthly.text()).toContain("部分时长缺少记录");
		expect(daily.findAll("dd").map((node) => node.text())).toEqual(["暂无可确认时长", "60 秒", "待确认"]);
		expect(daily.find('[role="progressbar"]').exists()).toBe(false);
		const complete = { ...view.active_seconds, used: 30, remaining: 90, provisional_seconds: 0, incomplete: false };
		await wrapper.setProps({ view: { ...view, active_seconds: complete } });
		expect(monthly.text()).not.toMatch(/暂记|暂余|缺少记录/);
		expect(monthly.text()).toContain("90 秒");
	} finally {
		wrapper.unmount();
	}
});
