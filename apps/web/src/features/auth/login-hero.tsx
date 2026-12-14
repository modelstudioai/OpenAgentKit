import { useTranslation } from "react-i18next";

/** 三张悬浮卡：图标沿用参考稿的 emoji。用流式排列 + self 对齐做横向错位（参考稿的 c1/c2/c3 位置感），
 *  不用百分比绝对定位——窗口一矮卡片就会互相叠压。键名写完整字面量，静态 i18n 引用检查才能命中（check:i18n）。 */
const CARD_LAYOUT = [
	{
		titleKey: "hero.protocol.title",
		descriptionKey: "hero.protocol.description",
		icon: "⚡️",
		placement: "self-end -rotate-5",
	},
	{
		titleKey: "hero.approval.title",
		descriptionKey: "hero.approval.description",
		icon: "🛡️",
		placement: "self-start rotate-4",
	},
	{
		titleKey: "hero.layers.title",
		descriptionKey: "hero.layers.description",
		icon: "🧩",
		placement: "self-center -rotate-3",
	},
] as const;

/**
 * 登录页左栏视觉区：极光渐变底（.kit-login-hero::before）+ 产品名气泡 + 三张悬浮特性卡 + 底部署名。
 * 流式排列并横向错位，卡片加宽容纳英文文案；纯装饰（aria-hidden），lg 以下隐藏。
 */
export function LoginHero() {
	const { t } = useTranslation("auth");
	return (
		/* 构图收在居中限宽容器里；内容全部走流式布局，矮窗口下也不会叠压，
		 * 大屏时内容群不随栏宽被百分比拉开而显稀疏，两侧只留渐变底。
		 * 纵向留白与卡片间距随视口高（dvh）收放：栏宽拉宽、语言切换都不把内容顶出一屏。 */
		<div aria-hidden="true" className="kit-login-hero relative hidden min-w-0 overflow-hidden lg:row-span-2 lg:block">
			<div className="mx-auto flex h-full w-full max-w-md flex-col pb-[min(7%,6dvh)] pt-[min(11%,9dvh)] xl:max-w-2xl">
				<span className="mx-auto w-fit rounded-full bg-[var(--kit-surface)]/85 px-8 py-4 text-[length:var(--kit-text-display)] font-bold text-[var(--kit-fg)] shadow-[var(--kit-shadow)] backdrop-blur-md xl:px-10 xl:py-5">
					{t("hero.brand")}
				</span>
				<div className="my-auto flex w-full flex-col gap-[clamp(1rem,4dvh,2rem)] py-6">
					{CARD_LAYOUT.map(({ titleKey, descriptionKey, icon, placement }) => (
						<div
							key={titleKey}
							className={`w-[90%] max-w-100 xl:w-[70%] rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)]/90 p-5 shadow-[var(--kit-shadow)] backdrop-blur-md transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:-translate-y-1 hover:scale-[1.02] motion-reduce:transition-none xl:p-6 ${placement}`}
						>
							<span aria-hidden="true" className="mb-2.5 block text-2xl leading-none">
								{icon}
							</span>
							<p className="mb-1.5 text-[length:var(--kit-text-base)] font-semibold text-[var(--kit-fg)] xl:text-[length:var(--kit-text-heading)]">
								{t(titleKey)}
							</p>
							<p className="text-[length:var(--kit-text-caption)] leading-relaxed text-[var(--kit-fg-muted)] xl:text-[length:var(--kit-text-label)]">
								{t(descriptionKey)}
							</p>
						</div>
					))}
				</div>
				<p className="self-center font-[PingFang_SC,sans-serif] text-[length:var(--kit-text-title)] font-bold tracking-[2px] text-[var(--kit-accent)]">
					{t("hero.poweredBy")}
				</p>
			</div>
		</div>
	);
}
