import { App as AntdApp } from "antd";
import i18n from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, expect, it } from "vitest";
import enBranding from "../../i18n/locales/en/branding.ts";
import zhBranding from "../../i18n/locales/zh-CN/branding.ts";
import { ProviderSettingsSection } from "./provider-settings.tsx";

beforeAll(() => {
	i18n.addResourceBundle("zh-CN", "branding", zhBranding, true, true);
	i18n.addResourceBundle("en", "branding", enBranding, true, true);
});

afterEach(async () => {
	await i18n.changeLanguage("zh-CN");
});

it.each(["zh-CN", "en"] as const)(
	"渲染百炼接入配置区块，展示模式、脱敏占位符且不回显密钥明文（%s）",
	async (locale) => {
		await i18n.changeLanguage(locale);
		const html = renderToStaticMarkup(
			<I18nextProvider i18n={i18n}>
				<AntdApp>
					<ProviderSettingsSection
						initial={{
							gateway: "sdk",
							source: "override",
							baseUrl: "https://ws-demo.cn-beijing.maas.aliyuncs.com",
							hasApiKey: true,
							apiKeyMasked: "sk-ws-****ABCD",
						}}
						canWrite
						onSaved={() => undefined}
					/>
				</AntdApp>
			</I18nextProvider>,
		);
		expect(html).toContain(i18n.t("providerHeading", { ns: "branding" }));
		expect(html).toContain(i18n.t("providerModeSdk", { ns: "branding" }));
		expect(html).toContain(i18n.t("providerSourceOverride", { ns: "branding" }));
		expect(html).toContain("https://ws-demo.cn-beijing.maas.aliyuncs.com");
		expect(html).toContain("sk-ws-****ABCD");
		expect(html).toContain(i18n.t("providerReset", { ns: "branding" }));
	},
);
