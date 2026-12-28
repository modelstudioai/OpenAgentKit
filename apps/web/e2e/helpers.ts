import {
	type ApplyRequest,
	clarificationFunction,
	kitLocalFunctions,
	type OperationView,
	type PlanResponse,
	type RemoteAgentVersionDetail,
	type ResourceDraftAgentCreateResult,
	type ResourceDraftOverview,
	type ResourceDraftView,
} from "@openagentkit/sdk/protocol";
import type { APIRequestContext, Locator, Page, Request } from "@playwright/test";
import { expect } from "@playwright/test";

export const ADMIN_TOKEN = "e2e-service-000000000000000000000000000001";

/** 密码显隐不应触发登录。最后以明文状态提交，验证拒绝后重新隐藏密码。 */
export async function submitVisiblePassword(page: Page, locale: "zh-CN" | "en" = "zh-CN") {
	const password = page.locator("#login-password");
	const show = page.getByRole("button", { name: locale === "en" ? "Show password" : "显示密码", exact: true });
	const hide = page.getByRole("button", { name: locale === "en" ? "Hide password" : "隐藏密码", exact: true });
	const value = "Wrong-Login!2026";
	let attempts = 0;
	function countLogin(request: Request) {
		if (request.method() === "POST" && new URL(request.url()).pathname === "/api/kit/auth/login") attempts++;
	}
	page.on("request", countLogin);
	try {
		await expect(password).toHaveAttribute("type", "password");
		await password.fill(value);
		await password.press("Tab");
		await expect(show).toBeFocused();
		await show.press("Space");
		await expect(password).toHaveAttribute("type", "text");
		await expect(password).toHaveValue(value);
		await hide.press("Enter");
		await expect(password).toHaveAttribute("type", "password");
		await expect(password).toHaveValue(value);
		await show.click();
		await expect(password).toHaveAttribute("type", "text");
		await expect(password).toHaveValue(value);
		expect(attempts).toBe(0);
	} finally {
		page.off("request", countLogin);
	}
	await password.press("Enter");
	await expect(password).toHaveValue("");
	await expect(password).toHaveAttribute("type", "password");
	await expect(show).toBeVisible();
}

/** 仅用于兼容旧版本、身份读取故障的夹具。 */
export async function legacyConsoleConfig(page: Page) {
	await page.route("**/api/config", async (route) => {
		const response = await route.fetch();
		const { data } = await response.json();
		delete data.login;
		delete data.adminAuth;
		await route.fulfill({ response, json: { data } });
	});
}
export async function submitConsoleLogin(page: Page, _legacyToken = ADMIN_TOKEN) {
	const password = page.locator('input[name="password"]');
	await expect(password).toBeVisible();
	await page.locator('input[name="username"]').fill("e2e-admin");
	await password.fill("Test-Console!2026");
	await page.locator('form[aria-labelledby="admin-login-heading"] button[type="submit"]').click();
	await expect(password).toHaveCount(0);
}

export async function mockAdminIdentityUnavailable(page: Page): Promise<void> {
	// 正常执行启动恢复和登录后的身份回读，只让随后业务页面的身份核对不可用。
	let verified = false;
	await page.route("**/api/admin/identity", (route) => {
		if (!verified) {
			if (route.request().headers()["x-kit-session-id"]) verified = true;
			return route.continue();
		}
		return route.fulfill({
			status: 502,
			json: { error: { code: "provider_error", message: "暂时无法确认管理员身份", retryable: true } },
		});
	});
}

/** 管理端桌面导航常驻；手机先展开左侧菜单，重复调用保留已打开的抽屉。 */
export async function openConsoleNavigation(page: Page): Promise<void> {
	if ((page.viewportSize()?.width ?? 1280) >= 768) return;
	const drawer = page.getByRole("dialog", { name: "管理端导航菜单", exact: true });
	if (await drawer.isVisible()) return;
	await page.getByRole("button", { name: "打开管理端导航", exact: true }).click();
	await expect(drawer).toBeVisible();
}

export function templateMoreButton(container: Page | Locator, name?: string): Locator {
	return container.getByRole("button", {
		name: name === undefined ? /^更多操作 · / : `更多操作 · ${name}`,
		exact: true,
	});
}

export async function openTemplateActions(
	button: Locator,
	activate: (button: Locator) => Promise<void> = (trigger) => trigger.click(),
): Promise<Locator> {
	await expect(button).toBeEnabled();
	const label = await button.getAttribute("aria-label");
	await activate(button);
	const menu = button.page().getByRole("menu", { name: label ?? undefined, exact: true });
	await expect(menu).toBeVisible();
	return menu;
}

