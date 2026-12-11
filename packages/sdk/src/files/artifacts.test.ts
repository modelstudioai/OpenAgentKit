import { describe, expect, it, vi } from "vitest";
import type { KitClient } from "../providers/kit/client.ts";
import { type ArtifactHost, createArtifactActions } from "./artifacts.ts";

type HostSpy = {
	sandboxed: ReturnType<typeof vi.fn>;
	window: ReturnType<typeof vi.fn>;
	save: ReturnType<typeof vi.fn>;
};

function fakeClient(body: string, deliveredType: string): KitClient {
	return {
		downloadFile: async () => new Response(body, { headers: { "content-type": deliveredType } }),
	} as unknown as KitClient;
}

function fakeHost({ sandboxed = true, window = true, saved = true } = {}): { host: ArtifactHost; spy: HostSpy } {
	const spy: HostSpy = {
		sandboxed: vi.fn(() => (sandboxed ? { show: vi.fn(() => true), close: vi.fn() } : null)),
		window: vi.fn(() => (window ? { show: vi.fn(() => true), close: vi.fn() } : null)),
		save: vi.fn(async () => saved),
	};
	const host: ArtifactHost = {
		reservePreview: spy.window,
		reserveSandboxedPreview: spy.sandboxed,
		save: spy.save,
		fallbackSave: spy.save,
	};
	return { host, spy };
}

const actions = (client: KitClient, host: ArtifactHost) => createArtifactActions(client, host);
const artifacts = (filename: string) => [{ file_id: "file-1", filename }];

describe("artifact 打开动作的预览通道", () => {
	it("声明 text/html 的产物走宿主沙箱通道，show 收到 blob 且不回退下载", async () => {
		const { host, spy } = fakeHost();
		const controller = actions(fakeClient("<p>hi</p>", "application/octet-stream"), host);
		await controller.open("file-1", { contentType: "text/html", artifacts: artifacts("page.html") });
		expect(spy.sandboxed).toHaveBeenCalledWith({ filename: "page.html" });
		expect(spy.window).not.toHaveBeenCalled();
		expect(spy.save).not.toHaveBeenCalled();
	});

	it("无声明类型时按 .html 扩展名路由到沙箱通道", async () => {
		const { host, spy } = fakeHost();
		const controller = actions(fakeClient("<p>hi</p>", "application/octet-stream"), host);
		await controller.open("file-1", { artifacts: artifacts("page.htm") });
		expect(spy.sandboxed).toHaveBeenCalledTimes(1);
		expect(spy.save).not.toHaveBeenCalled();
	});

	it("宿主沙箱能力返回 null 时 HTML 回退下载，不预约新窗口", async () => {
		const { host, spy } = fakeHost({ sandboxed: false });
		const controller = actions(fakeClient("<p>hi</p>", "application/octet-stream"), host);
		await controller.open("file-1", { contentType: "text/html" });
		expect(spy.sandboxed).toHaveBeenCalledTimes(1);
		expect(spy.window).not.toHaveBeenCalled();
		expect(spy.save).toHaveBeenCalledTimes(1);
	});

	it("下载后解析为非 HTML（无声明无扩展、响应是 html）时关闭新窗口目标并回退下载", async () => {
		const { host, spy } = fakeHost();
		const controller = actions(fakeClient("<p>hi</p>", "text/html"), host);
		await controller.open("file-1", { artifacts: [{ file_id: "file-1", filename: "blob-1" }] });
		expect(spy.sandboxed).not.toHaveBeenCalled();
		expect(spy.window).toHaveBeenCalledTimes(1);
		const target = spy.window.mock.results[0]?.value as { close: ReturnType<typeof vi.fn> };
		expect(target.close).toHaveBeenCalledTimes(1);
		expect(spy.save).toHaveBeenCalledTimes(1);
	});

	it("image/png 仍走新窗口通道，text/html 不进新窗口", async () => {
		const { host, spy } = fakeHost();
		const controller = actions(fakeClient("png-bytes", "application/octet-stream"), host);
		await controller.open("file-1", { contentType: "image/png" });
		expect(spy.window).toHaveBeenCalledTimes(1);
		expect(spy.sandboxed).not.toHaveBeenCalled();
	});

	it("image/svg+xml 无沙箱通道授权，不预约任何窗口直接下载", async () => {
		const { host, spy } = fakeHost();
		const controller = actions(fakeClient("<svg/>", "application/octet-stream"), host);
		await controller.open("file-1", { contentType: "image/svg+xml" });
		expect(spy.sandboxed).not.toHaveBeenCalled();
		expect(spy.window).not.toHaveBeenCalled();
		expect(spy.save).toHaveBeenCalledTimes(1);
	});

	it("download() 不预约预览直接保存", async () => {
		const { host, spy } = fakeHost();
		const controller = actions(fakeClient("<p>hi</p>", "application/octet-stream"), host);
		await controller.download("file-1", { contentType: "text/html" });
		expect(spy.sandboxed).not.toHaveBeenCalled();
		expect(spy.save).toHaveBeenCalledTimes(1);
	});

	it("沙箱 show 返回 false 时回退保存", async () => {
		const host: ArtifactHost = {
			reserveSandboxedPreview: () => ({ show: async () => false, close: vi.fn() }),
			save: async () => true,
			fallbackSave: async () => true,
		};
		const save = vi.spyOn(host, "save");
		const controller = actions(fakeClient("<p>hi</p>", "application/octet-stream"), host);
		await controller.open("file-1", { contentType: "text/html" });
		expect(save).toHaveBeenCalledTimes(1);
	});
});
