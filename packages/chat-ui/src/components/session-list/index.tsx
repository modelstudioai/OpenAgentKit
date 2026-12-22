import type { SessionSummary } from "@openagentkit/sdk/protocol";
import { type ReactNode, useEffect, useRef } from "react";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { Tooltip } from "../tooltip/index.tsx";
import sessionListStrings, { type SessionListStrings } from "./strings.ts";

/** 行内状态标记取值是中性展示词，形态按设计稿分三式：运行中是 loader 弧线（蓝取 `--kit-focus`，
 * 百炼蓝只保留给聚焦/热力类高亮），审批与异常是实色文字徽标，已完成是白描边圆点。徽标底色用
 * `--kit-warning`/`--kit-danger` 本体色，文字统一反白 `--kit-badge-fg`——`-fg` 语义色是给浅底
 * 深字的对比色，实色胶囊上读不出。 */
type StatusMark = "running" | "attention" | "failed" | "completed";

type StatusMarkShape = { kind: "loader" | "badge" | "dot"; className?: string };

const STATUS_MARKS: Record<StatusMark, StatusMarkShape> = {
	running: { kind: "loader", className: "text-[var(--kit-focus)]" },
	attention: { kind: "badge", className: "bg-[var(--kit-warning)] text-[var(--kit-badge-fg)]" },
	failed: { kind: "badge", className: "bg-[var(--kit-danger)] text-[var(--kit-danger-fg)]" },
	completed: { kind: "dot", className: "bg-[var(--kit-success)]" },
};

/** 服务端索引状态（协议词汇）→ 展示标记的映射：协议词汇收敛在此一处，prop 与标记只认中性词。
 * 索引终态只有 idle、没有「已完成」语义：调用方可在观察到回合收敛后把行状态回写成
 * `completed`，点亮「已完成」圆点（非协议值，仅作前端提示）。 */
const SESSION_STATUS_MARKS: Record<string, StatusMark> = {
	running: "running",
	requires_action: "attention",
	failed: "failed",
	completed: "completed",
};

/** 行内标记取值次序：打开行实时态 > 该行索引状态（列表重取前的滞留值最弱）。 */
function rowMark(
	active: boolean,
	activeStatus: StatusMark | undefined,
	status: string | undefined,
): StatusMark | undefined {
	const indexMark = status ? SESSION_STATUS_MARKS[status] : undefined;
	if (active && activeStatus) return activeStatus;
	return indexMark;
}

/** 侧栏搜索：按展示标题（title 回退 agent_slug）不区分大小写匹配。 */
export function filterSessions(sessions: SessionSummary[], keyword: string): SessionSummary[] {
	const q = keyword.trim().toLowerCase();
	if (!q) return sessions;
	return sessions.filter((session) => (session.title || session.agent_slug || "").toLowerCase().includes(q));
}

export interface SessionListProps {
	sessions: SessionSummary[];
	activeId: string | null;
	/** 行点击回传该行会话摘要：导航所需的 agent_slug 等字段随点击携带，调用方无需反查列表。 */
	onSelect: (session: SessionSummary) => void;
	/** 行尾「更多操作」菜单：每行渲染时调用 `menu(session)`，返回的元素闭包持有该行会话（⋯ 触发
	 * 按钮、弹层与菜单项全部由业务渲染；删除等破坏性动作由业务自备 AlertDialog 确认）。操作槽的
	 * 悬停显隐与编辑态隐藏由本组件持有；函数身份无需稳定。 */
	menu?: (session: SessionSummary) => ReactNode;
	/** 受控行内重命名：设为会话 id 让该行进入编辑态（通常在菜单「重命名」项 onClick 里设置）。 */
	editingId?: string | null;
	/** 编辑提交（Enter 或失焦）后回调：入参为会话 id 与去空白、截断到 120 字符的新标题；
	 * 清空或与展示标题相同视为取消，只退出不改名。 */
	onEdited?: (id: string, title: string) => void;
	/** 编辑态退出（提交或 Escape）时回调；受控模式下由调用方在此清空 editingId。 */
	onEditEnd?: (id: string) => void;
	/** 当前选中会话的实时状态，优先于该行索引状态展示——回合收敛后索引要等列表重取才更新，实时态
	 * 先行；只作用于打开行，不传时该行按 `session.status` 展示。`completed` 是纯前端提示：索引终态
	 * 只有 idle 没有完成语义，由调用方在回合收敛时设置、点击行或切换会话后清除。 */
	activeStatus?: "running" | "attention" | "failed" | "completed";
	/** workspace 使用舒展行高与按输入方式显隐的操作入口。 */
	variant?: "default" | "workspace";
	/** 无障碍名称：同一页面会有多个会话列表（侧栏分组/最近），用不同标签区分导航语义。 */
	ariaLabel?: string;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<SessionListStrings>;
	className?: string;
}

