import { useIsMobile } from "@openagentkit/sdk/hooks";
import {
	BrainIcon,
	CascadeMenuSub,
	CascadeMenuSubContent,
	CascadeMenuSubTrigger,
	MenuItem,
} from "@openagentpack/kit-chat-ui";
import { createContext, type ReactNode, useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { type ProcessDisplay, processDisplays, processPreference } from "../../lib/process-display.ts";

const DisplayContext = createContext<{ mode: ProcessDisplay; select: (mode: ProcessDisplay) => void }>({
	mode: "detailed",
	select: () => {},
});

export function useProcessDisplay() {
	return useContext(DisplayContext);
}

/** 跟随已登录的业务视图挂载，跨页面共享选择。 */
export function ProcessDisplayProvider({
	baseUrl,
	memberId,
	children,
}: {
	baseUrl: string;
	memberId?: string;
	children: ReactNode;
}) {
	const preference = processPreference(baseUrl, memberId);
	const [mode, setMode] = useState(preference.read);
	function select(value: ProcessDisplay) {
		setMode(value);
		preference.write(value);
	}
	return <DisplayContext.Provider value={{ mode, select }}>{children}</DisplayContext.Provider>;
}

export function ProcessDisplayMenu() {
	const { t } = useTranslation("layout");
	const display = useProcessDisplay();
	const mobile = useIsMobile();
	const [expanded, setExpanded] = useState(false);
	const icon = <BrainIcon size={16} className="shrink-0" />;
	const options = processDisplays.map((mode) => (
		<MenuItem
			key={mode}
			active={display.mode === mode}
			data-testid={`process-display-${mode}`}
			description={mode === "compact" ? t("processDisplay.compactHint") : t("processDisplay.detailedHint")}
			onSelect={() => display.select(mode)}
		>
			{mode === "compact" ? t("processDisplay.compact") : t("processDisplay.detailed")}
		</MenuItem>
	));
	// 手机抽屉右侧不足以容纳二级菜单，就地展开，继续使用菜单的键盘焦点管理。
	if (mobile) {
		return (
			<>
				<MenuItem
					data-testid="process-display"
					icon={icon}
					aria-expanded={expanded}
					trailing={
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							className={expanded ? "size-4 rotate-180" : "size-4"}
						>
							<path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
						</svg>
					}
					onSelect={(event) => {
						event.preventDefault();
						setExpanded(!expanded);
					}}
				>
					{t("processDisplay.label")}
				</MenuItem>
				{expanded && options}
			</>
		);
	}
	return (
		<CascadeMenuSub>
			<CascadeMenuSubTrigger data-testid="process-display" icon={icon}>
				{t("processDisplay.label")}
			</CascadeMenuSubTrigger>
			<CascadeMenuSubContent className="w-60">{options}</CascadeMenuSubContent>
		</CascadeMenuSub>
	);
}
