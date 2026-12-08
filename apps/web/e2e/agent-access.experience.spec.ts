import { randomUUID } from "node:crypto";
import type {
	AgentAccessDetails,
	AgentPermission,
	CatalogAgentView,
	GroupView,
	MemberView,
	PlanResponse,
	SessionDetail,
	TemplateView,
} from "@openagentkit/sdk/protocol";
import { expect, test } from "./fixtures.ts";
import {
	ADMIN_TOKEN,
	openConsoleNavigation,
	openTemplateActions,
	seedListedAgent,
	templateMoreButton,
} from "./helpers.ts";

test("员工会话在退组、撤权和重新授权后按当前权限恢复", async ({ page, request, baseURL }, testInfo) => {
	const suffix = randomUUID().slice(0, 12);
	const name = `权限助手 ${suffix}`;
	const templateName = `权限模版 ${suffix}`;
	const legacyName = `历史助手 ${suffix}`;
	const headers = { authorization: `Bearer ${ADMIN_TOKEN}` };
	const created = await request.post("/api/admin/templates", {
		headers,
		data: {
			name: templateName,
			category: "general",
			remote_agent_id: testInfo.project.name === "vue" ? "agent_mock_designer" : "agent_mock_assistant",
		},
	});
	expect(created.status()).toBe(201);
	const { data: template } = (await created.json()) as { data: TemplateView };
	await seedListedAgent(request, `legacy-access-${suffix}`, legacyName);
	const {
		data: { member },
	} = (await (await request.get("/api/kit/auth/me")).json()) as { data: { member: MemberView } };
	const consolePage = await page.context().newPage();
	try {
		if (testInfo.project.name === "vue") await consolePage.setViewportSize({ width: 390, height: 844 });
		const consoleUrl = new URL("http://localhost:5244/agent-access");
		consoleUrl.searchParams.set("api", baseURL!);
		await consolePage.goto(consoleUrl.href);
		await consolePage.getByPlaceholder("ADMIN_TOKEN").fill(ADMIN_TOKEN);
		await consolePage.getByRole("button", { name: "进入", exact: true }).click();
		const listUrl = new URL(consoleUrl.href);
		listUrl.pathname = "/templates";
		await expect(consolePage).toHaveURL(listUrl.href);
		await openConsoleNavigation(consolePage);
		await expect(
			consolePage.getByRole("navigation").getByRole("button", { name: "员工权限", exact: true }),
		).toHaveCount(0);
		if (testInfo.project.name === "vue") await consolePage.keyboard.press("Escape");
		const row = consolePage
			.getByRole("row")
			.filter({ has: consolePage.getByRole("cell", { name: templateName, exact: true }) });
		const configure = row.getByRole("button", { name: `管理 ${templateName} 的员工权限` });
		const dialog = consolePage.getByRole("dialog", { name: `员工权限 · ${name}` });
		const openPermissions = async () => {
			await consolePage.bringToFront();
			await configure.click();
			await expect(dialog.getByRole("button", { name: "保存变更", exact: true })).toBeVisible();
			await expect(dialog).toHaveCSS("transform", "none");
		};
		await expect(templateMoreButton(row, templateName)).toBeEnabled();
		await expect(configure).toHaveCount(0);

		const listingPath = `/api/admin/templates/${template.template_id}/listing`;
		const display = { display_name: name };
		const planned = await request.post(`${listingPath}/plan`, { headers, data: display });
		expect(planned.ok()).toBe(true);
		const { data: plan } = (await planned.json()) as { data: PlanResponse };
		const listed = await request.post(listingPath, {
			headers,
			data: { ...display, plan_id: plan.plan_id, confirm_token: plan.confirm_token },
		});
		expect(listed.ok()).toBe(true);
		const { data: entry } = (await listed.json()) as { data: CatalogAgentView };
		const adminPath = `/api/admin/agent-access/${entry.id}`;
		expect((await request.get(`/api/kit/agents/${entry.slug}`)).status()).toBe(404);
		await consolePage.reload();
		const menu = await openTemplateActions(templateMoreButton(row, templateName));
		await expect(menu.getByRole("menuitem")).toHaveText(["调试", "下架", "删除"]);
		await menu.getByRole("menuitem", { name: "下架", exact: true }).click();
		const unlist = consolePage.getByRole("dialog", { name: "确认下架", exact: true });
		await unlist.getByRole("button", { name: "取消", exact: true }).click();
		await expect(unlist).toHaveCount(0);
		await openPermissions();
		await expect(consolePage).toHaveURL(listUrl.href);
		const search = dialog.getByRole("combobox", { name: "按姓名或用户名搜索员工" });
		await search.click();
		await search.fill(member.username);
		await consolePage.getByText(`${member.display_name} (${member.username})`, { exact: true }).last().click();
		await dialog.getByRole("button", { name: "保存变更" }).click();
		await expect(dialog).toHaveCount(0);
		const saved = (await (await request.get(adminPath, { headers })).json()) as { data: AgentAccessDetails };
		expect(saved.data.member_grants).toMatchObject([{ member_id: member.member_id, permission: "read" }]);
		await consolePage.getByRole("button", { name: "历史目录条目", exact: true }).click();
		const history = consolePage.getByRole("region", { name: "历史目录条目", exact: true });
		await expect(history.getByRole("cell", { name: legacyName, exact: true })).toBeVisible();
		await expect(history.getByRole("cell", { name, exact: true })).toHaveCount(0);
		await history.getByRole("button", { name: `管理 ${legacyName} 的员工权限` }).click();
		const legacyDialog = consolePage.getByRole("dialog", { name: `员工权限 · ${legacyName}` });
		await expect(legacyDialog.getByRole("combobox", { name: "按姓名或用户名搜索员工" })).toBeVisible();
		await legacyDialog.getByRole("button", { name: "取消", exact: true }).click();
		await expect(legacyDialog).toHaveCount(0);

		await page.reload();
		const cardButton = page.getByRole("button", { name: "查看智能体", exact: true }).first();
		await expect(cardButton).toBeVisible();
		await cardButton.click();
		await expect(page.getByText("只读权限，可查看智能体和本人会话。")).toBeVisible();
		await expect(page.getByLabel("消息输入", { exact: true })).toHaveCount(0);

		const groupName = `权限组 ${suffix}`;
		const openGroups = async () => {
			await openConsoleNavigation(consolePage);
			await consolePage.getByRole("button", { name: "成员管理", exact: true }).click();
			await consolePage.getByRole("button", { name: "用户组管理", exact: true }).click();
			await expect(consolePage.getByRole("heading", { name: "用户组管理" })).toBeVisible();
		};
		await openGroups();
		await consolePage.getByRole("button", { name: "创建用户组", exact: true }).click();
		const createGroup = consolePage.getByRole("dialog", { name: "创建用户组" });
		await createGroup.getByLabel("组名称").fill(groupName);
		await createGroup.getByRole("button", { name: "创建用户组", exact: true }).click();
		const roster = consolePage.getByRole("dialog", { name: `组员管理 · ${groupName}` });
		await expect(roster.getByText("组内暂无成员")).toBeVisible();
		await roster.getByText("可添加成员", { exact: true }).click();
		const memberSearch = roster.getByRole("searchbox", { name: "按姓名或用户名搜索成员" });
		await memberSearch.fill(member.username);
		await memberSearch.press("Enter");
		const memberRow = roster
			.getByRole("row")
			.filter({ has: consolePage.getByRole("cell", { name: member.username, exact: true }) });
		await memberRow.getByRole("button", { name: "添加", exact: true }).click();
		await expect(roster.getByText("未找到匹配的成员")).toBeVisible();
		await roster.getByText("组员", { exact: true }).click();
		await expect(memberRow.getByRole("button", { name: "移除", exact: true })).toBeVisible();
		await consolePage.keyboard.press("Escape");
		await expect(roster).toHaveCount(0);
		const groupRow = consolePage
			.getByRole("row")
			.filter({ has: consolePage.getByRole("cell", { name: groupName, exact: true }) });
		await expect(groupRow.getByRole("cell", { name: "1", exact: true })).toBeVisible();
		const {
			data: [group],
		} = (await (
			await request.get(`/api/admin/groups?${new URLSearchParams({ search: groupName })}`, { headers })
		).json()) as { data: GroupView[] };
		expect(group).toMatchObject({ name: groupName, member_count: 1 });
		await openConsoleNavigation(consolePage);
		await consolePage.getByRole("button", { name: "智能体管理", exact: true }).click();
		await openPermissions();
		const groupPicker = dialog.getByRole("combobox", { name: "按名称搜索用户组" });
		await groupPicker.click();
		await groupPicker.fill(groupName);
		const groupOption = consolePage.getByText(groupName, { exact: true }).last();
		await expect(groupOption).toBeVisible();
		await groupOption.click();
		await dialog.getByRole("combobox", { name: `权限 · ${groupName}` }).click();
		await consolePage.getByText("可使用", { exact: true }).last().click();
		await dialog.getByRole("button", { name: "保存变更" }).click();
		await expect(dialog).toHaveCount(0);
		const updated = (await (await request.get(adminPath, { headers })).json()) as { data: AgentAccessDetails };
		expect(updated.data.group_grants).toMatchObject([{ group_id: group!.group_id, permission: "use" }]);
		const accessRevision = updated.data.access_revision;

		const changePermission = (
			base_revision: number,
			principal_type: "member" | "group",
			principal_id: string,
			permission: AgentPermission | null,
		) =>
			request.patch(adminPath, {
				headers,
				data: { base_revision, changes: [{ principal_type, principal_id, permission }] },
			});
		await page.reload();
		const input = page.getByLabel("消息输入", { exact: true });
		await input.fill("有可使用权限的消息");
		await page.getByRole("button", { name: "发送", exact: true }).click();
		await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible();
		const sid = new URL(page.url()).searchParams.get("session");
		expect(sid).toBeTruthy();

		await openGroups();
		await groupRow.getByRole("button", { name: "管理组员" }).click();
		await memberRow.getByRole("button", { name: "移除", exact: true }).click();
		await expect(roster.getByText("组内暂无成员")).toBeVisible();
		await consolePage.keyboard.press("Escape");
		await expect(roster).toHaveCount(0);
		await expect(groupRow.getByRole("cell", { name: "0", exact: true })).toBeVisible();
		await page.reload();
		await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible();
		await expect(page.getByText("只读权限，可查看智能体和本人会话。")).toBeVisible();
		expect((await changePermission(accessRevision, "group", group!.group_id, null)).ok()).toBe(true);
		expect((await changePermission(accessRevision + 1, "member", member.member_id, null)).ok()).toBe(true);
		await expect(page.getByText("此会话已无法访问。")).toBeVisible();
		await expect(page.getByText(/mock gateway 的流式回答/)).toHaveCount(0);
		await expect(page.getByLabel("用户名", { exact: true })).toHaveCount(0);
		const sessionPath = `/api/kit/sessions/${sid}`;
		const recheck = async (status: number) => {
			const detail = page.waitForResponse(
				(response) =>
					new URL(response.url()).pathname === sessionPath &&
					response.request().method() === "GET" &&
					response.status() === status,
			);
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			return detail;
		};
		await page.bringToFront();
		await recheck(404);
		await expect(page.getByText("此会话已无法访问。")).toBeVisible();
		await expect(page.getByText(/mock gateway 的流式回答/)).toHaveCount(0);

		const timeOrigin = await page.evaluate(() => performance.timeOrigin);
		expect((await changePermission(accessRevision + 2, "member", member.member_id, "read")).ok()).toBe(true);
		const reopened = page.waitForResponse(
			(response) => response.ok() && new URL(response.url()).pathname === `${sessionPath}/stream`,
		);
		const readable = await recheck(200);
		expect(await readable.json()).toMatchObject({ data: { permission: "read" } });
		await reopened;
		await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible();
		await expect(page.getByText("只读权限，可查看智能体和本人会话。")).toBeVisible();
		await expect(input).toHaveCount(0);

		expect((await changePermission(accessRevision + 3, "member", member.member_id, "use")).ok()).toBe(true);
		const usable = await recheck(200);
		expect(await usable.json()).toMatchObject({ data: { permission: "use" } });
		await input.fill("重新授权后继续会话");
		await page.getByRole("button", { name: "发送", exact: true }).click();
		await expect(page.getByText(/mock gateway 的流式回答/).nth(1)).toBeVisible();
		expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
	} finally {
		await consolePage.close();
	}
});

