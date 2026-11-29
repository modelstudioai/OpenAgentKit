import {
	CascadeMenu,
	CascadeMenuContent,
	CascadeMenuItem,
	CascadeMenuSeparator,
	CascadeMenuSub,
	CascadeMenuSubContent,
	CascadeMenuSubTrigger,
	CascadeMenuTrigger,
} from "@openagentpack/kit-chat-ui";

const PROJECTS = ["市场洞察", "增长实验", "客户成功"];

// 会话行尾「更多操作」级联菜单：224 宽弹层（w-56）、32 高条目、危险区前实线分隔线；
// 弹层右悬挂在正文上的偏移由 align/sideOffset/alignOffset 配置，二级子面板同。
export function SessionCascadeMenu() {
	return (
		<CascadeMenu>
			<CascadeMenuTrigger asChild>
				<button
					type="button"
					aria-label="更多操作"
					className="grid size-9 place-items-center rounded-[var(--kit-radius-sm)]"
				>
					<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className="size-4">
						<circle cx="5" cy="12" r="1.5" />
						<circle cx="12" cy="12" r="1.5" />
						<circle cx="19" cy="12" r="1.5" />
					</svg>
				</button>
			</CascadeMenuTrigger>
			<CascadeMenuContent className="w-56" alignOffset={48}>
				<CascadeMenuItem icon={<span aria-hidden="true">✏️</span>} onSelect={() => undefined}>
					重命名
				</CascadeMenuItem>
				<CascadeMenuItem icon={<span aria-hidden="true">📌</span>} onSelect={() => undefined}>
					置顶
				</CascadeMenuItem>
				<CascadeMenuSub>
					<CascadeMenuSubTrigger icon={<span aria-hidden="true">📂</span>}>移到项目</CascadeMenuSubTrigger>
					<CascadeMenuSubContent className="w-56">
						{PROJECTS.map((project) => (
							<CascadeMenuItem key={project} onSelect={() => undefined}>
								{project}
							</CascadeMenuItem>
						))}
					</CascadeMenuSubContent>
				</CascadeMenuSub>
				<CascadeMenuItem icon={<span aria-hidden="true">⬇️</span>} onSelect={() => undefined}>
					导出对话记录
				</CascadeMenuItem>
				<CascadeMenuItem
					icon={<span aria-hidden="true">📋</span>}
					onSelect={() => {
						void navigator.clipboard.writeText("session-id").catch(() => undefined);
					}}
				>
					复制 ID
				</CascadeMenuItem>
				<CascadeMenuItem icon={<span aria-hidden="true">🗄️</span>} onSelect={() => undefined}>
					归档
				</CascadeMenuItem>
				<CascadeMenuSeparator />
				<CascadeMenuItem danger icon={<span aria-hidden="true">🗑️</span>} onSelect={() => undefined}>
					永久删除
				</CascadeMenuItem>
			</CascadeMenuContent>
		</CascadeMenu>
	);
}
