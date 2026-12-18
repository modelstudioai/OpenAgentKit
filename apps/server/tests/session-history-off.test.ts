import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/store/db.ts";
import { createTestApp } from "./helpers/http.ts";
import { employeeHeaders, routeTestConfig } from "./helpers/route-subject.ts";
import { createKitServices } from "./helpers/services.ts";

const json = { "content-type": "application/json", "x-kit-protocol-version": "3.0.0" };
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	vi.restoreAllMocks();
	for (const close of cleanup.splice(0).reverse()) await close();
});

async function makeApp() {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-history-off-"));
	const config = routeTestConfig({
		KIT_GATEWAY: "mock",
		KIT_DATA_DIR: dataDir,
		ADMIN_TOKEN: "admin-token",
		KIT_MONGODB_URL: "off",
	});
	const services = createKitServices(config, await openDatabase(dataDir));
	cleanup.push(async () => {
		await services.close();
		rmSync(dataDir, { recursive: true, force: true });
	});
	return { app: createTestApp(services), services };
}

describe("KIT_MONGODB_URL=off", () => {
	it("员工历史直接读云端事件页，不补同步也不写本地", async () => {
		const { app, services } = await makeApp();
		expect(services.config.mongodb).toBeUndefined();
		expect(services.sessionMessageSync.messages.configured).toBe(false);
		await services.catalog.upsert({
			slug: "assistant",
			display_name: "Assistant",
			remote_agent_id: "agent_mock_assistant",
		});
		await services.catalog.setStatus("assistant", "listed");
		const headers = { ...json, ...employeeHeaders("staff_off") };
		const created = await app.request("/api/kit/sessions", {
			method: "POST",
			headers,
			body: JSON.stringify({ agent_slug: "assistant", title: "关闭回写" }),
		});
		expect(created.status).toBe(201);
		const { data: session } = (await created.json()) as { data: { session_id: string } };
		await services.gateway.sendMessage(session.session_id, { text: "云端正文" });
		await vi.waitFor(async () => expect((await services.gateway.getSession(session.session_id))?.status).toBe("idle"));

		const listEvents = vi.spyOn(services.gateway, "listEvents");
		const listMessagePage = vi.spyOn(services.gateway, "listMessagePage");
		const listed = await app.request("/api/kit/sessions", { headers });
		expect(listed.status).toBe(200);
		expect(await listed.text()).toContain(session.session_id);

		const history = await app.request(`/api/kit/sessions/${session.session_id}/events?limit=20`, { headers });
		expect(history.status).toBe(200);
		const page = (await history.json()) as { data: Array<{ content?: unknown }>; next_page_token: string | null };
		expect(JSON.stringify(page.data)).toContain("云端正文");
		expect(listEvents).toHaveBeenCalledWith(session.session_id, expect.objectContaining({ limit: 20 }));
		expect(listMessagePage).not.toHaveBeenCalled();

		const next = await app.request(
			`/api/kit/sessions/${session.session_id}/events?page_token=page:0&after_id=evt_missing`,
			{ headers },
		);
		expect(next.status).toBe(200);
		expect(listEvents).toHaveBeenLastCalledWith(
			session.session_id,
			expect.objectContaining({ limit: 100, pageToken: "page:0", afterId: "evt_missing" }),
		);
	});
});