/** 操作槽的悬停显隐：只在有 hover 能力的细指针设备收起；菜单打开时 Radix 给 body 加
 * pointer-events:none，行 hover 与 group-hover 同时失效，靠触发钮的 data-state=open 钉住。 */
const ACTIONS_REVEAL =
	"[@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:opacity-0 group-hover/session:opacity-100 group-focus-within/session:opacity-100 has-[[data-state=open]]:opacity-100";

interface SessionItemClasses {
	row: string;
	select: string;
	edit: string;
	actions: string;
	/** workspace 行把状态标记钉进行尾操作槽时的包裹层；其余行标记走文档流，不渲染槽内形态。 */
	markSlot?: string;
}

function sessionItemClasses(workspace: boolean, active: boolean, markInSlot = false): SessionItemClasses {
	const focusClass = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
	// 编辑框焦点提示走描边加深而非 outline 环：文本框聚焦必然命中 :focus-visible，宿主全局焦点环
	// （如体验页 index.html 的 body 级规则）会以 +2px 外扩环压过 kit 的 -2px 内缩环，白底输入框上
	// 视觉膨胀一圈；outline-none 压掉宿主环后用 border 颜色表达焦点。
	const editFocusClass = "outline-none focus-visible:border-[var(--kit-focus)]";
	if (!workspace) {
		return {
			row: `mb-0.5 flex w-full items-center gap-1 rounded-[var(--kit-radius-sm)] px-2.5 py-1.5 text-[length:var(--kit-text-label)] ${
				active
					? "bg-[var(--kit-nav-active)] font-medium"
					: "hover:bg-[var(--kit-surface)] has-[[data-state=open]]:bg-[var(--kit-surface)]"
			}`,
			select: "min-w-0 flex-1 text-left",
			edit: `min-w-0 flex-1 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-2 py-1 text-[length:var(--kit-text-label)] ${editFocusClass}`,
			actions:
				"flex size-7 shrink-0 items-center justify-center rounded opacity-60 transition-opacity duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:opacity-100 has-[[data-state=open]]:opacity-100",
		};
	}
	// 选中态圆角比常态胖 2px（设计稿 36:3374）；条目高 34 = 6px 上下 + 22px 行高，条目间 2px。
	const radiusClass = active ? "rounded-[var(--kit-radius-control)]" : "rounded-[var(--kit-radius-sm)]";
	return {
		row: `group/session mb-0.5 flex w-full items-stretch text-[length:var(--kit-text-label)] ${radiusClass} ${
			active
				? "bg-[var(--kit-nav-active)] font-medium"
				: "hover:bg-[var(--kit-nav-active)]/50 has-[[data-state=open]]:bg-[var(--kit-nav-active)]/50"
		}${
			// 状态标记进操作槽的行：标记与菜单同占行尾 36px 槽，菜单打开（data-state=open）时经行级
			// has- 隐藏标记——打开菜单后 Radix 给 body 加 pointer-events:none，行 hover 与 focus-within
			// 都会失效，只剩这一条能钉住对调后的视觉。
			markInSlot ? " relative gap-1 has-[[data-state=open]]:[&_[data-slot=mark]]:opacity-0" : ""
		}`,
		select: `min-h-8 min-w-0 flex-1 cursor-pointer ${radiusClass} px-2 py-1.5 text-left leading-[var(--kit-leading-label)] ${focusClass}`,
		edit: `min-h-8 min-w-0 flex-1 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-2 py-1.5 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] ${editFocusClass}`,
		// 仅无触摸输入的细指针设备收起操作（触屏常显保证可达）；触发按钮由业务渲染（压掉 button 的
		// outline，键盘提示交给行的 focus-within 显隐），操作槽只管显隐与占位。有状态标记的行（含
		// 打开行）菜单一律悬停换入：状态默认占槽。
		actions: `flex w-9 shrink-0 items-center justify-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] transition-opacity duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none ${
			markInSlot || !active ? ACTIONS_REVEAL : ""
		}`,
		// 槽内状态标记：hover 设备钉进 w-9 操作槽与菜单同位对调，槽体右移 4px（right-1）——32px 宽
		// 徽标在 36px 槽内居中只剩 2px 会贴住圆角行缘，右移后徽标右缘留 6px，loader/圆点等小体量
		// 标记仍近似对齐菜单触发钮的字形中心；触屏无悬停，标记保持文档流与常显菜单并排。
		markSlot: markInSlot
			? "flex shrink-0 self-center transition-opacity duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:absolute [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:inset-y-0 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:right-1 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:w-9 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:items-center [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:justify-center [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:group-hover/session:opacity-0 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:group-focus-within/session:opacity-0"
			: undefined,
	};
}

