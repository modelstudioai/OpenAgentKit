import { expect, test } from "./fixtures.ts";
import { seedPresetAgent } from "./helpers.ts";

// 两份配置可以有同名工具。模拟主窗口每次确认选择后，按新来源重新发现完整工具清单。
function installDesktop(apiBaseUrl: string) {
	let mcp = 0;
	let skills = 0;
	Object.assign(window, {
		__OPENAGENTPACK_KIT__: { apiBaseUrl },
		kitDesktop: {
			role: "main",
			version: 2,
			ready: async (version: number) => version,
			supportsLoginSources: true,
			openLogin: async () => null,
			confirm: async () => false,
			async localTools({ op }: { op: string }) {
				if (op === "configure") return true;
				if (op === "mcpConfig") {
					mcp++;
					return true;
				}
				if (op === "skillsDir") {
					skills++;
					return true;
				}
				if (op === "disconnect") return null;
				if (op !== "list") throw new Error(`Unexpected desktop operation: ${op}`);
				const tools = [
					{ id: "read", kind: "file", confirmation: false },
					{ id: "list", kind: "file", confirmation: false },
					{ id: "glob", kind: "file", confirmation: false },
					{ id: "grep", kind: "file", confirmation: false },
					{ id: "write", kind: "file" },
					{ id: "edit", kind: "file" },
					{ id: "shell", kind: "shell" },
					{ id: "skill:project:notes", kind: "skill", source: "project" },
					...(mcp
						? [
								{ id: "mcp:demo:search", kind: "mcp" },
								{ id: `mcp:demo:source-${mcp}`, kind: "mcp" },
							]
						: []),
					...(skills
						? [
								{ id: "skill:manual:report", kind: "skill", source: "manual" },
								{ id: `skill:manual:source-${skills}`, kind: "skill", source: "manual" },
							]
						: []),
				];
				return {
					workspace: "demo",
					tools: tools.map((tool) => ({ label: tool.id, description: tool.id, confirmation: true, ...tool })),
				};
			},
		},
	});
}

test("本地工具审批：桌面更换 MCP 与 Skill 来源保留其他勾选，同名新扩展需重新选择", async ({
	page,
	request,
	baseURL,
}, info) => {
	const slug = `picker-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	if (!baseURL) throw new Error("缺少测试环境地址");
	await page.addInitScript(installDesktop, baseURL);
	await page.goto(new URL(`/chat/${slug}`, String(info.project.metadata.webUrl ?? baseURL)).href);
	const trigger = page.getByTestId("local-tools-trigger");
	await trigger.click();
	const dialog = page.getByRole("dialog", { name: "本地工具" });
	const tool = (id: string) => dialog.locator(`input[data-tool-id="${id}"]`);
	const mcpGroup = dialog.getByRole("group", { name: "本地 MCP", exact: true });
	const skillGroup = dialog.getByRole("group", { name: "本地 Skill", exact: true });
	const chooseMcp = mcpGroup.getByRole("button", { name: "选择 MCP 配置" });
	const chooseSkills = skillGroup.getByRole("button", { name: "选择 Skill 目录" });
	const checked = (ids: string[]) =>
		expect
			.poll(() =>
				dialog
					.locator("input[data-tool-id]:checked")
					.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-tool-id")).sort()),
			)
			.toEqual([...ids].sort());

	await expect(page.getByTestId("local-permission-trigger")).toHaveCount(0);
	await expect(dialog.getByTestId("write-target-trigger")).toHaveCount(0);
	await dialog.getByRole("button", { name: "选择工作目录" }).click();
	await expect(page.getByTestId("local-permission-trigger")).toHaveCount(0);
	await expect(dialog.getByTestId("write-target-trigger")).toHaveCount(0);
	await expect(mcpGroup.getByRole("checkbox")).toHaveCount(0);
	await expect(chooseMcp).toBeVisible();
	await expect(chooseSkills).toBeVisible();
	await expect(dialog.getByTestId("local-tools-included")).toContainText("终端命令");
	await expect(dialog.getByRole("checkbox")).toHaveCount(1);
	await checked([]);
	const retained = ["skill:project:notes"];
	await tool("skill:project:notes").check();
	await chooseMcp.click();
	await expect(tool("mcp:demo:source-1")).toBeVisible();
	await checked(retained);
	const firstMcp = ["mcp:demo:search", "mcp:demo:source-1"];
	for (const id of firstMcp) await tool(id).check();
	await chooseSkills.click();
	await expect(tool("skill:manual:source-1")).toBeVisible();
	await checked([...retained, ...firstMcp]);
	const firstSkills = ["skill:manual:report", "skill:manual:source-1"];
	for (const id of firstSkills) await tool(id).check();

	await chooseMcp.click();
	await expect(tool("mcp:demo:source-2")).toBeVisible();
	await expect(tool("mcp:demo:source-1")).toHaveCount(0);
	await expect(tool("mcp:demo:search")).not.toBeChecked();
	await checked([...retained, ...firstSkills]);
	await tool("mcp:demo:search").check();
	await chooseSkills.click();
	await expect(tool("skill:manual:source-2")).toBeVisible();
	await expect(tool("skill:manual:source-1")).toHaveCount(0);
	await expect(tool("skill:manual:report")).toBeVisible();
	await expect(tool("skill:manual:report")).not.toBeChecked();
	const final = [...retained, "mcp:demo:search"];
	await checked(final);
	const mcpSearch = dialog.getByRole("searchbox", { name: "搜索 MCP 工具" });
	const skillSearch = dialog.getByRole("searchbox", { name: "搜索 Skill" });
	await mcpSearch.fill("SOURCE-2");
	await skillSearch.fill("手动");
	await expect(tool("mcp:demo:search")).toHaveCount(0);
	await expect(tool("skill:project:notes")).toHaveCount(0);
	await expect(tool("mcp:demo:source-2")).toBeVisible();
	await expect(tool("skill:manual:report")).toBeVisible();
	await mcpSearch.fill("不存在");
	await expect(dialog.getByText("没有匹配的 MCP 工具")).toBeVisible();
	await expect(tool("skill:manual:report")).toBeVisible();
	await expect(chooseMcp).toBeVisible();

	await dialog.getByTestId("local-tools-enable").click();
	await expect(trigger).toContainText("已启用");
	await page.getByTestId("local-permission-trigger").click();
	await page.getByTestId("local-permission-session").click();
	await page.getByRole("alertdialog").getByRole("button", { name: "会话允许" }).click();
	await expect(page.getByTestId("local-permission-trigger")).toHaveAccessibleName("本地工具执行权限 · 当前会话自动");
	await trigger.click();
	await expect(mcpSearch).toHaveValue("");
	await expect(skillSearch).toHaveValue("");
	await checked(final);
	const policies = dialog.getByText("当前会话自动", { exact: true }).and(dialog.locator("label span"));
	await expect(policies).toHaveCount(final.length);
	const edges = await policies.evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().right));
	expect(Math.max(...edges) - Math.min(...edges)).toBeLessThan(1);
	await expect(dialog).toHaveJSProperty("scrollWidth", await dialog.evaluate((node) => node.clientWidth));
	await dialog.getByTestId("local-tools-enable").click();
	await expect(page.getByTestId("local-permission-trigger")).toHaveAccessibleName("本地工具执行权限 · 每次确认");
});