export async function loginConsole(page: Page): Promise<void> {
	await page.goto(process.env.KIT_E2E_CONSOLE_URL ?? "http://localhost:5174/");
	await submitConsoleLogin(page, ADMIN_TOKEN);
	await expect(page.getByRole("region", { name: "模版列表", exact: true })).toBeVisible();
}

/** 通过控制面播种一个已上架 Agent（体验页只认 listed 条目）；memoryStores 可选，PUT 幂等补配置。 */
export async function seedListedAgent(
	request: APIRequestContext,
	slug = "e2e-agent",
	displayName = "E2E 助手",
	memoryStores?: { memory_store_id: string }[],
	adminToken = ADMIN_TOKEN,
): Promise<void> {
	const headers = { authorization: `Bearer ${adminToken}`, "content-type": "application/json" };
	const created = await request.post("/api/admin/agents", {
		headers,
		data: { slug, display_name: displayName, remote_agent_id: "agent_mock_assistant", description: "e2e seed" },
	});
	if (!created.ok()) {
		// 409 只有在「这个 slug 确实已在目录里」时才是可重入信号；展示名等其它唯一约束冲突必须当场报出来，
		// 否则会一路走到 plan 才失败成 404「agent 不存在」，看不出真实原因。目录只有列表路由，没有按 slug 的单查。
		if (created.status() !== 409) throw new Error(`seed create failed: ${created.status()}`);
		const rows = (
			(await (await request.get("/api/admin/agents", { headers })).json()) as {
				data: { slug: string }[];
			}
		).data;
		if (!rows.some((row) => row.slug === slug))
			throw new Error(`seed create conflict: ${(await created.text()).slice(0, 200)}`);
	}
	// 记忆库配置独立 PUT：Agent 重入（409）或历史数据都可能没有，保证播种幂等。
	if (memoryStores?.length) {
		const updated = await request.put(`/api/admin/agents/${slug}`, {
			headers,
			data: { memory_stores: memoryStores },
		});
		if (!updated.ok()) throw new Error(`seed memory stores failed: ${updated.status()}`);
	}
	// 上下架是破坏性动作：先 plan 拿一次性确认令牌（服务端拒绝无令牌的 PATCH）
	const planRes = await request.post(`/api/admin/agents/${slug}/plan`, {
		headers,
		data: { action: "listing", status: "listed" },
	});
	if (!planRes.ok()) throw new Error(`seed plan failed: ${planRes.status()}`);
	const { data: plan } = (await planRes.json()) as { data: { plan_id: string; confirm_token: string } };
	const listed = await request.patch(`/api/admin/agents/${slug}`, {
		headers,
		data: { status: "listed", plan_id: plan.plan_id, confirm_token: plan.confirm_token },
	});
	if (!listed.ok()) throw new Error(`seed list failed: ${listed.status()}`);
}

