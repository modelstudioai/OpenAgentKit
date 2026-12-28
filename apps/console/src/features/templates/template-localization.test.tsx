import { clarificationFunction, kitLocalFunctions, type ProjectPlan } from "@openagentkit/sdk/protocol";
import { KitLocaleProvider } from "@openagentpack/kit-chat-ui";
import i18n from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import enTemplates from "../../i18n/locales/en/templates.ts";
import { AgentVersionConfigurationView } from "./agent-version-configuration-view.tsx";
import { TemplateDebugPreview } from "./template-debug-preview.tsx";
import { pendingPublishDescription } from "./template-publish-resources.ts";

vi.mock("../../lib/api.ts", () => ({ getAdminClient: () => ({ debug: {} }) }));
vi.mock("@openagentkit/sdk/chat/hooks", () => ({
	useChat: () => ({
		messages: [],
		approvals: [{ batch_id: "batch", call_id: "call", name: "read_file", status: "pending" }],
	}),
}));

beforeAll(() => {
	i18n.addResourceBundle("en", "templates", enTemplates);
});

afterEach(async () => {
	await i18n.changeLanguage("zh-CN");
});

it.each(["zh-CN", "en"] as const)(
	"智能体详情标记旧版、说明变更或最新工具，显示原始声明的说明（%s）",
	async (locale) => {
		await i18n.changeLanguage(locale);
		const render = (tools: unknown[]) =>
			renderToStaticMarkup(
				<I18nextProvider i18n={i18n}>
					<AgentVersionConfigurationView detail={{ name: "Agent", configuration: { tools } }} />
				</I18nextProvider>,
			);
		const local = kitLocalFunctions();
		const ask = clarificationFunction();
		const legacy = render([ask, ...local.slice(0, 2)]);
		expect(legacy).toContain(i18n.t("agent.managedTools.legacy", { ns: "templates" }));
		expect(legacy).not.toContain("kit_local_read");
		const stale = render([...local, { ...ask, description: "old explanation" }]);
		expect(stale).toContain(i18n.t("agent.managedTools.descriptions", { ns: "templates" }));
		expect(stale).toContain("old explanation");
		const current = render([ask, ...local]);
		expect(current).toContain(i18n.t("agent.managedTools.current", { ns: "templates" }));
		expect(current).toContain("kit_local_read");
		expect(current).toContain("kit_local_shell");
	},
);
it.each([
	["zh-CN", "自动注册七项本机工具、Skill 与 MCP 的清单和调用入口及澄清工具，使用本机工具仍需会话授权"],
	[
		"en",
		"Kit registers seven local tools, two functions for discovering and calling Skills and MCP tools, and a clarification tool. Local tools require authorization in each session.",
	],
] as const)("发布确认保留 SDK 原因并翻译本机工具授权提示（%s）", async (locale, notice) => {
	await i18n.changeLanguage(locale);
	const plan: ProjectPlan = {
		plan_id: "plan",
		confirm_token: "token",
		project_revision: "1",
		fingerprint: "fixture",
		destructive: false,
		expires_at: 1,
		diff: [
			{
				resource: "agent:demo",
				action: "create",
				destructive: false,
				summary: "fallback",
				summary_key: "publish.resources.agentLocalTools",
				summary_params: { reason: "Resource missing" },
			},
			{ resource: "file:demo", action: "create", destructive: false, summary: "Original summary" },
		],
	};
	const text = pendingPublishDescription(plan, {});
	expect(text).toContain(`Resource missing · ${notice}`);
	expect(text).not.toContain("fallback");
	expect(text).toContain("Original summary");
});

it.each([
	["zh-CN", "工具审批：read_file · 等待审批（只读）"],
	["en", "Tool approval: read_file · Awaiting approval (read-only)"],
] as const)("调试只读预览使用审批卡片的状态文案（%s）", async (locale, approval) => {
	await i18n.changeLanguage(locale);
	const markup = renderToStaticMarkup(
		<I18nextProvider i18n={i18n}>
			<KitLocaleProvider locale={locale}>
				<TemplateDebugPreview
					input={{ remote_agent_id: "demo" }}
					agent={{ agent_id: "demo", name: "Demo" }}
					name="Demo"
					presentation={{ suggested_prompts: [] }}
				/>
			</KitLocaleProvider>
		</I18nextProvider>,
	);
	expect(markup).toContain(approval);
});
