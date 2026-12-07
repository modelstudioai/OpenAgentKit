import { randomUUID } from "node:crypto";
import type { AgentAccessDetails, AgentAccessEntry, GroupView, MemberView } from "@openagentkit/sdk/protocol";
import { expect, test } from "./fixtures.ts";
import { ADMIN_TOKEN, seedListedAgent } from "./helpers.ts";

test("Console 建组并配置员工权限，退组后员工端降为只读", async ({ page, request, baseURL }) => {
	const slug = `access-${randomUUID().slice(0, 12)}`;
	const name = `权限助手 ${slug}`;
	const headers = { authorization: `Bearer ${ADMIN_TOKEN}` };
	await seedListedAgent(request, slug, name);
	const {
		data: { member },
	} = (await (await request.get("/api/kit/auth/me")).json()) as { data: { member: MemberView } };
	const catalog = await request.get(`/api/admin/agent-access?search=${slug}`, { headers });
	expect(catalog.ok()).toBe(true);
	const {
		data: [entry],
	} = (await catalog.json()) as { data: AgentAccessEntry[] };
	expect((await request.get(`/api/kit/agents/${slug}`)).status()).toBe(404);
	const adminPath = `/api/admin/agent-access/${entry!.catalog_entry_id}`;
	const consolePage = await page.context().newPage();
	try {
		const consoleUrl = new URL("http://localhost:5244/agent-access");
		consoleUrl.searchParams.set("api", baseURL!);
		await consolePage.goto(consoleUrl.href);
		await consolePage.getByPlaceholder("ADMIN_TOKEN").fill(ADMIN_TOKEN);
		await consolePage.getByRole("button", { name: "进入", exact: true }).click();
		const configure = consolePage.getByRole("row").filter({ hasText: name }).getByRole("button", { name: "配置权限" });
		await configure.click();
		const dialog = consolePage.getByRole("dialog", { name: `员工权限 · ${name}` });
		const search = dialog.getByRole("combobox", { name: "按姓名或用户名搜索员工" });
		await search.fill(member.username);
		await consolePage.getByText(`${member.display_name} (${member.username})`, { exact: true }).last().click();
		await dialog.getByRole("button", { name: "保存变更" }).click();
		await expect(dialog).toHaveCount(0);
		const saved = (await (await request.get(adminPath, { headers })).json()) as { data: AgentAccessDetails };
		expect(saved.data.member_grants).toMatchObject([{ member_id: member.member_id, permission: "read" }]);

		await page.reload();
		const cardButton = page.getByRole("button", { name: "查看智能体", exact: true }).first();
		await expect(cardButton).toBeVisible();
		await cardButton.click();
		await expect(page.getByText("只读权限，可查看智能体和本人会话。")).toBeVisible();
		await expect(page.getByLabel("消息输入", { exact: true })).toHaveCount(0);

		const groupName = `权限组 ${slug}`;
		const openGroups = async () => {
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
		await consolePage.getByRole("button", { name: "员工权限", exact: true }).click();
		await configure.click();
		await dialog.getByRole("combobox", { name: "按名称搜索用户组" }).fill(groupName);
		await consolePage.getByText(groupName, { exact: true }).last().click();
		await dialog.getByRole("combobox", { name: `权限 · ${groupName}` }).click();
		await consolePage.getByText("可使用", { exact: true }).last().click();
		await dialog.getByRole("button", { name: "保存变更" }).click();
		await expect(dialog).toHaveCount(0);
		const updated = (await (await request.get(adminPath, { headers })).json()) as { data: AgentAccessDetails };
		expect(updated.data.group_grants).toMatchObject([{ group_id: group!.group_id, permission: "use" }]);

		const revoke = (base_revision: number, principal_type: "member" | "group", principal_id: string) =>
			request.patch(adminPath, {
				headers,
				data: { base_revision, changes: [{ principal_type, principal_id, permission: null }] },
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
		expect((await revoke(updated.data.access_revision, "group", group!.group_id)).ok()).toBe(true);
		expect((await revoke(updated.data.access_revision + 1, "member", member.member_id)).ok()).toBe(true);
		await expect(page.getByText("此会话已无法访问。")).toBeVisible();
		await expect(page.getByText(/mock gateway 的流式回答/)).toHaveCount(0);
		await expect(page.getByLabel("用户名", { exact: true })).toHaveCount(0);
		expect((await request.get(`/api/kit/sessions/${sid}`)).status()).toBe(404);
	} finally {
		await consolePage.close();
	}
});