/** 只在隔离 Mock 网关发布一个新 Agent，回读自动注册的 Function 后按具体版本上架。 */
export async function seedPresetAgent(request: APIRequestContext, slug: string): Promise<void> {
	const config = await request.get("/api/config");
	expect((await config.json()).data.gateway).toBe("mock");
	const headers = {
		authorization: `Bearer ${ADMIN_TOKEN}`,
		"content-type": "application/json",
		"x-kit-draft-key": crypto.randomUUID(),
	};
	async function admin<T>(path: string, method = "GET", data?: object): Promise<T> {
		const response = await request.fetch(`/api/admin/${path}`, { method, headers, data });
		expect(response.ok(), `${method} ${path} (${response.status()})`).toBe(true);
		return (await response.json()).data as T;
	}
	const draft = await admin<ResourceDraftView>("resource-drafts", "POST");
	const receipt = `resource-drafts/${draft.draft_id}`;
	const base = `${receipt}/resources`;
	const overview = await admin<ResourceDraftOverview>(base);
	const { agent } = await admin<ResourceDraftAgentCreateResult>(`${base}/agents`, "POST", {
		base_revision: overview.project_revision,
		name: slug,
		model: "auto",
		// 本机写入审批用例需要可核验的云端限制，不能用未声明工具的 Agent 代替。
		tools: { builtin: ["read", "write"], permissions: { write: "ask" } },
	});
	const plan = await admin<PlanResponse>(`${base}/plan`, "POST", { action: "publish" });
	expect(plan.diff).toMatchObject([
		{
			resource: `agent:${agent.id}`,
			action: "create",
			destructive: false,
			summary_key: "publish.resources.agentLocalTools",
		},
	]);
	const { operation_id } = await admin<{ operation_id: string }>(`${base}/publish`, "POST", {
		plan_id: plan.plan_id,
		confirm_token: plan.confirm_token,
	});
	await expect.poll(async () => (await admin<OperationView>(`operations/${operation_id}`)).status).toBe("succeeded");
	const published = await admin<ResourceDraftView>(receipt);
	expect(published.status).toBe("published");
	const binding = published.resources.find((item) => item.type === "agent" && item.id === agent.id);
	if (!binding?.version) throw new Error("Mock 发布回执缺少 Agent 版本");
	const detail = await admin<RemoteAgentVersionDetail>(
		`remote/agents/${binding.remote_id}/versions/${binding.version}`,
	);
	const tools = detail.configuration.tools;
	if (!Array.isArray(tools)) throw new Error("Mock 发布版本缺少工具声明");
	const functions = tools.filter((tool) => tool.type === "function");
	expect(functions).toHaveLength(10);
	expect(functions).toEqual(expect.arrayContaining([...kitLocalFunctions(), clarificationFunction()]));
	await admin("agents", "POST", {
		slug,
		display_name: slug,
		remote_agent_id: binding.remote_id,
		agent_version: binding.version,
	});
	const listing = await admin<ApplyRequest>(`agents/${slug}/plan`, "POST", { action: "listing", status: "listed" });
	await admin(`agents/${slug}`, "PATCH", {
		status: "listed",
		plan_id: listing.plan_id,
		confirm_token: listing.confirm_token,
	});
}

/**
 * 打开统一导航：桌面侧栏常驻；手机先开抽屉，重复调用保留已打开的菜单。
 * 会话切换、新建和成员退出共用这个入口。
 */
export async function openSessionList(page: Page): Promise<void> {
	if ((page.viewportSize()?.width ?? 1280) >= 768) return;
	const drawer = page.getByRole("dialog", { name: /^(导航菜单|Navigation menu)$/i });
	if (await drawer.isVisible()) return;
	await page.getByRole("button", { name: /^(打开导航菜单|Open navigation menu)$/i }).click();
	await expect(drawer).toBeVisible();
}

export async function selectProcessDisplay(page: Page, mode: "compact" | "detailed", screenshot?: string) {
	await openSessionList(page);
	await page.getByTestId("sidebar-user-trigger").click();
	const trigger = page.getByTestId("process-display");
	const option = page.getByTestId(`process-display-${mode}`);
	if (!(await option.isVisible())) await trigger.click();
	await expect(option).toBeInViewport({ ratio: 0.99 });
	if (screenshot) await page.screenshot({ path: screenshot, animations: "disabled" });
	await option.click();
	await expect(trigger).toBeHidden();
	await expect(page.getByTestId("sidebar-user-trigger")).toBeFocused();
	if ((page.viewportSize()?.width ?? 1280) < 768)
		await page.getByRole("button", { name: "关闭导航菜单", exact: true }).click();
}

/** 真实滚轮 / 浏览器触摸手势向下浏览会话目录，包含首屏无滚动条的情况。 */
export async function scrollSessionDirectoryDown(page: Page, touch: boolean) {
	const root = page.getByTestId("session-directory-scroll");
	if (!touch) {
		await root.hover();
		await page.mouse.wheel(0, 1600);
		return;
	}
	const box = await root.boundingBox();
	if (!box) throw new Error("会话目录不可见");
	const cdp = await page.context().newCDPSession(page);
	const x = box.x + box.width / 2;
	const bottom = box.y + box.height - 20;
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: bottom }] });
	for (let step = 1; step <= 8; step++) {
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: [{ x, y: bottom - ((box.height - 40) * step) / 8 }],
		});
	}
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	await cdp.detach();
}

/** 打开新建聊天页（/，默认首页）并在 Agent 选择面板里点指定 Agent 开始会话。 */
export async function newSession(page: Page, slug = "e2e-agent"): Promise<void> {
	await openSessionList(page);
	await page.getByTestId("sidebar-new-chat").click();
	await page.getByTestId("agent-selector-trigger").click();
	await page.getByTestId(`agent-option-${slug}`).click();
}

/** 会话页路径路由（/chat/{agent}/{session}）的会话 id：取路径末段并还原转义。 */
export function pageSessionId(page: Page): string {
	return decodeURIComponent(new URL(page.url()).pathname.split("/").pop() ?? "");
}