/** 行内重命名输入框：只在编辑态挂载，Enter 或失焦提交、Escape 取消；
 * 卸载引发的失焦不再重复触发，提交校验（去空白、截断 120）由行统一处理后走 onEdited。 */
function RenameInput({
	title,
	className,
	onFinish,
	renameAria,
}: {
	title: string;
	className: string;
	onFinish: (next: string | null) => void;
	renameAria: string;
}) {
	const inputRef = useRef<HTMLInputElement>(null);
	const finishedRef = useRef(false);
	// 输入框只在编辑态挂载，挂载即聚焦；onFocus 里顺带全选方便整段替换。
	useEffect(() => {
		inputRef.current?.focus();
	}, []);
	const finish = (next: string | null) => {
		if (finishedRef.current) return;
		finishedRef.current = true;
		onFinish(next);
	};
	return (
		<input
			ref={inputRef}
			type="text"
			defaultValue={title}
			onBlur={() => finish(inputRef.current?.value ?? null)}
			onFocus={(event) => event.currentTarget.select()}
			onKeyDown={(event) => {
				if (event.key === "Enter") finish(inputRef.current?.value ?? null);
				if (event.key === "Escape") {
					event.preventDefault();
					finish(null);
				}
			}}
			aria-label={renameAria}
			className={className}
		/>
	);
}

/** 行尾状态标记：loader 弧线 / 实色文字徽标 / 白描边圆点三式，无标记且已归档时回落「已归档」文案。
 * workspace 行把标记钉进行尾操作槽时经 className/slot 覆盖包裹层（与菜单同位对调，见 markSlot）。 */
function RowMark({
	mark,
	markLabel,
	status,
	archivedLabel,
	className = "mr-1 flex shrink-0 self-center",
	slot,
}: {
	mark?: StatusMarkShape;
	markLabel?: string;
	status: SessionSummary["status"];
	archivedLabel: string;
	/** 包裹层定位覆盖；缺省为文档流行内形态（右距 4 由相邻菜单槽/行尾承接）。 */
	className?: string;
	/** data-slot 锚点：菜单打开时行级 has- 选择器据此隐藏槽内标记。 */
	slot?: string;
}) {
	if (!mark) {
		return status === "archived" ? (
			<span className="shrink-0 self-center pr-1 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
				{archivedLabel}
			</span>
		) : null;
	}
	return (
		<span role="img" aria-label={markLabel} title={markLabel} data-slot={slot} className={className}>
			{mark.kind === "loader" ? (
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					aria-hidden="true"
					className={`size-3.5 motion-safe:animate-spin ${mark.className ?? ""}`}
				>
					{/* 设计稿 loader-2：14px 盒内 3/4 弧、约 1px 描边（viewBox 24 按 14px 渲染取 2）。 */}
					<path d="M12 2a10 10 0 1 0 10 10" strokeWidth="2" strokeLinecap="round" />
				</svg>
			) : mark.kind === "badge" ? (
				<span
					className={`flex h-4.5 items-center rounded-[var(--kit-radius-xs)] px-1.25 text-[length:var(--kit-text-meta)] font-medium ${mark.className ?? ""}`}
				>
					{markLabel}
				</span>
			) : (
				<span
					aria-hidden="true"
					className={`size-1.5 rounded-full ring-1 ring-[var(--kit-surface)] ${mark.className ?? ""}`}
				/>
			)}
		</span>
	);
}

