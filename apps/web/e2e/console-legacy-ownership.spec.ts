import { createHash } from "node:crypto";
import type {
	LegacyAdminOwnershipApply,
	LegacyAdminOwnershipRequest,
	LegacyAdminOwnershipView,
} from "@openagentkit/sdk/protocol";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { legacyConsoleConfig, openConsoleNavigation } from "./helpers.ts";

const consoleOrigin = "http://localhost:5184";
const title = "迁移旧管理员数据";
const legacyToken = "fixture-legacy-migration-token";
const fingerprint = createHash("sha256").update(legacyToken).digest("hex").slice(0, 8);
const legacy = `admin:admin:${fingerprint}`;
const sessionId = "a".repeat(64);
const target = `admin:oidc:${"b".repeat(64)}`;
const scope: LegacyAdminOwnershipView = {
	legacy_subject: legacy,
	admin_subject: target,
	draft_ids: ["draft_legacy"],
	operation_ids: ["op_legacy"],
	audit_count: 1,
};

async function openConsole(page: Page, api: string, path: "/members" | "/operations") {
	const url = new URL(path, consoleOrigin);
	url.searchParams.set("api", api);
	await page.goto(url.href);
}

test("旧管理员迁移先预览，取消或冲突后仅在重新确认时提交", { tag: ["@desktop", "@mobile"] }, async ({
	page,
	baseURL,
}) => {
	const api = baseURL!;
	const headers = { "access-control-allow-origin": consoleOrigin, "access-control-allow-credentials": "true" };
	const plans: LegacyAdminOwnershipRequest[] = [];
	const applies: LegacyAdminOwnershipApply[] = [];
	const view = {
		role: "admin",
		subject: target,
		session_id: sessionId,
		expires_at: new Date(Date.now() + 12 * 60 * 60_000).toISOString(),
	};
	let migrated = false;
	// 使用已登录的 Console 会话视图。服务端迁移和确认令牌另由三库合同用例覆盖。
	await page.route(`${api}/api/config`, async (route) => {
		const response = await route.fetch();
		const { data } = await response.json();
		await route.fulfill({
			response,
			json: { data: { ...data, login: undefined, adminAuth: { mode: "oidc", redirectUri: `${consoleOrigin}/` } } },
		});
	});
	await page.route(`${api}/api/admin/identity`, (route) => route.fulfill({ headers, json: { data: view } }));
	await page.route(`${api}/api/admin/auth/activity`, (route) => {
		const request = route.request();
		if (request.method() === "OPTIONS") return route.fallback();
		expect(request.method()).toBe("POST");
		expect(request.headers()).toMatchObject({ "x-kit-session": "cookie", "x-kit-session-id": sessionId });
		view.expires_at = new Date(Date.now() + 12 * 60 * 60_000).toISOString();
		return route.fulfill({ headers, json: { data: view } });
	});
	await page.route(`${api}/api/admin/members?*`, (route) => route.fulfill({ headers, json: { data: [] } }));
	await page.route(`${api}/api/admin/audit?*`, (route) =>
		route.fulfill({
			headers,
			json: {
				data: migrated
					? [
							{
								id: 1,
								at: new Date().toISOString(),
								subject: legacy,
								action: "templates.create",
								target: "legacy-template",
								detail: null,
							},
						]
					: [],
				total: migrated ? 1 : 0,
			},
		}),
	);
	await page.route(`${api}/api/admin/legacy-ownership/*`, async (route) => {
		const request = route.request();
		if (request.method() === "OPTIONS") return route.fallback();
		expect(request.method()).toBe("POST");
		expect(request.headers()).toMatchObject({ "x-kit-session": "cookie", "x-kit-session-id": sessionId });
		expect(request.headers()).not.toHaveProperty("authorization");
		expect(request.postData()).not.toContain(legacyToken);
		if (request.url().endsWith("/plan")) {
			plans.push(request.postDataJSON());
			return route.fulfill({
				headers,
				json: {
					data: {
						...scope,
						plan_id: `${"a".repeat(64)}-${plans.length.toString(16).padStart(32, "0")}`,
						confirm_token: `confirmation-${plans.length}`,
						destructive: true,
						expires_at: Date.now() + 60_000,
						diff: [],
					},
				},
			});
		}
		applies.push(request.postDataJSON());
		if (applies.length === 1)
			return route.fulfill({
				headers,
				status: 409,
				json: { error: { code: "conflict", message: "迁移范围已变化，请重新计划" } },
			});
		migrated = true;
		return route.fulfill({ headers, json: { data: scope } });
	});

	await openConsole(page, api, "/members");
	const members = page.getByRole("region", { name: "成员管理", exact: true });
	const open = members.getByRole("button", { name: title, exact: true });
	const dialog = page.getByRole("dialog", { name: title, exact: true });
	const preview = dialog.getByRole("button", { name: "预览迁移", exact: true });
	const confirm = dialog.getByRole("button", { name: "确认迁移", exact: true });
	const region = dialog.getByRole("region", { name: "迁移范围" });
	const tokenInput = dialog.getByLabel("旧管理员 Token", { exact: true });
	const activity = page.waitForResponse(
		(response) => response.url() === `${api}/api/admin/auth/activity` && response.request().method() === "POST",
	);
	await open.click();
	expect((await activity).ok()).toBe(true);
	await expect(tokenInput).toHaveAttribute("type", "password");
	await expect(dialog.getByRole("radio")).toHaveCount(0);
	await expect(dialog.getByLabel("接手账号的 Keycloak sub")).toHaveCount(0);
	await preview.click();
	await expect(dialog.getByText("请输入完整的旧 Token。", { exact: true })).toBeVisible();
	expect(plans).toHaveLength(0);
	await tokenInput.fill(` ${legacyToken} `);
	await preview.click();
	await expect(region).toBeFocused();
	await expect(region.getByText(legacy, { exact: true })).toBeVisible();
	await expect(region.getByText("当前登录的管理员账号", { exact: true })).toBeVisible();
	await expect(region.getByText("draft_legacy", { exact: true })).toBeVisible();
	await expect(region.getByText("op_legacy", { exact: true })).toBeVisible();
	await expect(region.getByText("历史审计条数")).toBeVisible();
	await expect(tokenInput).toHaveCount(0);
	expect(applies).toHaveLength(0);
	await dialog.getByRole("button", { name: "取消", exact: true }).click();
	await expect(dialog).toBeHidden();
	await expect(open).toBeFocused();
	expect(applies).toHaveLength(0);

	await open.click();
	await expect(tokenInput).toHaveValue("");
	await tokenInput.fill(` ${legacyToken} `);
	await preview.click();
	await confirm.click();
	await expect(dialog.getByText("迁移范围已变化，请重新计划")).toBeVisible();
	await expect(confirm).toHaveCount(0);
	expect(applies).toHaveLength(1);
	await preview.click();
	await expect(region).toBeFocused();
	expect(applies).toHaveLength(1);
	await expect(confirm).toBeEnabled();
	await confirm.click();
	await expect(dialog).toBeHidden();
	await expect(open).toBeFocused();
	await expect(page.getByText("旧管理员数据迁移完成。")).toBeVisible();
	await openConsoleNavigation(page);
	await page.getByTestId("operations-tab").click();
	await expect(page.getByRole("cell", { name: "legacy-template" })).toBeVisible();
	await expect(page.getByRole("button", { name: title, exact: true })).toHaveCount(0);
	expect(plans).toEqual(Array.from({ length: 3 }, () => ({ legacy_subject: legacy })));
	expect(applies).toEqual(
		[2, 3].map((n) => ({
			legacy_subject: legacy,
			plan_id: `${"a".repeat(64)}-${n.toString(16).padStart(32, "0")}`,
			confirm_token: `confirmation-${n}`,
		})),
	);
});

test("旧服务不提供 Cookie 登录能力时拒绝旧静态令牌和迁移入口", { tag: "@desktop" }, async ({ page, baseURL }) => {
	await page.addInitScript(() => localStorage.setItem("kit_admin_token", "obsolete-test-value"));
	await legacyConsoleConfig(page);
	const managed: string[] = [];
	page.on("request", (req) => {
		if (new URL(req.url()).pathname.startsWith("/api/admin/")) managed.push(new URL(req.url()).pathname);
	});
	for (const path of ["/operations", "/members"] as const) {
		await openConsole(page, baseURL!, path);
		await expect(page.getByText("当前站点未开放管理端登录，请联系部署管理员。")).toBeVisible();
		await expect(page.getByPlaceholder("ADMIN_TOKEN")).toHaveCount(0);
		await expect(page.getByRole("button", { name: title, exact: true })).toHaveCount(0);
	}
	expect(await page.evaluate(() => localStorage.getItem("kit_admin_token"))).toBeNull();
	expect(managed).toEqual([]);
});
