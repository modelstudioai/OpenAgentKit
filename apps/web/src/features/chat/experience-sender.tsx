import { useIsMobile } from "@openagentkit/sdk/hooks";
import { mcpInputMarkerRanges, skillInputTokens } from "@openagentkit/sdk/protocol";
import {
	type AttachmentItem,
	Attachments,
	Button,
	ButtonGroup,
	Sender,
	type SenderMcpServer,
	type SenderRef,
	type SenderSelection,
	type SenderSkill,
	SkillGlyph,
	Suggestion,
	Tooltip,
	useSenderScaleRequest,
} from "@openagentpack/kit-chat-ui";
import { ArrowUpToLine, ListPlus } from "lucide-react";
import { forwardRef, type ReactNode, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExperienceAddMenu, type SteerControl } from "./experience-add-menu";

/** MCP 候选项图标：扳手（与 Sender chip / 添加菜单的 MCP icon 同形）。 */
const WrenchIcon = () => (
	<svg
		aria-hidden="true"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.5"
		className="size-4 shrink-0 text-[var(--kit-accent)]"
	>
		<path
			strokeLinecap="round"
			strokeLinejoin="round"
			d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"
		/>
	</svg>
);

function AttachmentPanel({
	items,
	disabled,
	onPickFile,
	onDrop,
	onRemove,
}: {
	items: AttachmentItem[];
	disabled: boolean;
	onPickFile: (accept?: string) => void;
	onDrop: (files: File[]) => void;
	onRemove: (fileId: string) => void;
}) {
	const { t } = useTranslation("chat");
	return (
		<div className="flex flex-col gap-2">
			{items.length > 0 ? (
				<>
					<Attachments
						disabled={disabled}
						items={items}
						onPick={onPickFile}
						onSelectFiles={onDrop}
						onRemove={(item) => onRemove(item.uid)}
						overflow="scrollX"
					/>
					<p className="text-[length:var(--kit-text-meta)] text-[var(--kit-fg-muted)]">{t("sender.attachmentNote")}</p>
				</>
			) : null}
		</div>
	);
}

function DeliveryActions({
	steerEnabled,
	disabled,
	queueDisabled,
	onQueue,
}: {
	steerEnabled: boolean;
	disabled: boolean;
	queueDisabled: boolean;
	onQueue: () => void;
}) {
	const { t } = useTranslation("chat");
	const PrimaryIcon = steerEnabled ? ArrowUpToLine : ListPlus;
	return (
		<ButtonGroup aria-label={t("inbox.delivery")}>
			{steerEnabled && (
				<Button
					variant="outline"
					size="sm"
					type="button"
					disabled={queueDisabled}
					onClick={onQueue}
					title={t("inbox.queueHint")}
				>
					<ListPlus className="size-3.5 @max-sm/composer:hidden" aria-hidden="true" />
					{t("inbox.queue")}
				</Button>
			)}
			<Button
				size="sm"
				type="submit"
				disabled={disabled}
				title={t(steerEnabled ? "inbox.steerEnterHint" : "inbox.queueEnterHint")}
			>
				<PrimaryIcon className="size-3.5 @max-sm/composer:hidden" aria-hidden="true" />
				{t(steerEnabled ? "inbox.steer" : "inbox.queue")}
			</Button>
		</ButtonGroup>
	);
}

interface ExperienceSenderProps {
	localTools?: ReactNode;
	steer?: SteerControl;
	items: AttachmentItem[];
	/** 当前 Agent 已绑定技能；"/" 触发选择器，选中的标记随正文派生 skills 载荷上送。 */
	skills?: SenderSkill[];
	/** 当前 Agent 可用的 MCP 服务；"/" 候选里选中插 `@name ` 意图标记，保留在正文提示模型（ADR-0016）。 */
	mcpServers?: SenderMcpServer[];
	turnRunning: boolean;
	delivery?: {
		busy: boolean;
		queueBlocked?: boolean;
		steerReady?: boolean;
		send: (text: string, mode: "next_turn" | "steer", skills?: string[]) => void;
	};
	sending?: boolean;
	canSend: boolean;
	/** 禁发原因（如「暂无可用 Agent」）：发送键置灰时悬停/聚焦提示，缺省不出气泡。 */
	submitBlockedHint?: string;
	disabled: boolean;
	/** 暂存附件尚在 provider 安全扫描中：允许继续输入，仅禁发。 */
	processing: boolean;
	onPickFile: (accept?: string) => void;
	onDrop: (files: File[]) => void;
	onRemove: (fileId: string) => void;
	onSend: (text: string, skills?: string[]) => void;
	onStop: () => void;
	value: string;
	onValueChange: (value: string) => void;
}

