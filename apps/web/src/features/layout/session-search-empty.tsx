import { useTranslation } from "react-i18next";
import illustrationUrl from "../../assets/session-search-empty-illustration.png";
import textureUrl from "../../assets/session-search-empty-texture.svg";

/**
 * 会话检索空态（设计稿 1781:27908，对齐 solution 侧）：纹理底 + 立方体插图 + 「暂无数据」。
 * 经 SessionSearchDialog 的 emptyContent 注入；固定 200px 高度，检索中保留占位不跳高度。
 */
export function SessionSearchEmpty() {
	const { t } = useTranslation("layout");
	return (
		<div className="relative flex h-[200px] justify-center overflow-hidden" role="status">
			<img
				className="pointer-events-none absolute top-0 left-1/2 h-[200px] w-[320px] max-w-none -translate-x-1/2 select-none"
				src={textureUrl}
				alt=""
				aria-hidden="true"
			/>
			<div className="relative flex flex-col items-center justify-center gap-2">
				<img className="h-[95.67px] w-[87.33px] select-none" src={illustrationUrl} alt="" aria-hidden="true" />
				<span className="text-[length:var(--kit-text-caption)] leading-[20px] text-[var(--kit-fg-tertiary,rgba(20,21,28,0.4))]">
					{t("searchEmpty")}
				</span>
			</div>
		</div>
	);
}
