import type { ArtifactDescriptor } from "@openagentkit/sdk/protocol";
import { createKitClient } from "@openagentkit/sdk/providers/kit";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
	ARTIFACT_POLL_INTERVAL_MS,
	canPreviewSessionArtifact,
	createArtifactPoller,
	createSessionArtifacts,
} from "./session-artifacts.ts";

it("预览入口匹配宿主能力，HTML 仅在配置沙箱后开放", () => {
	expect(canPreviewSessionArtifact("REPORT.PDF", "application/octet-stream")).toBe(true);
	expect(canPreviewSessionArtifact("report.html")).toBe(false);
	expect(canPreviewSessionArtifact("report.html", undefined, true)).toBe(true);
	expect(canPreviewSessionArtifact("report.pdf", "image/svg+xml", true)).toBe(false);
	expect(canPreviewSessionArtifact("report.pptx", undefined, true)).toBe(false);
});

describe("会话产物补取器", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("执行期间按间隔补取，停止后不再触发", () => {
		const refresh = vi.fn();
		const poller = createArtifactPoller(refresh, 1000);
		poller.start();
		expect(poller.running).toBe(true);
		vi.advanceTimersByTime(2500);
		expect(refresh).toHaveBeenCalledTimes(2);
		poller.stop();
		expect(poller.running).toBe(false);
		vi.advanceTimersByTime(5000);
		expect(refresh).toHaveBeenCalledTimes(2);
	});

	it("重复启动不叠加定时器，未启动时停止安全", () => {
		const refresh = vi.fn();
		const poller = createArtifactPoller(refresh, 1000);
		poller.stop();
		poller.start();
		poller.start();
		poller.start();
		vi.advanceTimersByTime(1000);
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it("缺省间隔与侧栏运行态轮询同量级", () => {
		const refresh = vi.fn();
		const poller = createArtifactPoller(refresh);
		poller.start();
		vi.advanceTimersByTime(ARTIFACT_POLL_INTERVAL_MS - 1);
		expect(refresh).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(refresh).toHaveBeenCalledTimes(1);
	});
});

const files = (...data: ArtifactDescriptor[]) => Response.json({ data });
const report = { file_id: "report", filename: "报告.pdf", size: 100 };
const chart = { file_id: "chart", filename: "图表.png" };
const flush = () => vi.advanceTimersByTimeAsync(0);
function fixture() {
	const fetchImpl = vi.fn<typeof fetch>(async () => files());
	const client = createKitClient({ baseUrl: "https://kit.example", fetchImpl });
	const feed = createSessionArtifacts(client, "session");
	const start = () => {
		const stop = feed.start();
		if (stop) onTestFinished(stop);
		return stop;
	};
	return { feed, fetchImpl, start };
}

describe("会话产物清单", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("执行中慢请求跨越多个轮询周期仍可返回，回合结束与重新展开只追加一次补取", async () => {
		const { feed, start, fetchImpl } = fixture();
		let resolve!: (response: Response) => void;
		fetchImpl
			.mockImplementationOnce(
				() =>
					new Promise((done) => {
						resolve = done;
					}),
			)
			.mockResolvedValueOnce(files(report, chart));
		const received: ArtifactDescriptor[][] = [];
		feed.subscribe(() => received.push(feed.getSnapshot().files));
		start();
		feed.setActivity(true, true);
		await vi.advanceTimersByTimeAsync(12000);
		feed.setActivity(true, false);
		feed.setActivity(false, false);
		feed.setActivity(false, true);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
		resolve(files(report));
		await vi.advanceTimersByTimeAsync(40000);
		expect(received).toEqual([[report], [report, chart]]);
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it("执行期间前台每 4 秒补取，面板收起或页面隐藏时降频，可见时立即更新", async () => {
		const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
		vi.stubGlobal("document", page);
		const { feed, start, fetchImpl } = fixture();
		fetchImpl.mockResolvedValueOnce(files()).mockResolvedValueOnce(files(report));
		start();
		feed.setActivity(true, true);
		await vi.advanceTimersByTimeAsync(4000);
		expect(feed.getSnapshot().files).toEqual([report]);
		feed.setActivity(true, false);
		await vi.advanceTimersByTimeAsync(19999);
		expect(fetchImpl).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(fetchImpl).toHaveBeenCalledTimes(3);
		feed.setActivity(true, true);
		await flush();
		expect(fetchImpl).toHaveBeenCalledTimes(4);
		page.visibilityState = "hidden";
		page.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(12000);
		expect(fetchImpl).toHaveBeenCalledTimes(4);
		page.visibilityState = "visible";
		page.dispatchEvent(new Event("visibilitychange"));
		await flush();
		expect(fetchImpl).toHaveBeenCalledTimes(5);
	});

	it("首拉失败可重试，SSE 元数据优先，后台失败保留最后成功的清单", async () => {
		const { feed, start, fetchImpl } = fixture();
		fetchImpl
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValueOnce(files(report, chart))
			.mockRejectedValueOnce(new Error("offline"));
		const event = { file_id: report.file_id, filename: "正式报告.pdf" };
		start();
		expect(feed.project(feed.getSnapshot().files, [event])).toEqual([event]);
		await flush();
		expect(feed.getSnapshot()).toMatchObject({ error: true, loading: false });
		feed.retry();
		expect(feed.getSnapshot()).toMatchObject({ error: false, loading: true });
		await flush();
		const snapshot = feed.getSnapshot();
		expect(feed.project(snapshot.files, [event])).toEqual([{ ...report, ...event }, chart]);
		feed.setActivity(true, true);
		await vi.advanceTimersByTimeAsync(4000);
		expect(feed.getSnapshot()).toBe(snapshot);
	});

	it("产物未变不发布快照，SSE 文本更新不重建清单，文件变化仅替换对应项", async () => {
		const { feed, start, fetchImpl } = fixture();
		fetchImpl.mockImplementation(async () => files(report));
		const listener = vi.fn();
		feed.subscribe(listener);
		start();
		feed.setActivity(true, true);
		await vi.advanceTimersByTimeAsync(8000);
		expect(listener).toHaveBeenCalledTimes(1);
		const { files: remote } = feed.getSnapshot();
		const initial = feed.project(remote, [chart]);
		expect(feed.project(remote, [{ ...chart }])).toBe(initial);
		const changed = feed.project(remote, [{ ...chart, size: 33 }]);
		expect(changed[0]).toBe(initial[0]);
		expect(changed[1]?.size).toBe(33);
		expect(feed.project(remote, [])).toEqual([report]);
	});
});
