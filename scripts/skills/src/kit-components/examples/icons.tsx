import {
	BookIcon,
	BrainIcon,
	BrandBilibiliIcon,
	BrandGithubIcon,
	DownloadIcon,
	EditIcon,
	FileDescriptionIcon,
	FileTypeIcon,
	fileIconType,
	LayoutSidebarRightCollapseIcon,
	PackageIcon,
	PaperclipIcon,
	SearchIcon,
	SettingsIcon,
	TextRecognitionIcon,
	ToolIcon,
	TrashIcon,
	WorldIcon,
} from "@openagentpack/kit-chat-ui";

/** 图标默认继承父级文字色；color 可显式覆盖，推荐传冻结 token。 */
export function IconGallery() {
	return (
		<div className="grid w-fit grid-cols-2 gap-x-6 gap-y-2 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
			<span className="flex items-center gap-2">
				<SearchIcon size={16} />
				放大镜
			</span>
			<span className="flex items-center gap-2">
				<SettingsIcon size={16} />
				齿轮
			</span>
			<span className="flex items-center gap-2">
				<EditIcon size={16} />
				编辑
			</span>
			<span className="flex items-center gap-2">
				<PaperclipIcon size={16} />
				回形针
			</span>
			<span className="flex items-center gap-2">
				<FileDescriptionIcon size={16} />
				文档
			</span>
			<span className="flex items-center gap-2">
				<BookIcon size={16} />
				书本
			</span>
			<span className="flex items-center gap-2">
				<BrainIcon size={16} />
				大脑
			</span>
			<span className="flex items-center gap-2">
				<WorldIcon size={16} />
				地球
			</span>
			<span className="flex items-center gap-2">
				<TextRecognitionIcon size={16} />
				取景文字
			</span>
			<span className="flex items-center gap-2">
				<ToolIcon size={16} />
				扳手
			</span>
			<span className="flex items-center gap-2">
				<PackageIcon size={20} />
				包裹
			</span>
			<span className="flex items-center gap-2">
				<LayoutSidebarRightCollapseIcon size={16} />
				侧栏收起
			</span>
			<span className="flex items-center gap-2">
				<BrandBilibiliIcon size={16} />
				电视
			</span>
			<span className="flex items-center gap-2">
				<BrandGithubIcon size={16} />
				GitHub
			</span>
			<span className="flex items-center gap-2">
				<DownloadIcon size={16} />
				下载
			</span>
			<span className="flex items-center gap-2">
				<TrashIcon size={16} color="var(--kit-danger)" />
				删除
			</span>
			<span className="flex items-center gap-2">
				<FileTypeIcon type={fileIconType("季度报告.pdf") ?? "file"} size={16} />
				PDF 文件（彩色）
			</span>
			<span className="flex items-center gap-2">
				<FileTypeIcon type="file" size={16} />
				未知类型（兜底）
			</span>
			<span className="flex items-center gap-2">
				<FileTypeIcon type="xlsx" size={16} />
				XLSX 文件（彩色）
			</span>
		</div>
	);
}

export function IconToolbar() {
	return (
		<div className="flex items-center gap-1">
			<button
				type="button"
				aria-label="搜索"
				className="grid size-8 place-items-center rounded-[var(--kit-radius-control)] hover:bg-[var(--kit-bg-subtle)]"
			>
				<SearchIcon size={16} />
			</button>
			<button
				type="button"
				aria-label="上传附件"
				className="grid size-8 place-items-center rounded-[var(--kit-radius-control)] hover:bg-[var(--kit-bg-subtle)]"
			>
				<PaperclipIcon size={16} />
			</button>
			<button
				type="button"
				aria-label="删除"
				className="grid size-8 place-items-center rounded-[var(--kit-radius-control)] hover:bg-[var(--kit-bg-subtle)]"
			>
				<TrashIcon size={16} color="var(--kit-danger)" />
			</button>
		</div>
	);
}