test("智能体下架后仍可在有权限的原会话中发送", async ({ page, request }) => {
	const slug = `delisted-session-${randomUUID().slice(0, 12)}`;
	const headers = { authorization: `Bearer ${ADMIN_TOKEN}` };
	await seedListedAgent(request, slug, slug);
	const catalog = await request.get("/api/admin/agents", { headers });
	expect(catalog.ok()).toBe(true);
	const entries = (await catalog.json()) as { data: CatalogAgentView[] };
	const entry = entries.data.find((agent) => agent.slug === slug);
	expect(entry).toBeDefined();
	const {
		data: { member },
	} = (await (await request.get("/api/kit/auth/me")).json()) as { data: { member: MemberView } };
	const grant = await request.patch(`/api/admin/agent-access/${entry!.id}`, {
		headers,
		data: {
			base_revision: 0,
			changes: [{ principal_type: "member", principal_id: member.member_id, permission: "use" }],
		},
	});
	expect(grant.ok()).toBe(true);
	const session = await request.post("/api/kit/sessions", { data: { agent_slug: slug } });
	expect(session.status()).toBe(201);
	const { data: detail } = (await session.json()) as { data: SessionDetail };

	const catalogPath = `/api/admin/agents/${slug}`;
	const planned = await request.post(`${catalogPath}/plan`, {
		headers,
		data: { action: "listing", status: "unlisted" },
	});
	expect(planned.ok()).toBe(true);
	const { data: plan } = (await planned.json()) as { data: PlanResponse };
	const unlisted = await request.patch(catalogPath, {
		headers,
		data: { status: "unlisted", plan_id: plan.plan_id, confirm_token: plan.confirm_token },
	});
	expect(unlisted.ok()).toBe(true);
	expect((await request.get(`/api/kit/agents/${slug}`)).status()).toBe(404);
	expect((await request.post("/api/kit/sessions", { data: { agent_slug: slug } })).status()).toBe(404);

	const conversation = new URL(page.url());
	conversation.searchParams.set("agent", slug);
	conversation.searchParams.set("session", detail.session_id);
	await page.goto(conversation.href);
	await page.getByLabel("消息输入", { exact: true }).fill("下架后继续原会话");
	await page.getByRole("button", { name: "发送", exact: true }).click();
	await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible();
	await expect(page).toHaveURL(conversation.href);
});
