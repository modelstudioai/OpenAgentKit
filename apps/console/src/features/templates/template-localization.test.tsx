import type { ProjectPlan } from "@openagentkit/sdk/protocol";
import { KitLocaleProvider } from "@openagentpack/kit-chat-ui";
import i18n from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import enTemplates from "../../i18n/locales/en/templates.ts";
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

it.each([
	["zh-CN", "自动注册 kit_local_catalog 和 kit_local_call，使用本机工具仍需会话授权"],
	[
		"en",
		"Kit automatically registers kit_local_catalog and kit_local_call. Users must still authorize local tools for each session.",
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