function SessionItem({
	session,
	active,
	activeStatus,
	onSelect,
	menu,
	editing,
	onEdited,
	onEditEnd,
	variant,
	strings,
}: Pick<SessionListProps, "onSelect" | "menu" | "onEdited" | "onEditEnd" | "variant" | "activeStatus"> & {
	session: SessionSummary;
	active: boolean;
	editing: boolean;
	strings: SessionListStrings;
}) {
	const workspace = variant === "workspace";
	const title = session.title || session.agent_slug;
	const markKey = rowMark(active, activeStatus, session.status);
	const mark = markKey ? STATUS_MARKS[markKey] : undefined;
	const markLabel = markKey ? strings.status[markKey] : undefined;
	// workspace 且行带菜单与状态标记时：标记钉进行尾操作槽默认展示，hover/聚焦时菜单换入；
	// 触屏无悬停，标记保持文档流与常显菜单并排。
	const markInSlot = workspace && Boolean(menu) && Boolean(mark);
	const classes = sessionItemClasses(workspace, active, markInSlot);
	/** 提交与 Escape 都算退出；next 为 null 表示取消。 */
	const finishEditing = (next: string | null) => {
		if (next !== null) {
			const trimmed = next.trim().slice(0, 120);
			if (trimmed && trimmed !== title) onEdited?.(session.session_id, trimmed);
		}
		onEditEnd?.(session.session_id);
	};
	return (
		<div className={classes.row}>
			{/* 行容器与操作按钮并列，避免嵌套 button 导致真实点击时操作不可达。 */}
			{editing ? (
				<RenameInput title={title} className={classes.edit} onFinish={finishEditing} renameAria={strings.renameAria} />
			) : (
				<button
					type="button"
					onClick={() => onSelect(session)}
					aria-current={active ? "true" : undefined}
					className={classes.select}
				>
					{/* 截断收敛到内层 span，Tooltip 的溢出检测才有正确的 scrollWidth/clientWidth。 */}
					<Tooltip className="block truncate" content={title} overflowOnly>
						{title}
					</Tooltip>
				</button>
			)}
			{!editing && menu && mark && markInSlot ? (
				// 槽内形态：标记钉进 w-9 操作槽位，data-slot 供行级 has- 在菜单打开时隐藏它。
				<RowMark
					mark={mark}
					markLabel={markLabel}
					status={session.status}
					archivedLabel={strings.archived}
					className={classes.markSlot}
					slot="mark"
				/>
			) : (
				<RowMark mark={mark} markLabel={markLabel} status={session.status} archivedLabel={strings.archived} />
			)}
			{/* 菜单元素由业务经 menu(session) 构造；编辑态整组卸载，避免与行内输入争夺注意力。 */}
			{!editing && menu ? <div className={classes.actions}>{menu(session)}</div> : null}
		</div>
	);
}

/** 会话列表只负责展示与操作槽；行尾菜单经 menu(session) 由调用方构造，容器、新建入口及操作确认由调用方提供。 */
export function SessionList({
	sessions,
	activeId,
	activeStatus,
	onSelect,
	menu,
	editingId,
	onEdited,
	onEditEnd,
	variant = "default",
	ariaLabel,
	className,
	strings: stringsOverride,
}: SessionListProps) {
	const strings = resolveStrings(sessionListStrings, useKitLocale(), stringsOverride);
	// workspace 条目胶囊贯穿整列（设计稿 36:3374），默认档保留行内缩进。
	return (
		<nav
			className={`min-h-0 flex-1 overflow-y-auto pb-3 ${variant === "workspace" ? "" : "px-2"} ${className ?? ""}`}
			aria-label={ariaLabel ?? strings.aria}
		>
			{sessions.length === 0 ? (
				<p className="p-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">{strings.empty}</p>
			) : null}
			{sessions.map((session) => (
				<SessionItem
					key={session.session_id}
					session={session}
					active={session.session_id === activeId}
					editing={session.session_id === editingId}
					activeStatus={activeStatus}
					onSelect={onSelect}
					menu={menu}
					onEdited={onEdited}
					onEditEnd={onEditEnd}
					variant={variant}
					strings={strings}
				/>
			))}
		</nav>
	);
}
