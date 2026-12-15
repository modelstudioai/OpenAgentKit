import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BailianCredentials } from "../config.ts";
import { ensureWebhookSigningSecret, probeWebhookEndpoint, webhookCallbackUrl } from "./webhook-endpoint.ts";

const credentials: BailianCredentials = {
	apiKey: "sk-test-key",
	baseUrl: "https://example.test/api/v1/agentstudio",
};
const cleanup: string[] = [];
afterEach(() => {
	for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
	const dir = mkdtempSync(join(tmpdir(), "kit-webhook-endpoint-"));
	cleanup.push(dir);
	return dir;
}

describe("终态回调端点", () => {
	it("把公网源地址补成回调路径", () => {
		expect(webhookCallbackUrl("https://kit.example.com/")).toBe("https://kit.example.com/api/kit/webhooks/bailian");
		expect(webhookCallbackUrl("https://kit.example.com/api/kit/webhooks/bailian")).toBe(
			"https://kit.example.com/api/kit/webhooks/bailian",
		);
	});

	it("拒绝本机和私网地址，且不请求百炼", async () => {
		const fetchImpl = () => Promise.reject(new Error("should not fetch"));
		await expect(
			ensureWebhookSigningSecret({
				dataDir: tempDir(),
				publicUrl: "http://127.0.0.1:8787",
				credentials,
				fetchImpl,
			}),
		).rejects.toThrow(/公网/);
	});

	it("创建一次并复用保存的签名密钥", async () => {
		const dataDir = tempDir();
		const posts: string[] = [];
		const fetchImpl = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			posts.push(`${init?.method ?? "GET"} ${String(input)}`);
			expect(String(init?.body)).not.toContain(credentials.apiKey);
			return Promise.resolve(
				new Response(
					JSON.stringify({
						id: "wep_01",
						signing_secret: "whsec_YWI=",
						url: "https://kit.example.com/api/kit/webhooks/bailian",
					}),
					{ status: 200 },
				),
			);
		};
		const first = await ensureWebhookSigningSecret({
			dataDir,
			publicUrl: "https://kit.example.com",
			credentials,
			fetchImpl,
		});
		const second = await ensureWebhookSigningSecret({
			dataDir,
			publicUrl: "https://kit.example.com",
			credentials,
			fetchImpl,
		});
		expect(first).toBe("whsec_YWI=");
		expect(second).toBe(first);
		expect(posts).toEqual(["POST https://example.test/api/v1/agentstudio/webhook_endpoints"]);
	});

	it("地址变化时删除旧端点并新建", async () => {
		const dataDir = tempDir();
		const methods: string[] = [];
		let created = 0;
		const fetchImpl = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			methods.push(`${init?.method ?? "GET"} ${String(input)}`);
			if ((init?.method ?? "GET") === "DELETE") return Promise.resolve(new Response("{}", { status: 200 }));
			created += 1;
			return Promise.resolve(
				new Response(JSON.stringify({ id: `wep_0${created}`, signing_secret: "whsec_YWI=" }), { status: 201 }),
			);
		};
		await ensureWebhookSigningSecret({ dataDir, publicUrl: "https://kit.example.com", credentials, fetchImpl });
		await ensureWebhookSigningSecret({ dataDir, publicUrl: "https://other.example.com", credentials, fetchImpl });
		expect(methods.map((line) => line.split(" ")[0])).toEqual(["POST", "POST", "DELETE"]);
	});

	it("本地丢失且云上同 URL 已存在时，不自动重置签名", async () => {
		const dataDir = tempDir();
		const methods: string[] = [];
		const fetchImpl = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			const method = init?.method ?? "GET";
			const url = String(input);
			methods.push(`${method} ${url}`);
			if (method === "POST" && url.endsWith("/webhook_endpoints")) {
				return Promise.resolve(
					new Response(JSON.stringify({ error: { code: "11800011", message: "an active webhook with the same url already exists" } }), {
						status: 409,
					}),
				);
			}
			if (method === "GET" && url.endsWith("/webhook_endpoints")) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							data: [{ id: "wep_existing", url: "https://kit.example.com/api/kit/webhooks/bailian", status: "ACTIVE" }],
						}),
						{ status: 200 },
					),
				);
			}
			return Promise.reject(new Error(`unexpected ${method} ${url}`));
		};
		await expect(
			ensureWebhookSigningSecret({
				dataDir,
				publicUrl: "https://kit.example.com",
				credentials,
				fetchImpl,
			}),
		).rejects.toThrow(/KIT_WEBHOOK_SIGNING_SECRET|签名密钥/);
		expect(methods.map((line) => line.split(" ")[0])).toEqual(["POST", "GET"]);
		expect(methods.some((line) => line.includes("reset_secret"))).toBe(false);
	});

	it("探测失败后仍复用已登记密钥，不触发重建", async () => {
		const dataDir = tempDir();
		let creates = 0;
		const fetchImpl = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			const method = init?.method ?? "GET";
			const url = String(input);
			if (method === "POST" && url.endsWith("/webhook_endpoints")) {
				creates += 1;
				return Promise.resolve(
					new Response(JSON.stringify({ id: "wep_01", signing_secret: "whsec_YWI=" }), { status: 200 }),
				);
			}
			if (method === "POST" && url.endsWith("/test")) {
				return Promise.resolve(new Response("bad gateway", { status: 502 }));
			}
			return Promise.reject(new Error(`unexpected ${method} ${url}`));
		};
		const first = await ensureWebhookSigningSecret({
			dataDir,
			publicUrl: "https://kit.example.com",
			credentials,
			fetchImpl,
		});
		const probed = await probeWebhookEndpoint({ dataDir, publicUrl: "https://kit.example.com", credentials, fetchImpl });
		expect(probed.detail).toMatch(/502|连通失败/);
		const second = await ensureWebhookSigningSecret({
			dataDir,
			publicUrl: "https://kit.example.com",
			credentials,
			fetchImpl,
		});
		expect(second).toBe(first);
		expect(creates).toBe(1);
	});

	it("切换工作空间后不复用旧登记，切回可恢复", async () => {
		const dataDir = tempDir();
		const posts: string[] = [];
		const fetchImpl = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			posts.push(`${init?.method ?? "GET"} ${String(input)}`);
			return Promise.resolve(
				new Response(JSON.stringify({ id: `wep_${posts.length}`, signing_secret: `whsec_${posts.length}` }), {
					status: 200,
				}),
			);
		};
		const secretA = await ensureWebhookSigningSecret({
			dataDir,
			publicUrl: "https://kit.example.com",
			credentials: { ...credentials, baseUrl: "https://ws-a.example/api/v1/agentstudio" },
			fetchImpl,
		});
		await ensureWebhookSigningSecret({
			dataDir,
			publicUrl: "https://kit.example.com",
			credentials: { ...credentials, baseUrl: "https://ws-b.example/api/v1/agentstudio" },
			fetchImpl,
		});
		const restored = await ensureWebhookSigningSecret({
			dataDir,
			publicUrl: "https://kit.example.com",
			credentials: { ...credentials, baseUrl: "https://ws-a.example/api/v1/agentstudio" },
			fetchImpl,
		});
		expect(restored).toBe(secretA);
		expect(posts).toEqual([
			"POST https://ws-a.example/api/v1/agentstudio/webhook_endpoints",
			"POST https://ws-b.example/api/v1/agentstudio/webhook_endpoints",
		]);
	});

	it("旧记录缺少 serviceUrl 时不会把 A 的密钥关联到 B", async () => {
		const dataDir = tempDir();
		const { writeFileSync } = await import("node:fs");
		writeFileSync(
			join(dataDir, "webhook-endpoint.json"),
			JSON.stringify({
				publicUrl: "https://kit.example.com",
				url: "https://kit.example.com/api/kit/webhooks/bailian",
				id: "wep_legacy",
				signingSecret: "whsec_legacy",
				status: "active",
			}),
		);
		const posts: string[] = [];
		const fetchImpl = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			const method = init?.method ?? "GET";
			const url = String(input);
			posts.push(`${method} ${url}`);
			if (method === "GET" && url.endsWith("/webhook_endpoints")) {
				return Promise.resolve(new Response(JSON.stringify({ data: [] }), { status: 200 }));
			}
			return Promise.resolve(
				new Response(JSON.stringify({ id: "wep_b", signing_secret: "whsec_b" }), { status: 200 }),
			);
		};
		const secret = await ensureWebhookSigningSecret({
			dataDir,
			publicUrl: "https://kit.example.com",
			credentials: { ...credentials, baseUrl: "https://ws-b.example/api/v1/agentstudio" },
			fetchImpl,
		});
		expect(secret).toBe("whsec_b");
		expect(secret).not.toBe("whsec_legacy");
		expect(posts.some((line) => line.startsWith("POST https://ws-b.example"))).toBe(true);
	});

	it("探测失败写入 probeStatus，登记 status 仍为 active", async () => {
		const dataDir = tempDir();
		const fetchImpl = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			const method = init?.method ?? "GET";
			const url = String(input);
			if (method === "POST" && url.endsWith("/webhook_endpoints")) {
				return Promise.resolve(
					new Response(JSON.stringify({ id: "wep_01", signing_secret: "whsec_YWI=" }), { status: 200 }),
				);
			}
			if (method === "POST" && url.endsWith("/test")) {
				return Promise.resolve(new Response("bad gateway", { status: 502 }));
			}
			return Promise.reject(new Error(`unexpected ${method} ${url}`));
		};
		await ensureWebhookSigningSecret({
			dataDir,
			publicUrl: "https://kit.example.com",
			credentials,
			fetchImpl,
		});
		const probed = await probeWebhookEndpoint({
			dataDir,
			publicUrl: "https://kit.example.com",
			credentials,
			fetchImpl,
		});
		expect(probed.status).toBe("active");
		expect(probed.probeStatus).toBe("failed");
		expect(probed.detail).toMatch(/502|连通失败/);
	});
});
