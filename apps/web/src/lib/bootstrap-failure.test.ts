import { describe, expect, it } from "vitest";
import { bootstrapFailureMessage, isServerUnreachable } from "./bootstrap-failure.ts";

const copy = {
	fallback: "无法读取服务配置",
	body: "窗口保持打开。服务器恢复后可以重试。",
	addressLine: "要连接的服务器：http://127.0.0.1:8787",
	fixedAddress: "这个地址在构建时写入，窗口里不能修改。",
};

describe("启动时连不上服务器", () => {
	it("桌面壳保持窗口，并写明构建时的地址", () => {
		const error = new TypeError("Failed to fetch");
		expect(isServerUnreachable(error)).toBe(true);
		expect(
			bootstrapFailureMessage({
				error,
				address: "http://127.0.0.1:8787",
				desktop: true,
				...copy,
			}),
		).toBe(
			[
				"窗口保持打开。服务器恢复后可以重试。",
				"要连接的服务器：http://127.0.0.1:8787",
				"这个地址在构建时写入，窗口里不能修改。",
			].join("\n"),
		);
	});

	it("浏览器不提示地址已写死", () => {
		expect(
			bootstrapFailureMessage({
				error: new TypeError("Failed to fetch"),
				address: "https://kit.example.com",
				desktop: false,
				...copy,
				addressLine: "要连接的服务器：https://kit.example.com",
			}),
		).toBe(["窗口保持打开。服务器恢复后可以重试。", "要连接的服务器：https://kit.example.com"].join("\n"));
	});

	it("协议错误仍展示原文", () => {
		const error = new Error("客户端与服务端协议版本不兼容，请同步升级");
		expect(isServerUnreachable(error)).toBe(false);
		expect(
			bootstrapFailureMessage({
				error,
				address: "http://127.0.0.1:8787",
				desktop: true,
				...copy,
			}),
		).toBe(error.message);
	});
});