/** 引导暂不可用时，不能把 Enter 悄悄改成排队。显式排队只受自身准入和提交锁限制。 */
function deliveryControls(
	delivery: ExperienceSenderProps["delivery"],
	steer: SteerControl | undefined,
	sending: boolean,
	canSend: boolean,
) {
	const busy = sending || !!delivery?.busy;
	const queueDisabled = busy || !!delivery?.queueBlocked;
	const steerDisabled = busy || !!steer?.unavailable || delivery?.steerReady === false;
	const submitDisabled = delivery
		? !!steer?.pending || (steer?.enabled ? steerDisabled : queueDisabled)
		: busy || !canSend;
	return { queueDisabled, submitDisabled };
}

function deliveryPrompt(steer?: SteerControl, ready?: boolean) {
	if (!steer?.enabled) return "inbox.placeholder";
	if (steer.unavailable) return "inbox.steerUnavailable";
	return ready === false ? "inbox.steerWaiting" : "inbox.steerPlaceholder";
}

export const ExperienceSender = forwardRef<SenderRef, ExperienceSenderProps>(function ExperienceSender(
	{
		localTools,
		steer,
		items,
		skills,
		mcpServers,
		turnRunning,
		delivery,
		sending = false,
		canSend,
		submitBlockedHint,
		disabled,
		processing,
		onPickFile,
		onDrop,
		onRemove,
		onSend,
		onStop,
		value,
		onValueChange,
	},
	ref,
) {
	const compactPlaceholder = useIsMobile(1024);
	const { t } = useTranslation("chat");
	// dock 缩放态请求（滚动离底）：附件面板展开时不缩放，避免紧凑态裁切附件区。
	const scrollScaleRequest = useSenderScaleRequest();
	const [selection, setSelection] = useState<SenderSelection>({ start: 0, end: 0 });
	const senderRef = useRef<SenderRef>(null);
	const hasDeliveryActions = !!delivery && !!value.trim();
	const steerEnabled = steer?.enabled === true;
	const { queueDisabled, submitDisabled } = deliveryControls(delivery, steer, sending || processing, canSend);
	const placeholder = delivery
		? t(deliveryPrompt(steer, delivery.steerReady))
		: compactPlaceholder
			? t("sender.placeholderMobile")
			: undefined;
	const prefix = hasDeliveryActions
		? "flex-wrap! [&>button:first-child]:shrink-0"
		: "flex-nowrap! [&>button:first-child]:shrink-0";
	// 外部 ref（新任务页选中助手/功能胶囊后聚焦输入）转发到内部 Sender 句柄。
	useImperativeHandle(ref, () => senderRef.current!);
	const skillNames = useMemo(() => skills?.map((skill) => skill.name) ?? [], [skills]);
	const mcpNames = useMemo(() => mcpServers?.map((server) => server.name) ?? [], [mcpServers]);
	const skillItems = useMemo(
		() =>
			(skills ?? []).map((skill) => ({
				label: skill.name,
				value: skill.name,
				...(skill.description ? { description: skill.description } : {}),
				icon: <SkillGlyph className="size-4 shrink-0 text-[var(--kit-accent)]" />,
				data: "skill",
			})),
		[skills],
	);
	const mcpItems = useMemo(
		() =>
			(mcpServers ?? []).map((server) => ({
				label: server.name,
				value: server.name,
				...(server.description ? { description: server.description } : {}),
				icon: <WrenchIcon />,
				data: "mcp",
			})),
		[mcpServers],
	);
	const suggestionItems = useMemo(() => [...skillItems, ...mcpItems], [skillItems, mcpItems]);
	// 草稿里的 /name 标记清单：添加菜单技能行的选中态由它派生。
	const draftSkills = useMemo(() => skillInputTokens(value, skillNames), [value, skillNames]);
	const toggleSkill = (name: string) => {
		if (draftSkills.includes(name)) {
			onValueChange(value.replace(`/${name} `, ""));
		} else {
			const separator = /\S$/.test(value) ? " " : "";
			senderRef.current?.replaceRange(value.length, value.length, `${separator}/${name} `);
		}
	};
	return (
		<Suggestion
			block
			// 仅手机上实际显示澄清表单时压缩草稿区。保留编辑器与工具栏，输入和停止均可直接操作。
			className="@container/composer max-md:peer-has-[form]/clarification:[&_form]:min-h-[var(--kit-sender-compact-height)]
				max-md:peer-has-[form]/clarification:[&_.kit-sender-main]:pt-1
				max-md:peer-has-[form]/clarification:[&_.kit-sender-toolbar]:pt-1
				max-md:peer-has-[form]/clarification:[&_.kit-sender-toolbar]:pb-2
				max-md:peer-has-[form]/clarification:[&_[aria-multiline]]:min-h-0!
				max-md:peer-has-[form]/clarification:[&_[aria-multiline]]:max-h-[calc(1lh+var(--kit-space-4))]!"
			items={suggestionItems}
			value={value}
			caret={selection.end}
			trigger="/"
			filter={(item, query) => {
				const inserted =
					item.data === "skill"
						? skillInputTokens(value, skillNames)
						: mcpInputMarkerRanges(value, mcpNames).map((marker) => marker.name);
				return item.value.toLowerCase().startsWith(query.toLowerCase()) && !inserted.includes(item.value);
			}}
			onSelect={(_, item, context) => {
				if (!context) return;
				// 查询后若紧跟分隔空格则一并消费，避免替换后出现双空格。
				const end = value[context.end] === " " ? context.end + 1 : context.end;
				// 技能插 /name 标记、MCP 插 @name 意图标记（ADR-0016）。
				const prefix = item.data === "skill" ? "/" : "@";
				senderRef.current?.replaceRange(context.start, end, `${prefix}${item.value} `);
			}}
		>
			{({ onKeyDown, inputProps }) => (
				<Sender
					ref={senderRef}
					variant="workspace"
					autoSize={{ minRows: 2, maxRows: 6 }}
					classNames={{
						prefix,
						// 附件区与编辑区各占至多 1/5 可视高度，给工具栏和审批中的停止按钮留出空间。
						input: items.length
							? "max-h-[min(calc(6lh+var(--kit-space-4)),calc(var(--kit-viewport-height,100dvh)/5))]!"
							: undefined,
					}}
					scaleOnBlur={items.length === 0 && scrollScaleRequest}
					value={value}
					skills={skills}
					mcpServers={mcpServers}
					placeholder={placeholder}
					onChange={onValueChange}
					onSelectionChange={setSelection}
					onKeyDown={onKeyDown}
					inputProps={inputProps}
					onPasteFile={onDrop}
					onSubmit={
						delivery ? (text, skills) => delivery.send(text, steerEnabled ? "steer" : "next_turn", skills) : onSend
					}
					onCancel={onStop}
					loading={turnRunning && !delivery}
					submitDisabled={submitDisabled}
					disabled={disabled}
					// 提交请求在途时发送按钮换成加载环：还不是可停止的回合，不能用 loading 的停止形态。
					suffix={(origin, { components: { LoadingButton } }) => (
						<>
							{delivery ? (
								<>
									{hasDeliveryActions && (
										<DeliveryActions
											steerEnabled={steerEnabled}
											disabled={disabled || submitDisabled}
											queueDisabled={disabled || queueDisabled}
											onQueue={() => delivery.send(value, "next_turn", draftSkills)}
										/>
									)}
									<Tooltip className="inline-flex" content={t("inbox.stop")}>
										<LoadingButton />
									</Tooltip>
								</>
							) : sending ? (
								<span className="relative grid size-10 place-items-center rounded-full bg-[var(--kit-accent)] text-[var(--kit-accent-fg)] opacity-80">
									<span className="sr-only">{t("sender.sendingSr")}</span>
									<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="size-5 motion-safe:animate-spin">
										<circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" className="opacity-25" />
										<path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
									</svg>
								</span>
							) : submitBlockedHint ? (
								/* 禁发原因气泡：disabled 按钮不派发鼠标事件，置灰时让指针事件落到触发器
								   span 上（同 html-preview-panel 的 disabled:pointer-events-none 手法），
								   not-allowed 光标随之外移到触发器。 */
								<Tooltip
									className="inline-flex cursor-not-allowed [&>button:disabled]:pointer-events-none"
									content={submitBlockedHint}
								>
									{origin}
								</Tooltip>
							) : (
								origin
							)}
						</>
					)}
					prefix={
						<>
							<ExperienceAddMenu
								steer={steer}
								skills={skills ?? []}
								mcpServers={mcpServers ?? []}
								draftSkills={draftSkills}
								disabled={disabled || items.some((item) => item.status === "uploading")}
								onToggleSkill={toggleSkill}
								onPickFile={() => onPickFile()}
							/>
							{localTools}
						</>
					}
					header={
						// BailianBox 附件区无标题行与分隔线：卡列表直接贴编辑区上方，注释文案保留扫描语义。
						<Sender.Header open={items.length > 0} closable={false} className="border-none">
							<AttachmentPanel
								items={items}
								disabled={disabled}
								onPickFile={onPickFile}
								onDrop={onDrop}
								onRemove={onRemove}
							/>
						</Sender.Header>
					}
				/>
			)}
		</Suggestion>
	);
});
