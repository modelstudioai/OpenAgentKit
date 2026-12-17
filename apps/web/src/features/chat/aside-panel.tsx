import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
import type {
	AgentMemoryStore,
	AgentResourceItem,
	AgentSummary,
	ArtifactDescriptor,
	RemoteAgentResources,
} from "@openagentkit/sdk/protocol";
import {
	AsidePanelRow,
	AsidePanelSection,
	FileTypeIcon,
	fileIconType,
	SubAgentPanel,
	Tooltip,
} from "@openagentpack/kit-chat-ui";

/* 卡内间距统一由 kit 的 AsidePanel / AsidePanelSection / AsidePanelRow 提供（设计稿 68:28061），
 * 这里只组装分区内容，不再本地声明标题行、分区与行的间距。 */

/** Agent 分区行首图标：lucide bot 等价形（24 viewBox、1.5 描边、currentColor，与资源行图标同族）。 */
const BotIcon = ({ className }: { className: string }) => (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className={className}>
		<path strokeLinecap="round" strokeLinejoin="round" d="M12 8V4H8" />
		<rect x="4" y="8" width="16" height="12" rx="2" />
		<path strokeLinecap="round" strokeLinejoin="round" d="M2 14h2" />
		<path strokeLinecap="round" strokeLinejoin="round" d="M20 14h2" />
		<path strokeLinecap="round" strokeLinejoin="round" d="M15 13v2" />
		<path strokeLinecap="round" strokeLinejoin="round" d="M9 13v2" />
	</svg>
);

/** 资源面板「Agent 信息」分区：标题行点击折叠，内容为 Agent 行（图标 + 名称）与描述（.kit-collapse 高度过渡）。 */
import { useTranslation } from "react-i18next";

function AsideAgentSection({ name, description }: { name: string; description: string | undefined }) {
	const { t } = useTranslation("chat");
	return (
		<AsidePanelSection title={t("aside.agentInfo")} divider={false} collapsible>
			<AsidePanelRow>
				<BotIcon className="size-4 shrink-0 text-[var(--kit-fg-muted)]" />
				<div className="min-w-0 flex-1 truncate">{name}</div>
			</AsidePanelRow>
			{description ? (
				<p className="m-0 px-3 text-[length:var(--kit-text-label)] leading-6 text-[var(--kit-fg-muted)] [overflow-wrap:anywhere]">
					{description}
				</p>
			) : null}
		</AsidePanelSection>
	);
}

/** 资源面板「会话产物」分区：行点击新窗口预览（不可预览类型由调用方回退下载）、
 * 行尾下载按钮直接下载；两个交互并列不嵌套；无产物时保留空态占位，切会话拉取期间走骨架。 */
