import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

function roots(config?: unknown) {
	return loadConfig({
		KIT_GATEWAY: "mock",
		KIT_DATA_DIR: tmpdir(),
		...(config === undefined ? {} : { KIT_MA_CHAT_FILE_ROOTS: JSON.stringify(config) }),
	}).maChatFileRoots;
}

it("MA 目录独立按入口和成员绑定，默认无授权", () => {
	expect(roots()?.size).toBe(0);
	const dir = join(tmpdir(), "ma-read");
	const configured = roots({ assistant: { member_roots: { member_one: dir } } });
	expect(configured?.get("assistant")?.members?.get("member_one")).toEqual({ root: dir });
	expect(configured?.get("assistant")?.members?.get("member_two")).toBeUndefined();
	expect(configured?.get("other")).toBeUndefined();
});

it("只按 MA 成员授权开启可写目录和 Shell", () => {
	const members = roots({
		assistant: {
			member_roots: {
				writer: { path: "/local", writable_roots: ["/local/src"] },
				shell: { path: "/local", bash: true },
			},
		},
	})?.get("assistant")?.members;
	expect(members?.get("writer")).toEqual({ root: "/local", writableRoots: ["/local/src"] });
	expect(members?.get("shell")).toEqual({ root: "/local", bash: true });
});

it.each([
	{ assistant: "/shared" },
	{ assistant: { shared: "/shared", member_roots: {} } },
	{ assistant: { member_roots: { member_one: "relative" } } },
	{ assistant: { member_roots: { member_one: { path: "/local", writable_roots: ["relative"] } } } },
	{ assistant: { member_roots: { member_one: { path: "/local", writable_roots: ["/local-other"] } } } },
	{ assistant: { member_roots: { member_one: { path: "/local", bash: "true" } } } },
	{ assistant: { member_roots: { member_one: { path: "/local", write: true } } } },
])("MA 目录配置拒绝共享根、相对路径和未知或无效的权限", (config) => {
	expect(() => roots(config)).toThrow(/KIT_MA_CHAT_FILE_ROOTS/);
});
