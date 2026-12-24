import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { MongoClient } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redactSecrets } from "../src/config.ts";
import { createMongoMessageClient, createMongoMessageCollection } from "../src/store/mongodb-messages.ts";
import { testConfig } from "./helpers/config.ts";

let dataDir: string;
beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "kit-mongo-config-"));
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(dataDir, { recursive: true, force: true });
});

function config(env: NodeJS.ProcessEnv = {}) {
	return testConfig({ KIT_GATEWAY: "mock", KIT_DATA_DIR: dataDir, KIT_MONGODB_URL: undefined, ...env });
}

describe("MongoDB 单连接串", () => {
	it("保留缺省连接和 off 开关", () => {
		expect(config().mongodb?.url).toBe("mongodb://127.0.0.1:27017/kit");
		expect(config({ KIT_MONGODB_URL: "off" }).mongodb).toBeUndefined();
	});

	it.each([
		"mongodb://db.example.test:27017/kit?authSource=admin",
		"mongodb://db1.example.test:3717,db2.example.test:3717/kit?replicaSet=kit-rs&authSource=admin",
		"mongodb+srv://cluster.example.test/kit?authSource=admin",
	])("只填写 %s，连接层还原原始凭据且保留目标与参数", (targetUrl) => {
		const password = "  fixture@:#?%$[]中文  ";
		const url = targetUrl.replace("://", `://member@team:${password}@`);
		const env = parseEnv(`KIT_MONGODB_URL='${url}'`);
		const resolved = config(env).mongodb!.url;
		const client = createMongoMessageClient(resolved);
		const target = new MongoClient(targetUrl);
		// 使用真实驱动解析，不建立网络连接。
		expect(resolved).toBe(url);
		expect(client.options.credentials?.username).toBe("member@team");
		expect(client.options.credentials?.password).toBe(password);
		expect(client.options.credentials?.source).toBe("admin");
		expect(client.options.dbName).toBe("kit");
		expect(client.options.hosts.map(String)).toEqual(target.options.hosts.map(String));
		expect(client.options.srvHost).toBe(target.options.srvHost);
		expect(client.options.replicaSet).toBe(target.options.replicaSet);
	});

	it.each(["fixture@value", "fixture#value", "fixture:value", "fixture?value", "fixture%value", "  中文 $[]  "])(
		"兼容密码中的可识别字符：%s",
		(password) => {
			const url = `mongodb://member:${password}@db.example.test/kit?authSource=admin`;
			expect(
				createMongoMessageClient(config({ KIT_MONGODB_URL: url }).mongodb!.url).options.credentials?.password,
			).toBe(password);
		},
	);

	it("已编码连接串兼容路径字符和查询参数中的 @，不重复编码", () => {
		const url =
			"mongodb://member%40team:fixture%40%23%25%2F@db.example.test/kit?authSource=admin&appName=client@team/preview";
		expect(config({ KIT_MONGODB_URL: url }).mongodb?.url).toBe(url);
		const client = createMongoMessageClient(url);
		expect(client.options.credentials?.username).toBe("member@team");
		expect(client.options.credentials?.password).toBe("fixture@#%/");
		expect(client.options.appName).toBe("client@team/preview");
		expect(client.options.hosts.map(String)).toEqual(["db.example.test:27017"]);
	});

	it("混合输入保留 %HH 语义；字面的 %40 使用 %2540 表示", () => {
		const mixed = createMongoMessageClient("mongodb://member:fixture%40#@db.example.test/kit");
		expect(mixed.options.credentials?.password).toBe("fixture@#");
		const literal = createMongoMessageClient("mongodb://member:fixture%2540#@db.example.test/kit");
		expect(literal.options.credentials?.password).toBe("fixture%40#");
	});

	it.each([
		"mongodb://member:fixture/path@db.example.test/kit",
		"mongodb://member:fixture#@other.example.test/path@db.example.test/kit",
		"mongodb://db.example.test:27017/kit?appName=@other.example.test/kit",
		"mongodb://member:fixture#@db.example.test/kit?appName=@other.example.test/kit",
		"mongodb://member:fixture#@/kit",
		"mongodb://member:fixture#@db.example.test:bad/kit",
		"mongodb://member:fixture@\ud800@db.example.test/kit",
		"mongodb://member:fixture%fa#@db.example.test/kit",
		"mongodb://member:fixture#@db.example.test/kit?unsupported=true",
	])("歧义或无效连接串拒绝猜测，不在错误中暴露凭据：%s", (url) => {
		expect(() => createMongoMessageClient(url)).toThrow(
			new Error("KIT_MONGODB_URL 无效；请核对地址和参数，无法明确识别的凭据须手动百分号编码"),
		);
	});

	it.each(["https://db.example.test/kit", "mongodb://db.example.test:27017"])("保留协议和数据库名校验：%s", (url) => {
		expect(() => config({ KIT_MONGODB_URL: url })).toThrow(/KIT_MONGODB_URL 必须/);
	});

	it("未加引号的 # 已被 .env 截断，不能在连接层恢复", () => {
		const env = parseEnv("KIT_MONGODB_URL=mongodb://member:fixture#value@db.example.test/kit");
		expect(env.KIT_MONGODB_URL).toBe("mongodb://member:fixture");
		expect(() => config(env)).toThrow("KIT_MONGODB_URL 必须包含数据库名");
	});

	it("原始与已编码密码均脱敏，包括空格和多个 @", () => {
		expect(
			redactSecrets("KIT_MONGODB_URL='mongodb://member:fixture@# with spaces@db.example.test/kit'\nPORT=8787"),
		).toBe("KIT_MONGODB_URL='mongodb://member:***@db.example.test/kit'\nPORT=8787");
		expect(redactSecrets("mongodb+srv://member:fixture%40%23%25@db.example.test/kit")).toBe(
			"mongodb+srv://member:***@db.example.test/kit",
		);
		const multiple = redactSecrets(
			"mongodb://member:first-secret@db1.test/kit mongodb://member:second-secret@db2.test/kit",
		);
		expect(multiple).not.toContain("first-secret");
		expect(multiple).not.toContain("second-secret");
	});

	it("正文集合延迟连接，连接失败不触发编码重连", async () => {
		const error = new Error("Authentication failed");
		const connect = vi.spyOn(MongoClient.prototype, "connect").mockRejectedValue(error);
		const collection = createMongoMessageCollection("mongodb://member:fixture#value@db.example.test/kit");
		expect(connect).not.toHaveBeenCalled();
		try {
			await expect(collection.range("fixture-session", undefined, 10)).rejects.toBe(error);
			expect(connect).toHaveBeenCalledTimes(1);
		} finally {
			await collection.close();
		}
	});
});