function AsideArtifactsSection({
	artifacts,
	loading = false,
	onArtifactOpen,
	onArtifactDownload,
}: {
	artifacts: ArtifactDescriptor[];
	loading?: boolean;
	onArtifactOpen: (fileId: string, contentType?: string) => void;
	onArtifactDownload: (fileId: string) => void;
}) {
	const { t } = useTranslation("chat");
	return (
		<AsidePanelSection
			title={t("aside.artifacts")}
			count={!loading && artifacts.length > 0 ? artifacts.length : undefined}
			collapsible
			scrollable
		>
			{loading ? (
				<>
					<AsideSkeletonRow width="w-3/5" />
					<AsideSkeletonRow width="w-2/5" />
				</>
			) : artifacts.length > 0 ? (
				artifacts.map((artifact) => {
					const name = artifact.filename ?? artifact.file_id;
					const fileType = fileIconType(name, artifact.content_type);
					return (
						<AsidePanelRow key={artifact.file_id} interactive className="gap-1">
							<button
								type="button"
								title={name}
								aria-label={t("aside.openFile", { name })}
								onClick={() => onArtifactOpen(artifact.file_id, artifact.content_type)}
								className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-[var(--kit-radius-control)] text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
							>
								<span
									aria-hidden
									className="grid size-6 shrink-0 place-items-center rounded-[var(--kit-radius-xs)] bg-[var(--kit-bg-subtle)]"
								>
									<FileTypeIcon type={fileType ?? "file"} size={16} />
								</span>
								<span className="min-w-0 flex-1 truncate">{name}</span>
							</button>
							<button
								type="button"
								aria-label={t("aside.downloadFile", { name })}
								title={t("aside.download")}
								onClick={() => onArtifactDownload(artifact.file_id)}
								className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-[var(--kit-radius-control)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
							>
								<svg
									aria-hidden="true"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="1.5"
									strokeLinecap="round"
									strokeLinejoin="round"
									className="size-3.5"
								>
									<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
								</svg>
							</button>
						</AsidePanelRow>
					);
				})
			) : (
				<div className="rounded-[var(--kit-radius-sm)] border border-dashed border-[var(--kit-border)] px-3 py-3 text-[length:var(--kit-text-caption)] leading-relaxed text-[var(--kit-fg-muted)]">
					{t("aside.artifactsEmpty")}
				</div>
			)}
		</AsidePanelSection>
	);
}

/** 骨架条：扫光与底色沿用 kit 骨架 token（与 MessageListSkeleton 同源），不引入新视觉。 */
const SKELETON_BLOCK =
	"relative overflow-hidden bg-[var(--kit-skeleton-bar)] after:pointer-events-none after:absolute after:inset-0 after:content-[''] after:-translate-x-full after:bg-linear-to-r after:from-transparent after:via-[var(--kit-skeleton-sheen)] after:to-transparent after:animate-(--kit-animate-skeleton)";

function AsideSkeletonTitle() {
	return <span aria-hidden className={`${SKELETON_BLOCK} inline-block h-3.5 w-12 rounded-[var(--kit-radius-xs)]`} />;
}

/** 资源行骨架：与真实行同节奏（16 图标块 + 文字条），宽度按行错开。 */
function AsideSkeletonRow({ width }: { width: string }) {
	return (
		<AsidePanelRow>
			<span aria-hidden className={`${SKELETON_BLOCK} size-4 shrink-0 rounded-[var(--kit-radius-xs)]`} />
			<span aria-hidden className={`${SKELETON_BLOCK} h-3 min-w-0 rounded-full ${width}`} />
		</AsidePanelRow>
	);
}

/** 面板整体骨架：切会话/权限回读期间占位，面板壳与分区节奏保持常驻，不再收起再展开。 */
export function AsidePanelSkeleton() {
	const { t } = useTranslation("chat");
	return (
		<div role="status" aria-label={t("aside.loading")} className="animate-(--kit-animate-overlay-in)">
			<AsidePanelSection title={<AsideSkeletonTitle />} divider={false} collapsible>
				<AsideSkeletonRow width="w-1/2" />
			</AsidePanelSection>
			<AsidePanelSection title={<AsideSkeletonTitle />} collapsible>
				<AsideSkeletonRow width="w-3/5" />
				<AsideSkeletonRow width="w-2/5" />
				<AsideSkeletonRow width="w-1/2" />
			</AsidePanelSection>
			<AsidePanelSection title={<AsideSkeletonTitle />} collapsible>
				<AsideSkeletonRow width="w-2/5" />
				<AsideSkeletonRow width="w-1/2" />
			</AsidePanelSection>
		</div>
	);
}

/** 资源面板主体：Agent 信息 + 子 Agent 分区 + MCP/工具/Skills 分区 + 会话产物。资源由 ChatView
 * 拉取后传入（输入框技能选择与这里共用一份数据），不再随面板开合懒加载。 */
export function AsidePanelSections({
	agent,
	resources,
	memories,
	multiAgent,
	artifacts,
	artifactsLoading = false,
	onArtifactOpen,
	onArtifactDownload,
}: {
	agent: AgentSummary | null;
	resources: RemoteAgentResources | null;
	memories: AgentMemoryStore[] | null;
	multiAgent?: ChatMultiAgent;
	artifacts: ArtifactDescriptor[];
	/** 切会话拉产物期间只让「产物」分区走骨架，其余已完成分区不闪 */
	artifactsLoading?: boolean;
	onArtifactOpen: (fileId: string, contentType?: string) => void;
	onArtifactDownload: (fileId: string) => void;
}) {
	return (
		<>
			{agent && <AsideAgentSection name={agent.display_name} description={agent.description} />}
			<SubAgentPanel multiAgent={multiAgent} />
			<AsideAgentResourceSections resources={resources} />
			<AsideMemoryStoresSection stores={memories} />
			<AsideArtifactsSection
				artifacts={artifacts}
				loading={artifactsLoading}
				onArtifactOpen={onArtifactOpen}
				onArtifactDownload={onArtifactDownload}
			/>
		</>
	);
}

/** 资源分区行图标：与附件图标同族（24 viewBox、1.5 描边、currentColor）；技能=书、MCP=插头、工具=扳手。 */
const SkillIcon = ({ className }: { className: string }) => (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className={className}>
		<path strokeLinecap="round" strokeLinejoin="round" d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
		<path strokeLinecap="round" strokeLinejoin="round" d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
	</svg>
);

const McpIcon = ({ className }: { className: string }) => (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className={className}>
		<path
			strokeLinecap="round"
			strokeLinejoin="round"
			d="M9 7V2.5M15 7V2.5M7 7h10v5.5a5 5 0 0 1-5 5 5 5 0 0 1-5-5zM12 17.5v4"
		/>
	</svg>
);

const ToolIcon = ({ className }: { className: string }) => (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className={className}>
		<path
			strokeLinecap="round"
			strokeLinejoin="round"
			d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z"
		/>
	</svg>
);

/** 资源行类型 → 图标：技能与 MCP 合并分区按条目来源区分图标。 */
const RESOURCE_ICONS = { skill: SkillIcon, mcp: McpIcon, tool: ToolIcon } as const;
type AgentResourceRow = AgentResourceItem & { kind: keyof typeof RESOURCE_ICONS };

/** 工具权限标记 → chat 词典键；文案与运行时审批语义对齐（ask 走审批卡，allow 直接执行）。 */
const PERMISSION_KEYS = { allow: "aside.permissions.allow", ask: "aside.permissions.ask" } as const;

/** 三个配置分区共用一份资源投影；Skills 与 MCP 同属外部能力清单故合并展示（skills 在前），
 * 工具单列；收在这里避免 ChatView 复杂度继续膨胀。 */
function AsideAgentResourceSections({ resources }: { resources: RemoteAgentResources | null }) {
	const { t } = useTranslation("chat");
	const skillRows: AgentResourceRow[] = (resources?.skills ?? []).map((item) => ({ ...item, kind: "skill" }));
	const mcpRows: AgentResourceRow[] = (resources?.mcp_servers ?? []).map((item) => ({ ...item, kind: "mcp" }));
	const toolRows: AgentResourceRow[] = (resources?.tools ?? []).map((item) => ({ ...item, kind: "tool" }));
	return (
		<>
			<AsideResourceSection title={t("aside.resources.skillsMcp")} items={[...skillRows, ...mcpRows]} />
			<AsideResourceSection title={t("aside.resources.tools")} items={toolRows} />
		</>
	);
}

/** 资源面板「技能与 MCP / 工具」分区：类型图标 + 名称（+ 权限标记）的紧凑列表；空分区不渲染。 */
function AsideResourceSection({ title, items }: { title: string; items: AgentResourceRow[] }) {
	const { t } = useTranslation("chat");
	if (items.length === 0) return null;
	return (
		<AsidePanelSection title={title} count={items.length} collapsible>
			{items.map((item) => {
				const Icon = RESOURCE_ICONS[item.kind];
				return (
					<AsidePanelRow key={`${item.kind}:${item.name}`}>
						<Icon className="size-4 shrink-0 text-[var(--kit-fg-muted)]" />
						<div className="min-w-0 flex-1 truncate">{item.name}</div>
						{item.permission ? (
							<span className="ml-auto shrink-0 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
								{t(PERMISSION_KEYS[item.permission])}
							</span>
						) : null}
					</AsidePanelRow>
				);
			})}
		</AsidePanelSection>
	);
}

/** 资源面板「记忆库」分区：目录配置的成员侧最小投影（库名称 + 单行描述，溢出 tooltip 展开），
 * 不透出库 ID、权限或条目；未配置或解析降级时整体隐藏。 */
function AsideMemoryStoresSection({ stores }: { stores: AgentMemoryStore[] | null }) {
	const { t } = useTranslation("chat");
	if (!stores?.length) return null;
	return (
		<AsidePanelSection title={t("aside.resources.memory")} count={stores.length} collapsible>
			<div className="flex flex-col gap-3">
				{stores.map((store) => (
					<div key={store.name} className="min-w-0 px-3">
						<div className="text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg)]">
							{store.name}
						</div>
						{store.description ? (
							<Tooltip
								className="mt-0.5 block truncate text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]"
								content={store.description}
								overflowOnly
							>
								{store.description}
							</Tooltip>
						) : null}
					</div>
				))}
			</div>
		</AsidePanelSection>
	);
}
