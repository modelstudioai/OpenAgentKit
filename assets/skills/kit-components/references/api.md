# API 参考

本页由 `pnpm gen:skills` 生成。更新公开 TypeScript 声明或中文 catalog 后重新生成。
字段类型和必填性来自公开 API，行为说明依据所列文档整理。
组件表格列出 Kit 自有属性。组件按声明继承标准的 React/DOM 属性。
参考中的包名用于仓库内导入。业务项目按[复制组件和 Kit SDK](copy-in.md)改用本地源码入口。

## 目录

- [LoginFields](#loginfields)
- [LoginLayout](#loginlayout)
- [DeployPromoCard](#deploypromocard)
- [Actions](#actions)
- [ActionsCopy](#actionscopy)
- [ActionsFeedback](#actionsfeedback)
- [Actions.Copy](#actionscopy-1)
- [Actions.Feedback](#actionsfeedback-1)
- [ActionsRegenerate](#actionsregenerate)
- [Actions.Regenerate](#actionsregenerate-1)
- [AttachmentFileCard](#attachmentfilecard)
- [Attachments](#attachments)
- [Attachments.FileCard](#attachmentsfilecard)
- [Layout](#layout)
- [AsidePanel](#asidepanel)
- [AsidePanelSection](#asidepanelsection)
- [AsidePanelDivider](#asidepaneldivider)
- [AsidePanelRow](#asidepanelrow)
- [AsidePanelRowButton](#asidepanelrowbutton)
- [DesktopAside](#desktopaside)
- [AsideToggle](#asidetoggle)
- [SidebarCollapseHandle](#sidebarcollapsehandle)
- [Chat](#chat)
- [AgentHeader](#agentheader)
- [isIconImageSource](#isiconimagesource)
- [KitLocaleProvider](#kitlocaleprovider)
- [useKitLocale](#usekitlocale)
- [resolveStrings](#resolvestrings)
- [useKitStrings](#usekitstrings)
- [formatKitStrings](#formatkitstrings)
- [withIdentifierBreaks](#withidentifierbreaks)
- [KitPortalProvider](#kitportalprovider)
- [useKitPortalContainer](#usekitportalcontainer)
- [ConfirmDialog](#confirmdialog)
- [PromptDialog](#promptdialog)
- [MessageViewport](#messageviewport)
- [NotificationViewport](#notificationviewport)
- [useNotifications](#usenotifications)
- [EmptyState](#emptystate)
- [ErrorState](#errorstate)
- [SessionSidebar](#sessionsidebar)
- [SessionSearchDialog](#sessionsearchdialog)
- [StatusIndicator](#statusindicator)
- [SubAgentPanel](#subagentpanel)
- [ThreadPanel](#threadpanel)
- [CodeHighlighter](#codehighlighter)
- [FileCard](#filecard)
- [Markdown](#markdown)
- [Mermaid](#mermaid)
- [ArtifactPreviewProvider](#artifactpreviewprovider)
- [ArtifactCard](#artifactcard)
- [Message](#message)
- [MessageList](#messagelist)
- [MessageHeader](#messageheader)
- [MessageAnchorRail](#messageanchorrail)
- [MessageListSkeleton](#messagelistskeleton)
- [ReasoningBlock](#reasoningblock)
- [ToolCallCard](#toolcallcard)
- [Prompts](#prompts)
- [Sender](#sender)
- [SenderHeader](#senderheader)
- [Sender.Header](#senderheader-1)
- [SenderScaleContext](#senderscalecontext)
- [SenderScaledChangeContext](#senderscaledchangecontext)
- [useSenderScaleRequest](#usesenderscalerequest)
- [SenderScaleContext.Provider](#senderscalecontextprovider)
- [SenderScaleContext.Consumer](#senderscalecontextconsumer)
- [SenderScaledChangeContext.Provider](#senderscaledchangecontextprovider)
- [SenderScaledChangeContext.Consumer](#senderscaledchangecontextconsumer)
- [SessionList](#sessionlist)
- [Tooltip](#tooltip)
- [Menu](#menu)
- [MenuTrigger](#menutrigger)
- [MenuContent](#menucontent)
- [MenuItem](#menuitem)
- [MenuSeparator](#menuseparator)
- [Switch](#switch)
- [IconStack](#iconstack)
- [FileTypeIcon](#filetypeicon)
- [fileIconType](#fileicontype)
- [Badge](#badge)
- [Button](#button)
- [ButtonGroup](#buttongroup)
- [Card](#card)
- [Input](#input)
- [Textarea](#textarea)
- [PillButton](#pillbutton)
- [MenuSubContent](#menusubcontent)
- [MenuSubTrigger](#menusubtrigger)
- [MenuSub](#menusub)
- [MenuLabel](#menulabel)
- [ModelSelector](#modelselector)
- [CascadeMenu](#cascademenu)
- [CascadeMenuTrigger](#cascademenutrigger)
- [CascadeMenuContent](#cascademenucontent)
- [CascadeMenuItem](#cascademenuitem)
- [CascadeMenuSeparator](#cascademenuseparator)
- [CascadeMenuSub](#cascademenusub)
- [CascadeMenuSubTrigger](#cascademenusubtrigger)
- [CascadeMenuSubContent](#cascademenusubcontent)
- [Suggestion](#suggestion)
- [ToolApprovalCard](#toolapprovalcard)
- [ClarificationCard](#clarificationcard)
- [ToolApprovalGroup](#toolapprovalgroup)
- [PlazaCard](#plazacard)
- [CategoryTabs](#categorytabs)
- [MeterBar](#meterbar)
- [ActivityHeatmap](#activityheatmap)
- [SkillGlyph](#skillglyph)
- [McpGlyph](#mcpglyph)
- [ArchiveIcon](#archiveicon)
- [ArrowsDiagonalIcon](#arrowsdiagonalicon)
- [ArrowsDiagonalMinimize2Icon](#arrowsdiagonalminimize2icon)
- [BookIcon](#bookicon)
- [BrainIcon](#brainicon)
- [BrandBilibiliIcon](#brandbilibiliicon)
- [BrandGithubIcon](#brandgithubicon)
- [CircleCheckFilledIcon](#circlecheckfilledicon)
- [CircleCheckIcon](#circlecheckicon)
- [CircleXIcon](#circlexicon)
- [ClipboardIcon](#clipboardicon)
- [CodeIcon](#codeicon)
- [CopyIcon](#copyicon)
- [DownloadIcon](#downloadicon)
- [EditIcon](#editicon)
- [ExitFullscreenIcon](#exitfullscreenicon)
- [FileDescriptionIcon](#filedescriptionicon)
- [InfoIcon](#infoicon)
- [LayoutSidebarRightCollapseIcon](#layoutsidebarrightcollapseicon)
- [PackageIcon](#packageicon)
- [PaperclipIcon](#paperclipicon)
- [PinnedIcon](#pinnedicon)
- [PlayerPlayIcon](#playerplayicon)
- [PreviewIcon](#previewicon)
- [RefreshIcon](#refreshicon)
- [SearchIcon](#searchicon)
- [SettingsIcon](#settingsicon)
- [TextRecognitionIcon](#textrecognitionicon)
- [ToolIcon](#toolicon)
- [TrashIcon](#trashicon)
- [WorldIcon](#worldicon)
- [XIcon](#xicon)
- [相关类型](#相关类型)

## LoginFields

展示受控用户名、密码、显隐按钮和提交操作。

从 `@openagentpack/kit-chat-ui` 导入 `LoginFields`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/login/index.tsx`。
说明来自 `packages/chat-ui/src/components/login/README.md`。
[可编译示例](../examples/general.tsx)


```ts
export function LoginFields({ state, dual, t }: { t: Labels; state: Credentials; dual: boolean; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `t` | 是 | `Labels` |
| `state` | 是 | `Credentials` |
| `dual` | 是 | `boolean` |

<!-- source-sha256: 8c41a18fb72bb0eb3b3cf2f9d33faacca204b64a2427306b2b0536aac95f613d; doc-sha256: 9d88056d427a3f7e12f39d22af376ab85e07d3bfbc8d722351a1bd85c6945b30 -->

## LoginLayout

组合登录页的品牌区、语言切换和表单。

从 `@openagentpack/kit-chat-ui` 导入 `LoginLayout`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/login/index.tsx`。
说明来自 `packages/chat-ui/src/components/login/README.md`。
[可编译示例](../examples/general.tsx)


```ts
export function LoginLayout({ locked, language, children, t, }: { locked?: boolean; language: { label: string; ariaLabel: string; onClick: () => void; } | null; children: ReactNode; t: HeroText; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `locked` | 否 | `boolean \| undefined` |
| `language` | 是 | `{ label: string; ariaLabel: string; onClick: () => void; } \| null` |
| `children` | 是 | `ReactNode` |
| `t` | 是 | `HeroText` |

<!-- source-sha256: 8c41a18fb72bb0eb3b3cf2f9d33faacca204b64a2427306b2b0536aac95f613d; doc-sha256: 9d88056d427a3f7e12f39d22af376ab85e07d3bfbc8d722351a1bd85c6945b30 -->

## DeployPromoCard

展示可关闭的部署推广条，插画、文案和主按钮行为由调用方提供。

从 `@openagentpack/kit-chat-ui` 导入 `DeployPromoCard`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/deploy-promo/index.tsx`。
说明来自 `packages/chat-ui/src/components/deploy-promo/index.tsx`。
[可编译示例](../examples/general.tsx)

- 省略 onGithub 时隐藏 GitHub 按钮。通过 dismissedKey 隔离不同场景的关闭状态。

```ts
export function DeployPromoCard({ mascotSrc, title, description, actionLabel, onAction, onGithub, dismissedKey, ariaLabel, githubAriaLabel, closeAriaLabel, className, }: DeployPromoCardProps): JSX.Element | null;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `mascotSrc` | 是 | `string` |
| `title` | 是 | `string` |
| `description` | 是 | `string` |
| `actionLabel` | 是 | `string` |
| `onAction` | 是 | `() => void` |
| `onGithub` | 否 | `(() => void) \| undefined` |
| `dismissedKey` | 否 | `string \| undefined` |
| `ariaLabel` | 否 | `string \| undefined` |
| `githubAriaLabel` | 否 | `string \| undefined` |
| `closeAriaLabel` | 否 | `string \| undefined` |
| `className` | 否 | `string \| undefined` |

<!-- source-sha256: 706246ec4fab6430aaf1c0ab6bb85e014d53e30e576b874dc9e0bb47a12faa20; doc-sha256: 706246ec4fab6430aaf1c0ab6bb85e014d53e30e576b874dc9e0bb47a12faa20 -->

## Actions

组合回复操作、嵌套菜单、复制和受控反馈。

从 `@openagentpack/kit-chat-ui` 导入 `Actions`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/actions/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/actions.mdx`。
[可编译示例](../examples/content.tsx)

- 默认 items=[]、variant="borderless"。
- 先执行单项回调，再执行组的 onClick。

```ts
export function Actions({ items, onClick, children, variant, className, "aria-label": ariaLabel, strings: stringsOverride, }: ActionsProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `items` | 否 | `ActionsItem[] \| undefined` |
| `onClick` | 否 | `((info: ActionsClickInfo) => void) \| undefined` |
| `children` | 否 | `ReactNode` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `aria-label` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |

<!-- source-sha256: 2772ba0fdc3c053d0609e93b9f81710c334c232f2df4731de18b8ac97c9befd7; doc-sha256: 09fa3779efe27530a71efd6822ee60a4979ae5f94cb6d9e94fb10968b278b058 -->

## ActionsCopy

异步复制操作的独立导出。

从 `@openagentpack/kit-chat-ui` 导入 `ActionsCopy`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/actions/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/actions.mdx`。
[可编译示例](../examples/content.tsx)

- 与 Actions.Copy 是同一组件。
- 省略 onCopy 时使用浏览器剪贴板，复制失败会显示失败状态。
- 文本为空或正在复制时禁用按钮。

```ts
export function ActionsCopy({ text, onCopy, disabled, label, iconOnly, variant, className, strings: stringsOverride, }: ActionsCopyProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `text` | 是 | `string` |
| `onCopy` | 否 | `((text: string) => void \| Promise<void>) \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `label` | 否 | `string \| undefined` |
| `iconOnly` | 否 | `boolean \| undefined` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |

<!-- source-sha256: 2772ba0fdc3c053d0609e93b9f81710c334c232f2df4731de18b8ac97c9befd7; doc-sha256: 09fa3779efe27530a71efd6822ee60a4979ae5f94cb6d9e94fb10968b278b058 -->

## ActionsFeedback

受控的点赞和点踩操作的独立导出。

从 `@openagentpack/kit-chat-ui` 导入 `ActionsFeedback`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/actions/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/actions.mdx`。
[可编译示例](../examples/content.tsx)

- 与 Actions.Feedback 是同一组件。
- 必需的 value 为 default、like 或 dislike。再次选择当前项恢复 default。
- 反馈由调用方持久化。

```ts
export function ActionsFeedback({ value, onChange, disabled, variant, className, strings: stringsOverride, }: ActionsFeedbackProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `value` | 是 | `ActionsFeedbackValue` |
| `onChange` | 是 | `(value: ActionsFeedbackValue) => void` |
| `disabled` | 否 | `boolean \| undefined` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |

<!-- source-sha256: 2772ba0fdc3c053d0609e93b9f81710c334c232f2df4731de18b8ac97c9befd7; doc-sha256: 09fa3779efe27530a71efd6822ee60a4979ae5f94cb6d9e94fb10968b278b058 -->

## Actions.Copy

使用调用方提供的回调或浏览器剪贴板复制文本。

从 `@openagentpack/kit-chat-ui` 导入 `Actions`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/actions/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/actions.mdx`。
[可编译示例](../examples/content.tsx)

- 默认 disabled=false、variant="borderless"。
- onCopy 失败时须返回拒绝的 Promise。

```ts
// Actions.Copy 的类型
({ text, onCopy, disabled, label, iconOnly, variant, className, strings: stringsOverride, }: ActionsCopyProps) => JSX.Element
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `text` | 是 | `string` |
| `onCopy` | 否 | `((text: string) => void \| Promise<void>) \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `label` | 否 | `string \| undefined` |
| `iconOnly` | 否 | `boolean \| undefined` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |

<!-- source-sha256: 2772ba0fdc3c053d0609e93b9f81710c334c232f2df4731de18b8ac97c9befd7; doc-sha256: 09fa3779efe27530a71efd6822ee60a4979ae5f94cb6d9e94fb10968b278b058 -->

## Actions.Feedback

渲染互斥的受控正向和负向反馈。

从 `@openagentpack/kit-chat-ui` 导入 `Actions`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/actions/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/actions.mdx`。
[可编译示例](../examples/content.tsx)

- 默认 disabled=false、variant="borderless"。
- 后端写入由调用方负责。

```ts
// Actions.Feedback 的类型
({ value, onChange, disabled, variant, className, strings: stringsOverride, }: ActionsFeedbackProps) => JSX.Element
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `value` | 是 | `ActionsFeedbackValue` |
| `onChange` | 是 | `(value: ActionsFeedbackValue) => void` |
| `disabled` | 否 | `boolean \| undefined` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |

<!-- source-sha256: 2772ba0fdc3c053d0609e93b9f81710c334c232f2df4731de18b8ac97c9befd7; doc-sha256: 09fa3779efe27530a71efd6822ee60a4979ae5f94cb6d9e94fb10968b278b058 -->

## ActionsRegenerate

重新生成操作的独立导出。

从 `@openagentpack/kit-chat-ui` 导入 `ActionsRegenerate`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/actions/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/actions.mdx`。
[可编译示例](../examples/content.tsx)

- 与 Actions.Regenerate 是同一组件。
- 32×32 圆形图标按钮，并发控制与确认由调用方回调负责。

```ts
export function ActionsRegenerate({ onRegenerate, disabled, variant, className, strings: stringsOverride, }: ActionsRegenerateProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `onRegenerate` | 否 | `(() => void) \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |

<!-- source-sha256: 2772ba0fdc3c053d0609e93b9f81710c334c232f2df4731de18b8ac97c9befd7; doc-sha256: 09fa3779efe27530a71efd6822ee60a4979ae5f94cb6d9e94fb10968b278b058 -->

## Actions.Regenerate

渲染重新生成的圆形图标按钮。

从 `@openagentpack/kit-chat-ui` 导入 `Actions`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/actions/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/actions.mdx`。
[可编译示例](../examples/content.tsx)

- 默认 disabled=false、variant="borderless"。
- aria 文案来自词典键 regenerate。

```ts
// Actions.Regenerate 的类型
({ onRegenerate, disabled, variant, className, strings: stringsOverride, }: ActionsRegenerateProps) => JSX.Element
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `onRegenerate` | 否 | `(() => void) \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |

<!-- source-sha256: 2772ba0fdc3c053d0609e93b9f81710c334c232f2df4731de18b8ac97c9befd7; doc-sha256: 09fa3779efe27530a71efd6822ee60a4979ae5f94cb6d9e94fb10968b278b058 -->

## AttachmentFileCard

单个附件状态和移除卡片的独立导出。

从 `@openagentpack/kit-chat-ui` 导入 `AttachmentFileCard`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/attachments/index.tsx`。
说明来自 `apps/storybook/content/docs/components/express/attachments.mdx`。
[可编译示例](../examples/content.tsx)

- 与 Attachments.FileCard 是同一组件。
- 上传中或禁用时隐藏移除，缺少 percent 时显示不确定进度。

```ts
export function AttachmentFileCard({ item, onRemove, onRetry, disabled, exiting, className, strings: stringsOverride, }: AttachmentFileCardProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `item` | 是 | `AttachmentItem` |
| `onRemove` | 否 | `((item: AttachmentItem) => void) \| undefined` |
| `onRetry` | 否 | `(() => void) \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `exiting` | 否 | `boolean \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<AttachmentsStrings> \| undefined` |

<!-- source-sha256: ba1f3bc6d7731f240883a3495e065ba0a69fc4d13a808695ab19de2b709aa03f; doc-sha256: 01e7b1fabfd930ff0effa3af67eb0734e9a28310240ce55b7ccd014ad7044074 -->

## Attachments

选择、拖放及展示输入文件，上传状态由调用方管理。

从 `@openagentpack/kit-chat-ui` 导入 `Attachments`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/attachments/index.tsx`。
说明来自 `apps/storybook/content/docs/components/express/attachments.mdx`。
[可编译示例](../examples/attachment-sender.tsx)

- 默认 items=[]、multiple=true、disabled=false、overflow="wrap"。
- onPick 替换原生选择器，拖放仍需提供 onSelectFiles。
- maxCount 限制原生选择及拖放，粘贴文件时应用同样限制。
- 上传后还需显式将文件挂载到会话。

```ts
export function Attachments(props: AttachmentsProps & RefAttributes<AttachmentsRef>): ReactNode;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `items` | 否 | `AttachmentItem[] \| undefined` |
| `onSelectFiles` | 否 | `((files: File[]) => void) \| undefined` |
| `onPick` | 否 | `(() => void) \| undefined` |
| `onRemove` | 否 | `((item: AttachmentItem) => void) \| undefined` |
| `onRetry` | 否 | `(() => void) \| undefined` |
| `accept` | 否 | `string \| undefined` |
| `multiple` | 否 | `boolean \| undefined` |
| `maxCount` | 否 | `number \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `overflow` | 否 | `"wrap" \| "scrollX" \| "scrollY" \| undefined` |
| `placeholder` | 否 | `AttachmentsPlaceholder \| ((type: "inline" \| "drop") => AttachmentsPlaceholder) \| undefined` |
| `getDropContainer` | 否 | `(() => HTMLElement \| null \| undefined) \| undefined` |
| `className` | 否 | `string \| undefined` |
| `classNames` | 否 | `Partial<Record<AttachmentsSemantic, string>> \| undefined` |
| `strings` | 否 | `Partial<AttachmentsStrings> \| undefined` |

<!-- source-sha256: ba1f3bc6d7731f240883a3495e065ba0a69fc4d13a808695ab19de2b709aa03f; doc-sha256: 01e7b1fabfd930ff0effa3af67eb0734e9a28310240ce55b7ccd014ad7044074 -->

## Attachments.FileCard

展示单个 AttachmentItem，文件选择使用外部组件。

从 `@openagentpack/kit-chat-ui` 导入 `Attachments`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/attachments/index.tsx`。
说明来自 `apps/storybook/content/docs/components/express/attachments.mdx`。
[可编译示例](../examples/content.tsx)

- disabled 默认 false。
- onRemove 通知调用方更新本地列表，删除远端文件是独立操作。

```ts
// Attachments.FileCard 的类型
({ item, onRemove, onRetry, disabled, exiting, className, strings: stringsOverride, }: AttachmentFileCardProps) => JSX.Element
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `item` | 是 | `AttachmentItem` |
| `onRemove` | 否 | `((item: AttachmentItem) => void) \| undefined` |
| `onRetry` | 否 | `(() => void) \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `exiting` | 否 | `boolean \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<AttachmentsStrings> \| undefined` |

<!-- source-sha256: ba1f3bc6d7731f240883a3495e065ba0a69fc4d13a808695ab19de2b709aa03f; doc-sha256: 01e7b1fabfd930ff0effa3af67eb0734e9a28310240ce55b7ccd014ad7044074 -->

## Layout

组合会话导航、页头、限高聊天区和响应式 Agent 资源面板。

从 `@openagentpack/kit-chat-ui` 导入 `Layout`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/layout/index.tsx`。
说明来自 `apps/storybook/content/docs/components/layout/index.mdx`。
[可编译示例](../examples/layout.tsx)

- sidebar 接受内容或获得 closeSidebar、closeButton 的渲染回调。侧栏尺寸、边框和移动端显示由调用方配置。
- header 可接收移动端菜单开关。省略 header 时，mobileTitle 为移动端备用页头提供标题。
- aside 在桌面端展示右侧停靠面板，在移动端展示全屏弹窗。将 asideOpen 和 onAsideOpenChange 接到页头的资源开关。
- sidebarLabel 使用内置导航标签，fitViewport 默认 true。宿主自行管理视口尺寸时可关闭 fitViewport。
- 路由、身份、会话及待确认状态由调用方持有，通过 dialogs 插槽传入受控弹窗。
- 显式启用 workspace 主题，并提供高度有界的父容器。

```ts
export function Layout({ sidebar, header, mobileTitle, sidebarLabel, dialogs, aside, asideOpen, asideLabel, onAsideOpenChange, fitViewport, children, className, strings: stringsOverride, ...props }: LayoutProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `sidebar` | 否 | `ReactNode \| ((controls: LayoutSidebarControls) => ReactNode)` |
| `header` | 否 | `((menuToggle: ReactNode) => ReactNode) \| undefined` |
| `mobileTitle` | 否 | `ReactNode` |
| `sidebarLabel` | 否 | `string \| undefined` |
| `dialogs` | 否 | `ReactNode` |
| `aside` | 否 | `ReactNode \| ((controls: LayoutAsideControls) => ReactNode)` |
| `asideOpen` | 否 | `boolean \| undefined` |
| `asideLabel` | 否 | `string \| undefined` |
| `onAsideOpenChange` | 否 | `((open: boolean) => void) \| undefined` |
| `fitViewport` | 否 | `boolean \| undefined` |
| `children` | 是 | `ReactNode` |
| `strings` | 否 | `Partial<LayoutStrings> \| undefined` |

<!-- source-sha256: 47a5cdadc68f8affe99c23c93fa9ec3c99f0d4f4199147bc9e269ca7c3f969d9; doc-sha256: 1d40294aecf09d71714964e2d78ee626297ea742869ea0294f1630069f3c1086 -->

## AsidePanel

渲染资源面板的固定标题栏和可滚动内容区。

从 `@openagentpack/kit-chat-ui` 导入 `AsidePanel`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/aside-panel/index.tsx`。
说明来自 `packages/chat-ui/src/components/aside-panel/README.md`。
[可编译示例](../examples/aside-panels.tsx)

- 传入 title 和分区内容。通过 Layout 的 aside 插槽在移动端接入 closeButton。
- 需要跨面板开合保留折叠偏好时，由宿主提供 collapsedSections 和 onSectionToggle，各分区使用稳定的 sectionId。

```ts
export function AsidePanel({ title, closeButton, collapsedSections, onSectionToggle, children, className, ...props }: AsidePanelProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `ReactNode` |
| `closeButton` | 否 | `ReactNode` |
| `collapsedSections` | 否 | `ReadonlySet<string> \| undefined` |
| `onSectionToggle` | 否 | `((sectionId: string, open: boolean) => void) \| undefined` |
| `children` | 是 | `ReactNode` |

<!-- source-sha256: 73f2f2bb29fe72154f67880c8cd8dba088fe97abdef26cfb31901c8e494711c9; doc-sha256: afdca98306b334eb8265e119addbb960c2c19e37d9d83a76c853a64ed4b14123 -->

## AsidePanelSection

组合资源分区标题、数量和内容行，支持折叠。

从 `@openagentpack/kit-chat-ui` 导入 `AsidePanelSection`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/aside-panel/index.tsx`。
说明来自 `packages/chat-ui/src/components/aside-panel/README.md`。
[可编译示例](../examples/aside-panels.tsx)

- collapsible 开启折叠，defaultOpen 默认 true。divider 控制标题上方的分隔线。

```ts
export function AsidePanelSection({ title, count, divider, collapsible, defaultOpen, sectionId, indicator, scrollable, children, className, }: AsidePanelSectionProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `ReactNode` |
| `count` | 否 | `number \| undefined` |
| `divider` | 否 | `boolean \| undefined` |
| `collapsible` | 否 | `boolean \| undefined` |
| `defaultOpen` | 否 | `boolean \| undefined` |
| `sectionId` | 否 | `string \| undefined` |
| `indicator` | 否 | `boolean \| undefined` |
| `scrollable` | 否 | `boolean \| undefined` |
| `children` | 否 | `ReactNode` |
| `className` | 否 | `string \| undefined` |

<!-- source-sha256: 73f2f2bb29fe72154f67880c8cd8dba088fe97abdef26cfb31901c8e494711c9; doc-sha256: afdca98306b334eb8265e119addbb960c2c19e37d9d83a76c853a64ed4b14123 -->

## AsidePanelDivider

在资源分区之间渲染细实线分隔线。

从 `@openagentpack/kit-chat-ui` 导入 `AsidePanelDivider`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/aside-panel/index.tsx`。
说明来自 `packages/chat-ui/src/components/aside-panel/README.md`。
[可编译示例](../examples/aside-panels.tsx)


```ts
export function AsidePanelDivider(): JSX.Element;
```


<!-- source-sha256: 73f2f2bb29fe72154f67880c8cd8dba088fe97abdef26cfb31901c8e494711c9; doc-sha256: afdca98306b334eb8265e119addbb960c2c19e37d9d83a76c853a64ed4b14123 -->

## AsidePanelRow

渲染静态资源行，可用 interactive 增加悬停底色。

从 `@openagentpack/kit-chat-ui` 导入 `AsidePanelRow`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/aside-panel/index.tsx`。
说明来自 `packages/chat-ui/src/components/aside-panel/README.md`。
[可编译示例](../examples/aside-panels.tsx)


```ts
export function AsidePanelRow({ className, interactive, children, ...props }: HTMLAttributes<HTMLDivElement> & { interactive?: boolean; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `interactive` | 否 | `boolean \| undefined` |

<!-- source-sha256: 73f2f2bb29fe72154f67880c8cd8dba088fe97abdef26cfb31901c8e494711c9; doc-sha256: afdca98306b334eb8265e119addbb960c2c19e37d9d83a76c853a64ed4b14123 -->

## AsidePanelRowButton

渲染可通过鼠标或键盘触发的整行资源按钮。

从 `@openagentpack/kit-chat-ui` 导入 `AsidePanelRowButton`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/aside-panel/index.tsx`。
说明来自 `packages/chat-ui/src/components/aside-panel/README.md`。
[可编译示例](../examples/aside-panels.tsx)

- type 默认 button。打开资源等动作通过按钮回调交给调用方。

```ts
export function AsidePanelRowButton({ className, type, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>): JSX.Element;
```


<!-- source-sha256: 73f2f2bb29fe72154f67880c8cd8dba088fe97abdef26cfb31901c8e494711c9; doc-sha256: afdca98306b334eb8265e119addbb960c2c19e37d9d83a76c853a64ed4b14123 -->

## DesktopAside

为桌面资源面板提供停靠列和卡片容器。

从 `@openagentpack/kit-chat-ui` 导入 `DesktopAside`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/layout/index.tsx`。
说明来自 `packages/chat-ui/src/components/layout/README.md`。
[可编译示例](../examples/aside-panels.tsx)

- open 控制列宽。收起后内容保持挂载并隔离键盘焦点。

```ts
export function DesktopAside({ open, children }: { open: boolean; children: ReactNode; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `open` | 是 | `boolean` |
| `children` | 是 | `ReactNode` |

<!-- source-sha256: 47a5cdadc68f8affe99c23c93fa9ec3c99f0d4f4199147bc9e269ca7c3f969d9; doc-sha256: 1816d8f944b8271debb8f5ea90a40a68d3fbf5b6cb3431035fdea86c658ace9d -->

## AsideToggle

渲染桌面资源面板的开合按钮。

从 `@openagentpack/kit-chat-ui` 导入 `AsideToggle`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/layout/index.tsx`。
说明来自 `packages/chat-ui/src/components/layout/README.md`。
[可编译示例](../examples/aside-panels.tsx)

- 由调用方管理 open，并提供 onToggle、openLabel 和 closeLabel。

```ts
export function AsideToggle({ open, onToggle, openLabel, closeLabel, className }: AsideToggleProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `open` | 是 | `boolean` |
| `onToggle` | 是 | `() => void` |
| `openLabel` | 是 | `string` |
| `closeLabel` | 是 | `string` |
| `className` | 否 | `string \| undefined` |

<!-- source-sha256: 47a5cdadc68f8affe99c23c93fa9ec3c99f0d4f4199147bc9e269ca7c3f969d9; doc-sha256: 1816d8f944b8271debb8f5ea90a40a68d3fbf5b6cb3431035fdea86c658ace9d -->

## SidebarCollapseHandle

渲染侧栏右缘用于折叠和展开的把手。

从 `@openagentpack/kit-chat-ui` 导入 `SidebarCollapseHandle`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/sidebar-collapse-handle/index.tsx`。
说明来自 `packages/chat-ui/src/components/sidebar-collapse-handle/README.md`。
[可编译示例](../examples/aside-panels.tsx)

- 在与侧栏等宽的相对定位容器内挂载。collapsed 和侧栏宽度由调用方控制，hideOnMobile 默认 true。

```ts
export function SidebarCollapseHandle({ collapsed, onToggle, hideOnMobile, strings: stringsOverride, className, style, "data-testid": dataTestId, }: SidebarCollapseHandleProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `collapsed` | 是 | `boolean` |
| `onToggle` | 是 | `() => void` |
| `hideOnMobile` | 否 | `boolean \| undefined` |
| `strings` | 否 | `Partial<SidebarCollapseHandleStrings> \| undefined` |
| `className` | 否 | `string \| undefined` |
| `style` | 否 | `CSSProperties \| undefined` |
| `data-testid` | 否 | `string \| undefined` |

<!-- source-sha256: dc56b7c94db2121addd4a18e808d8cc32c630eeb58431162b56fa158562da32d; doc-sha256: 63829b0085bb0cd7121dda16b4e5afef322e5c74a6e22141b66feaa49a131e90 -->

## Chat

组合消息列表、内联子 Agent 卡片、默认 Sender 和主 Agent 审批。

从 `@openagentpack/kit-chat-ui` 导入 `Chat`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/chat/index.tsx`。
说明来自 `apps/storybook/content/docs/components/chat/index.mdx`。
[可编译示例](../examples/chat-runtime.tsx)

- 默认 variant=default、turnRunning=false、canSend=true。员工端布局需显式使用 workspace。
- 传入 useChat().multiAgent，以查找子 Agent、浏览只读历史、分页和重试，并保留主会话草稿。
- 子卡片在主消息流中原位展开。
- 传入 skills 启用行内技能标签，将 onSend(text, skills) 适配为 chat.send(text, { skills })。
- 主回合是否结束以主会话为准，审批也只属于主 Agent。无待审批项时传 null。
- 默认输入仅在发送成功且草稿仍未改变时清理。
- 自定义 sender 插槽自行接入发送、停止、生成中和提交禁用状态。
- workspace 用 renderDockAction 定制底部操作，scrollToApprovals 只定位。firstTurnNumber、historyHeader、historyCursor 与 renderMessageContent 透传列表。
- 更改 scrollKey 重置列表跟随状态，输入框保持挂载。
- composerDisabled 禁用默认输入框但仍允许停止，canSend 只限制提交。

```ts
export function Chat({ messages, processDisplay, toolWaits, variant, turnRunning, sending, canSend, composerDisabled, approvals, historyHeader, historyCursor, renderMessageContent, renderDockAction, onSend, onStop, onArtifactDownload, onArtifactOpen, onCopy, empty, scrollKey, sender, multiAgent, anchorRail, firstTurnNumber, virtualize, skills, mcpServers, renderMessageHeader, onRegenerate, messageFeedback, onFeedbackChange, endorsement, strings: stringsOverride, }: { messages: ChatMessage[]; processDisplay?: "detailed" | "compact"; toolWaits?: ToolWaits; variant?: "default" | "workspace"; turnRunning?: boolean; sending?: boolean; canSend?: boolean; composerDisabled?: boolean; approvals?: ReactNode; historyHeader?: ReactNode; historyCursor?: string | null; renderMessageContent?: (message: ChatMessage) => ReactNode; renderDockAction?: (state: { atBottom: boolean; scrollToBottom: () => void; scrollToApprovals: () => void; }) => ReactNode; multiAgent?: ChatMultiAgent; onSend?: (text: string, skills?: string[]) => void | Promise<void>; onStop?: () => void | Promise<void>; onArtifactDownload?: (fileId: string) => void; onArtifactOpen?: (fileId: string, contentType?: string) => void; onCopy?: (text: string) => void | Promise<void>; empty?: ReactNode; scrollKey?: string | null; sender?: ReactNode; skills?: SenderSkill[]; mcpServers?: SenderMcpServer[]; renderMessageHeader?: (message: ChatMessage) => ReactNode; onRegenerate?: (message: ChatMessage) => void; messageFeedback?: (message: ChatMessage) => ActionsFeedbackValue; onFeedbackChange?: (message: ChatMessage, value: ActionsFeedbackValue) => void; endorsement?: ReactNode; strings?: Partial<ChatStrings>; anchorRail?: boolean; firstTurnNumber?: number; virtualize?: boolean; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `messages` | 是 | `ChatMessage[]` |
| `processDisplay` | 否 | `"detailed" \| "compact" \| undefined` |
| `toolWaits` | 否 | `ToolWaits \| undefined` |
| `variant` | 否 | `"default" \| "workspace" \| undefined` |
| `turnRunning` | 否 | `boolean \| undefined` |
| `sending` | 否 | `boolean \| undefined` |
| `canSend` | 否 | `boolean \| undefined` |
| `composerDisabled` | 否 | `boolean \| undefined` |
| `approvals` | 否 | `ReactNode` |
| `historyHeader` | 否 | `ReactNode` |
| `historyCursor` | 否 | `string \| null \| undefined` |
| `renderMessageContent` | 否 | `((message: ChatMessage) => ReactNode) \| undefined` |
| `renderDockAction` | 否 | `((state: { atBottom: boolean; scrollToBottom: () => void; scrollToApprovals: () => void; }) => ReactNode) \| undefined` |
| `multiAgent` | 否 | `ChatMultiAgent \| undefined` |
| `onSend` | 否 | `((text: string, skills?: string[]) => void \| Promise<void>) \| undefined` |
| `onStop` | 否 | `(() => void \| Promise<void>) \| undefined` |
| `onArtifactDownload` | 否 | `((fileId: string) => void) \| undefined` |
| `onArtifactOpen` | 否 | `((fileId: string, contentType?: string) => void) \| undefined` |
| `onCopy` | 否 | `((text: string) => void \| Promise<void>) \| undefined` |
| `empty` | 否 | `ReactNode` |
| `scrollKey` | 否 | `string \| null \| undefined` |
| `sender` | 否 | `ReactNode` |
| `skills` | 否 | `SenderSkill[] \| undefined` |
| `mcpServers` | 否 | `SenderMcpServer[] \| undefined` |
| `renderMessageHeader` | 否 | `((message: ChatMessage) => ReactNode) \| undefined` |
| `onRegenerate` | 否 | `((message: ChatMessage) => void) \| undefined` |
| `messageFeedback` | 否 | `((message: ChatMessage) => ActionsFeedbackValue) \| undefined` |
| `onFeedbackChange` | 否 | `((message: ChatMessage, value: ActionsFeedbackValue) => void) \| undefined` |
| `endorsement` | 否 | `ReactNode` |
| `strings` | 否 | `Partial<ChatStrings> \| undefined` |
| `anchorRail` | 否 | `boolean \| undefined` |
| `firstTurnNumber` | 否 | `number \| undefined` |
| `virtualize` | 否 | `boolean \| undefined` |

<!-- source-sha256: 9bf4e83d98150d5d1baf1164c5c90f5c1a18a9d2e8230b71f426af9f448501f9; doc-sha256: d37e449a7be7a1d229a0150d29e49d1f132848c4cddc9633f455567cbacfad3b -->

## AgentHeader

显示所选 Agent 和由应用控制的操作区。

从 `@openagentpack/kit-chat-ui` 导入 `AgentHeader`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/agent-header/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/agent-header.mdx`。
[可编译示例](../examples/general.tsx)

- actions 替换默认的新建会话按钮，actions=null 隐藏操作区。
- 创建会话由调用方负责。
- 非空 agents 列表和 onPickAgent 启用受控标题选择器。
- 图标支持图片 URL、相对路径和 Emoji 等文本。

```ts
export function AgentHeader({ agent, agents, onPickAgent, leading, compact, actions, onNewSession, strings: stringsOverride, }: AgentHeaderProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `agent` | 是 | `{ slug: string; display_name: string; suggested_prompts: string[]; capabilities: { streaming: boolean; fileUpload: boolean; artifacts: boolean; threads: boolean; reasoning: boolean; }; category: "data" \| "general" \| "writing" \| "coding" \| "other"; featured: boolean; permission?: "read" \| "use" \| undefined; description?: string \| undefined; icon?: string \| undefined; opening_remarks?: string \| undefined; theme?: { accent?: string \| undefined; iconBackground?: string \| undefined; } \| undefined; } \| null` |
| `agents` | 否 | `{ slug: string; display_name: string; suggested_prompts: string[]; capabilities: { streaming: boolean; fileUpload: boolean; artifacts: boolean; threads: boolean; reasoning: boolean; }; category: "data" \| "general" \| "writing" \| "coding" \| "other"; featured: boolean; permission?: "read" \| "use" \| undefined; description?: string \| undefined; icon?: string \| undefined; opening_remarks?: string \| undefined; theme?: { accent?: string \| undefined; iconBackground?: string \| undefined; } \| undefined; }[] \| undefined` |
| `onPickAgent` | 否 | `((slug: string) => void) \| undefined` |
| `leading` | 否 | `ReactNode` |
| `compact` | 否 | `boolean \| undefined` |
| `actions` | 否 | `ReactNode` |
| `onNewSession` | 否 | `(() => void) \| undefined` |
| `strings` | 否 | `Partial<AgentHeaderStrings> \| undefined` |

<!-- source-sha256: f2cdeb8f46fa6e0b5f480acf9f169c032d8f635b9dbc2722e32c4635ba9f15d1; doc-sha256: eeba17b1fd6a1c5d4f3b72aa737b0c950b6f8961539537c5b5b4e40e9ee69947 -->

## isIconImageSource

自定义 Agent 图标布局可复用统一的图标判断规则。

从 `@openagentpack/kit-chat-ui` 导入 `isIconImageSource`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/agent-header/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/agent-header.mdx`。
[可编译示例](../examples/agent-icon.tsx)

- 仅当值以 http:、https:、data:、/ 或 ./ 开头时返回 true。
- 值缺失或为 Emoji 等文本时返回 false，由调用方展示文本或备用内容。
- 这是纯判断函数，仅检查字符串前缀，图片是否可用由调用方处理。

```ts
export function isIconImageSource(icon: string | undefined): boolean;
```


<!-- source-sha256: f2cdeb8f46fa6e0b5f480acf9f169c032d8f635b9dbc2722e32c4635ba9f15d1; doc-sha256: eeba17b1fd6a1c5d4f3b72aa737b0c950b6f8961539537c5b5b4e40e9ee69947 -->

## KitLocaleProvider

为整棵 chat-ui 子树设定界面语言，未包裹时回落 zh-CN。

从 `@openagentpack/kit-chat-ui` 导入 `KitLocaleProvider`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/kit-i18n/index.ts`。
说明来自 `apps/storybook/content/docs/components/general/i18n.mdx`。
[可编译示例](../examples/locale-provider.tsx)

- locale 仅支持内置词典的 zh-CN 与 en；第三种语言通过组件 strings 覆盖传入自研词典。
- 只影响组件内置文案，不翻译会话内容或调用方数据。

```ts
export function KitLocaleProvider({ locale, children }: { locale: KitLocale; children: ReactNode; }): FunctionComponentElement<ProviderProps<KitLocale>>;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `locale` | 是 | `KitLocale` |
| `children` | 是 | `ReactNode` |

<!-- source-sha256: 393bf2f5472e3109364ad9c9b117b7a48fc355878e68924cbc5936fd764abf41; doc-sha256: 709ef9f4fae7b56c7a94cf4d75c9c71a1f6c3f4c7839e1dd75d73ceea5783189 -->

## useKitLocale

读取当前 chat-ui 子树的语言。

从 `@openagentpack/kit-chat-ui` 导入 `useKitLocale`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/kit-i18n/index.ts`。
说明来自 `apps/storybook/content/docs/components/general/i18n.mdx`。
[可编译示例](../examples/custom-strings.tsx)

- 返回最近 KitLocaleProvider 的值；缺省 zh-CN。

```ts
export function useKitLocale(): KitLocale;
```


<!-- source-sha256: 393bf2f5472e3109364ad9c9b117b7a48fc355878e68924cbc5936fd764abf41; doc-sha256: 709ef9f4fae7b56c7a94cf4d75c9c71a1f6c3f4c7839e1dd75d73ceea5783189 -->

## resolveStrings

纯合并：按 locale 取词典并叠加调用方 strings 覆盖。

从 `@openagentpack/kit-chat-ui` 导入 `resolveStrings`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/kit-i18n/index.ts`。
说明来自 `apps/storybook/content/docs/components/general/i18n.mdx`。
[可编译示例](../examples/custom-strings.tsx)

- 无 DOM 依赖，可直接单测；组件内部取词优先用 useKitStrings。

```ts
export function resolveStrings<T extends object>(table: KitStringTable<T>, locale: KitLocale, overrides?: Partial<T>): T;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `zh-CN` | 是 | `T` |
| `en` | 是 | `T` |

<!-- source-sha256: 393bf2f5472e3109364ad9c9b117b7a48fc355878e68924cbc5936fd764abf41; doc-sha256: 709ef9f4fae7b56c7a94cf4d75c9c71a1f6c3f4c7839e1dd75d73ceea5783189 -->

## useKitStrings

组件内取当前语言的基础词典。

从 `@openagentpack/kit-chat-ui` 导入 `useKitStrings`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/kit-i18n/index.ts`。
说明来自 `apps/storybook/content/docs/components/general/i18n.mdx`。
[可编译示例](../examples/custom-strings.tsx)

- 词典须以 zh-CN 为唯一事实来源，en 键对齐由 pnpm check:i18n 守护。

```ts
export function useKitStrings<T extends object>(table: KitStringTable<T>): T;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `zh-CN` | 是 | `T` |
| `en` | 是 | `T` |

<!-- source-sha256: 393bf2f5472e3109364ad9c9b117b7a48fc355878e68924cbc5936fd764abf41; doc-sha256: 709ef9f4fae7b56c7a94cf4d75c9c71a1f6c3f4c7839e1dd75d73ceea5783189 -->

## formatKitStrings

把词典字符串里的 {{name}} 占位替换为实际值。

从 `@openagentpack/kit-chat-ui` 导入 `formatKitStrings`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/kit-i18n/index.ts`。
说明来自 `apps/storybook/content/docs/components/general/i18n.mdx`。
[可编译示例](../examples/custom-strings.tsx)

- 词典叶子保持纯字符串，简单插值在渲染时完成；复杂复数形态留给调用方词条。

```ts
export function formatKitStrings(template: string, values: Record<string, string | number>): string;
```


<!-- source-sha256: 393bf2f5472e3109364ad9c9b117b7a48fc355878e68924cbc5936fd764abf41; doc-sha256: 709ef9f4fae7b56c7a94cf4d75c9c71a1f6c3f4c7839e1dd75d73ceea5783189 -->

## withIdentifierBreaks

为长标识符和路径添加可选换行点，保留可复制和检索的原文。

从 `@openagentpack/kit-chat-ui` 导入 `withIdentifierBreaks`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/kit-i18n/index.ts`。
说明来自 `apps/storybook/content/docs/components/general/i18n.mdx`。
[可编译示例](../examples/custom-strings.tsx)

- 将返回值作为子节点渲染，浏览器可在分隔符后的 wbr 处换行。传给接口和无障碍标签的值仍使用原字符串。
- 外层配合 overflow-wrap: anywhere，单段过长时也能在窄屏内换行。

```ts
export function withIdentifierBreaks(text: string): string | ReactNode[];
```


<!-- source-sha256: 393bf2f5472e3109364ad9c9b117b7a48fc355878e68924cbc5936fd764abf41; doc-sha256: 709ef9f4fae7b56c7a94cf4d75c9c71a1f6c3f4c7839e1dd75d73ceea5783189 -->

## KitPortalProvider

把组件弹层挂到指定容器，让无 preflight 的宿主 reset 覆盖弹层落点。

从 `@openagentpack/kit-chat-ui` 导入 `KitPortalProvider`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/kit-portal/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/portal-provider.mdx`。
[可编译示例](../examples/portal-provider.tsx)

- 包在作用域根外层，Menu、Tooltip、SessionSearchDialog 等弹层挂到该容器；未包裹时回落 body。
- container 传 null（容器未就绪）时弹层回落 body，不静默丢失。
- Provider 只改变弹层落点；reset 的内容与作用域仍由宿主自备，组件库不携带 preflight。

```ts
export function KitPortalProvider({ container, children }: { container: HTMLElement | null; children: ReactNode; }): FunctionComponentElement<ProviderProps<HTMLElement | null | undefined>>;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `container` | 是 | `HTMLElement \| null` |
| `children` | 是 | `ReactNode` |

<!-- source-sha256: 0198a8cc35889414cdd4ffa48a424fb9819ab9650296ce4fcd943d1988555a8d; doc-sha256: 3bd67c901d3924a49fd1646a0ab96cd134ed30c857de6067dba1511e904e34be -->

## useKitPortalContainer

读取最近 KitPortalProvider 的容器，供自建弹层对齐同一落点。

从 `@openagentpack/kit-chat-ui` 导入 `useKitPortalContainer`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/kit-portal/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/portal-provider.mdx`。
[可编译示例](../examples/portal-container.tsx)

- 未包裹时返回 null，等价于挂 body 的默认行为。

```ts
export function useKitPortalContainer(): HTMLElement | null | undefined;
```


<!-- source-sha256: 0198a8cc35889414cdd4ffa48a424fb9819ab9650296ce4fcd943d1988555a8d; doc-sha256: 3bd67c901d3924a49fd1646a0ab96cd134ed30c857de6067dba1511e904e34be -->

## ConfirmDialog

展示显式确认和取消选项。

从 `@openagentpack/kit-chat-ui` 导入 `ConfirmDialog`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/confirm-dialog/index.tsx`。
说明来自 `packages/chat-ui/src/components/confirm-dialog/README.md`。
[可编译示例](../examples/general.tsx)

- danger 默认 true，由调用方按条件挂载。
- Radix AlertDialog 管理焦点限制和恢复。busy 禁用确认、取消以及 Escape。
- 调用方负责计划、本次确认令牌、请求状态及成功后的关闭。

```ts
export function ConfirmDialog({ title, body, confirmLabel, cancelLabel, danger, busy, onConfirm, onCancel, strings: stringsOverride, }: { title: string; body: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onCancel: () => void; strings?: Partial<ConfirmDialogStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `string` |
| `body` | 是 | `string` |
| `confirmLabel` | 否 | `string \| undefined` |
| `cancelLabel` | 否 | `string \| undefined` |
| `danger` | 否 | `boolean \| undefined` |
| `busy` | 否 | `boolean \| undefined` |
| `onConfirm` | 是 | `() => void` |
| `onCancel` | 是 | `() => void` |
| `strings` | 否 | `Partial<ConfirmDialogStrings> \| undefined` |

<!-- source-sha256: 81418139800d48ee01b1b3bfa694f411c7f459c9a1102d3c60edb74e46f5e2ec; doc-sha256: 6ffeceeff3e5fe1159ba5bad8261c2ee7530183ee5eb57c69ba1bcc699ecb8c6 -->

## PromptDialog

展示单输入确认弹窗，用于重命名等改值操作。

从 `@openagentpack/kit-chat-ui` 导入 `PromptDialog`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/prompt-dialog/index.tsx`。
说明来自 `packages/chat-ui/src/components/prompt-dialog/README.md`。
[可编译示例](../examples/general.tsx)

- 挂载即聚焦并全选预填值；空值或同值视为未变更，确认不可用。
- Radix Dialog 管理焦点限制和恢复。busy 禁用确认、取消以及 Escape。
- 破坏性确认走 ConfirmDialog，本组件只承载文本输入。

```ts
export function PromptDialog({ title, initialValue, placeholder, busy, onConfirm, onCancel, strings: stringsOverride, }: PromptDialogProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `string` |
| `initialValue` | 否 | `string \| undefined` |
| `placeholder` | 否 | `string \| undefined` |
| `busy` | 否 | `boolean \| undefined` |
| `onConfirm` | 是 | `(value: string) => void` |
| `onCancel` | 是 | `() => void` |
| `strings` | 否 | `Partial<PromptDialogStrings> \| undefined` |

<!-- source-sha256: fbc4f8f29fa922e971800e864aa1e8cde72efeaec6404af9f421f778ebaac998; doc-sha256: 7fb190403c6bc25432cd483f97a3a96e947e477d9798f3f83a66bcb48f4582c7 -->

## MessageViewport

渲染 message.success 和 message.error 产生的轻提示。

从 `@openagentpack/kit-chat-ui` 导入 `MessageViewport`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/message-tip/index.tsx`。
说明来自 `packages/chat-ui/src/components/message-tip/README.md`。
[可编译示例](../examples/general.tsx)

- 应用可显式挂载一次视口，也可由首次调用 message.success 或 message.error 自动挂载。
- 轻提示的 duration 默认 3000 毫秒，传 0 会保持显示，直到手动关闭。

```ts
export function MessageViewport(): JSX.Element | null;
```


<!-- source-sha256: 4bad2470a84bfb54a5ed4504422e435bdf61d7acb061676fa2dee79dd187846b; doc-sha256: aaeb46c4f5b8c9b392ae4fe3de027ee78800ef5eb04fd4ce8ac30363c5418034 -->

## NotificationViewport

在右上角堆叠展示受控的错误通知卡。

从 `@openagentpack/kit-chat-ui` 导入 `NotificationViewport`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/notification/index.tsx`。
说明来自 `packages/chat-ui/src/components/notification/README.md`。
[可编译示例](../examples/general.tsx)

- 传入 notifications 和 onDismiss，通知文案及展示时机由调用方决定。
- Portal 落点跟随 KitPortalProvider，缺省挂到 body。

```ts
export function NotificationViewport({ notifications, onDismiss, strings: stringsOverride, }: { notifications: NotificationItem[]; onDismiss: (id: string) => void; strings?: Partial<NotificationStrings>; }): ReactPortal | null;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `notifications` | 是 | `NotificationItem[]` |
| `onDismiss` | 是 | `(id: string) => void` |
| `strings` | 否 | `Partial<NotificationStrings> \| undefined` |

<!-- source-sha256: 07a25266b4d0e30f5918fdecb324110c4d6875709429ff55f5ef80895f8f7376; doc-sha256: a4e4109f08004df4aecd11d1518a7c0e1a6f3b2179fbfdd184cddba3a40dd8c3 -->

## useNotifications

管理通知追加、自动到期和手动移除，为 NotificationViewport 提供状态。

从 `@openagentpack/kit-chat-ui` 导入 `useNotifications`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/notification/use-notifications.ts`。
说明来自 `packages/chat-ui/src/components/notification/README.md`。
[可编译示例](../examples/general.tsx)

- push 返回通知 id，duration 默认 5000 毫秒，传 0 会保持显示。
- 每个 Hook 实例独立持有通知状态，dismiss 按 id 移除通知。

```ts
export function useNotifications(): { notifications: NotificationItem[]; push: (input: NotificationInput) => string; dismiss: (id: string) => void; };
```


<!-- source-sha256: fa46339e3dee62ccbd15c424b8784797e55e28f507120545627bc8733be34730; doc-sha256: a4e4109f08004df4aecd11d1518a7c0e1a6f3b2179fbfdd184cddba3a40dd8c3 -->

## EmptyState

显示带标题和可选提示的空态。

从 `@openagentpack/kit-chat-ui` 导入 `EmptyState`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/empty-state/index.tsx`。
说明来自 `packages/chat-ui/src/components/empty-state/README.md`。
[可编译示例](../examples/general.tsx)


```ts
export function EmptyState({ icon, title, hint, loading, classNames, }: { icon?: ReactNode; title: string; hint?: string; loading?: boolean; classNames?: { title?: string; }; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `icon` | 否 | `ReactNode` |
| `title` | 是 | `string` |
| `hint` | 否 | `string \| undefined` |
| `loading` | 否 | `boolean \| undefined` |
| `classNames` | 否 | `{ title?: string; } \| undefined` |

<!-- source-sha256: d9db90ce9cdcfddb97c0ba7546707462220461d7680421e411c0fc76c06185c5; doc-sha256: 1cf941f7b1a6c29774de413702c3169fd81b36b09b64e52acbb9dde4b2ee7716 -->

## ErrorState

展示可访问的错误消息及可选重试操作。

从 `@openagentpack/kit-chat-ui` 导入 `ErrorState`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/error-state/index.tsx`。
说明来自 `packages/chat-ui/src/components/error-state/README.md`。
[可编译示例](../examples/general.tsx)

- hideHeading 可隐藏默认标题，保留图标和正文。
- 空间有限的列表可传入 summary，用一行提示和独立重试入口代替错误卡片，点击摘要可查看完整原因。
- 提供 onRetry 时才显示重试按钮，由调用方定义重试行为。

```ts
export function ErrorState({ message, summary, hideHeading, onRetry, strings: stringsOverride, }: { message: string; summary?: string; hideHeading?: boolean; onRetry?: () => void; strings?: Partial<ErrorStateStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `message` | 是 | `string` |
| `summary` | 否 | `string \| undefined` |
| `hideHeading` | 否 | `boolean \| undefined` |
| `onRetry` | 否 | `(() => void) \| undefined` |
| `strings` | 否 | `Partial<ErrorStateStrings> \| undefined` |

<!-- source-sha256: fe3fd0849d089c25aa0fea4a7aa861295a60dadc0c0467bb147e8664a3bb2230; doc-sha256: 319a9b3237c4a8d06e8fe1c3ababdb96d1f1622a0c4d1dc88fc1d453d29f3710 -->

## SessionSidebar

展示会话目录，包含 Agent 分组按需分页、最近会话、搜索及调用方提供的选择与行操作。

从 `@openagentpack/kit-chat-ui` 导入 `SessionSidebar`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/session-sidebar/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/session-sidebar.mdx`。
[可编译示例](../examples/general.tsx)

- 侧栏外框、品牌页头、新建会话、导航及账号区域由调用方组合。
- 分组与最近会话各有分页状态。展开分组触发 onLoad，onRetry 和 onLoadMore 分别处理重试与加载更多。
- onSelect 返回被点击的会话摘要及区域，导航可直接读取 agent_slug。activeSection 指定高亮区域，activeGroupId 自动展开当前会话分组，其他分组保留原状。
- 行内重命名通过 editing {id, section} 按区域控制。menu 渲染回调接收 (session, section)，编辑只作用于对应区域。
- 折叠后卸载列表，调用方保留分页缓存。最近会话隐藏已在展开分组中显示的重复项，保留本区选中或编辑的行。
- 归档和删除回调须经过应用确认。

```ts
export function SessionSidebar({ groups, recent, loading, error, onReload, activeId, activeSection, activeStatus, activeGroupId, onSelect, onNewChat, menu, editing, onEdited, onEditEnd, actionError, onDismissError, searchInput, onSearchInput, onOpenSearch, search, agentName, className, strings: stringsOverride, }: SessionSidebarProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `groups` | 是 | `SessionSidebarGroup[]` |
| `recent` | 是 | `SessionSidebarPage` |
| `loading` | 否 | `boolean \| undefined` |
| `error` | 否 | `string \| null \| undefined` |
| `onReload` | 否 | `(() => void) \| undefined` |
| `activeId` | 是 | `string \| null` |
| `activeSection` | 否 | `SessionSidebarSection \| undefined` |
| `activeStatus` | 否 | `SessionSidebarActiveStatus \| undefined` |
| `activeGroupId` | 否 | `string \| null \| undefined` |
| `onSelect` | 是 | `(session: SessionSummary, section: SessionSidebarSection) => void` |
| `onNewChat` | 否 | `((groupId: string) => void) \| undefined` |
| `menu` | 否 | `((session: SessionSummary, section: SessionSidebarSection) => ReactNode) \| undefined` |
| `editing` | 否 | `SessionSidebarEditing \| null \| undefined` |
| `onEdited` | 否 | `((id: string, title: string) => void) \| undefined` |
| `onEditEnd` | 否 | `((id: string) => void) \| undefined` |
| `actionError` | 否 | `string \| null \| undefined` |
| `onDismissError` | 否 | `(() => void) \| undefined` |
| `searchInput` | 否 | `string \| undefined` |
| `onSearchInput` | 否 | `((value: string) => void) \| undefined` |
| `onOpenSearch` | 否 | `(() => void) \| undefined` |
| `search` | 否 | `SessionSidebarPage \| undefined` |
| `agentName` | 否 | `((slug: string) => string) \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<SessionSidebarStrings> \| undefined` |

<!-- source-sha256: d828d912194c67e6ae3ba5408c600d18ce8cf3cf2336f0190c2fca968d510327; doc-sha256: afb6fc27898dc12179af6a905e02032c4282f884fccab0bb4b77957547d1c6d2 -->

## SessionSearchDialog

展示全量会话检索弹窗：遮罩弹卡、检索框、键盘选择与结果行，检索节奏由调用方注入。

从 `@openagentpack/kit-chat-ui` 导入 `SessionSearchDialog`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/session-search/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/session-search.mdx`。
[可编译示例](../examples/general.tsx)

- 侧栏搜索框传 onOpenSearch 后变触发按钮，点击打开本弹窗；行内检索视图仍保留。
- query 与 items 由调用方接防抖后的后端检索。确认选择时回传选中项并请求关闭弹窗。
- 键盘走 combobox/listbox 约定：↑↓ 移动、Enter 打开，焦点常驻输入框经 aria-activedescendant 标注，悬停即选中。
- 关闭后由调用方清空查询词，下次打开回到初始状态。无结果可传 emptyContent，Vue 对应 empty 插槽。

```ts
export function SessionSearchDialog({ open, onOpenChange, query, onQueryChange, items, loading, loadingMore, hasMore, error, onRetry, onLoadMore, onSelect, emptyContent, strings: stringsOverride, }: SessionSearchDialogProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `open` | 是 | `boolean` |
| `onOpenChange` | 是 | `(open: boolean) => void` |
| `query` | 是 | `string` |
| `onQueryChange` | 是 | `(value: string) => void` |
| `items` | 是 | `SessionSearchItem[]` |
| `loading` | 否 | `boolean \| undefined` |
| `loadingMore` | 否 | `boolean \| undefined` |
| `hasMore` | 否 | `boolean \| undefined` |
| `error` | 否 | `string \| null \| undefined` |
| `onRetry` | 否 | `(() => void) \| undefined` |
| `onLoadMore` | 否 | `(() => void) \| undefined` |
| `onSelect` | 是 | `(item: SessionSearchItem) => void` |
| `emptyContent` | 否 | `ReactNode` |
| `strings` | 否 | `Partial<SessionSearchStrings> \| undefined` |

<!-- source-sha256: cd9420e1a62adda24ed1a9235bd837a2de4a257590a41cbfe8ce68fc6ef67411; doc-sha256: afaf8b991bfed484950927e8128b12c854ccd9a1df0883978fd5a7d7e77f140a -->

## StatusIndicator

分别显示传输连接与执行阶段。

从 `@openagentpack/kit-chat-ui` 导入 `StatusIndicator`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/status-indicator/index.tsx`。
说明来自 `packages/chat-ui/src/components/status-indicator/README.md`。
[可编译示例](../examples/general.tsx)

- 兼容用的必填 Props 为 connected 和 turnRunning。
- 新接入同时传入 phase、connection，并将 streamError 传给 error。

```ts
export function StatusIndicator({ connected, turnRunning, phase, connection, error, variant, strings: stringsOverride, }: { connected: boolean; turnRunning: boolean; phase?: "idle" | "running" | "requires_action" | "stopping" | "failed" | "interrupted"; connection?: ConnectionState; error?: { code: string; message: string; } | null; variant?: "default" | "badge"; strings?: Partial<StatusIndicatorStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `connected` | 是 | `boolean` |
| `turnRunning` | 是 | `boolean` |
| `phase` | 否 | `"requires_action" \| "idle" \| "failed" \| "interrupted" \| "running" \| "stopping" \| undefined` |
| `connection` | 否 | `ConnectionState \| undefined` |
| `error` | 否 | `{ code: string; message: string; } \| null \| undefined` |
| `variant` | 否 | `"default" \| "badge" \| undefined` |
| `strings` | 否 | `Partial<StatusIndicatorStrings> \| undefined` |

<!-- source-sha256: 85f99c827266d9771c957f57f258edd9a234bb550c6fa6f5ae3fa0b9330f749c; doc-sha256: 195a29f2d135f23820d73275616ed66c309d35ef0b559aa2bf62bf41c324dc30 -->

## SubAgentPanel

在资源侧栏中按显示名对会话子 Agent 去重。展开对应名称后展示派发记录，点击任务行在弹窗中打开事件时间线。

从 `@openagentpack/kit-chat-ui` 导入 `SubAgentPanel`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/process/sub-agent-panel/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/sub-agent-panel.mdx`。
[可编译示例](../examples/general.tsx)

- 传入 useChat 的 multiAgent 快照。存在子 Agent 线程时才渲染。
- 弹窗加载子线程自己的事件历史，独立于主消息流的分页。

```ts
export function SubAgentPanel({ multiAgent, className, strings: stringsOverride, }: { multiAgent?: ChatMultiAgent; className?: string; strings?: Partial<SubAgentPanelStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `multiAgent` | 否 | `ChatMultiAgent \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<SubAgentPanelStrings> \| undefined` |

<!-- source-sha256: a2274df7fa53cf8e640002109f95474d8f8e11e78f957affd85463ce61a4afa6; doc-sha256: 1ee2c85f106f79e267a52deb4dc23487216894d08e0c99ae63132dbf6762ae1c -->

## ThreadPanel

展示投影后的子线程消息，共用复制和下载回调。

从 `@openagentpack/kit-chat-ui` 导入 `ThreadPanel`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/thread-panel/index.tsx`。
说明来自 `packages/chat-ui/src/components/thread-panel/README.md`。
[可编译示例](../examples/general.tsx)

- threads 为空时不渲染。
- 该组件兼容已有消息投影，新会话页可将 multiAgent 传给 Chat。
- 线程发现、历史加载和分页由调用方承担。主回合是否结束以主会话为准。

```ts
export function ThreadPanel({ threads, onArtifactDownload, onCopy, strings: stringsOverride, }: { threads: Record<string, ChatMessage[]>; onArtifactDownload?: (fileId: string) => void; onCopy?: (text: string) => void | Promise<void>; strings?: Partial<ThreadPanelStrings>; }): JSX.Element | null;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `threads` | 是 | `Record<string, ChatMessage[]>` |
| `onArtifactDownload` | 否 | `((fileId: string) => void) \| undefined` |
| `onCopy` | 否 | `((text: string) => void \| Promise<void>) \| undefined` |
| `strings` | 否 | `Partial<ThreadPanelStrings> \| undefined` |

<!-- source-sha256: e7b9f31266f6f6065b4fbf007f50ee028a20022213c2cdf25acc3e079fe2c418; doc-sha256: 2e849505e17287a6a23f965ba61c341c71232039b845aad7da0f01280519b9c3 -->

## CodeHighlighter

展示高亮代码，可选行号与复制。

从 `@openagentpack/kit-chat-ui` 导入 `CodeHighlighter`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/code-highlighter/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/code-highlighter.mdx`。
[可编译示例](../examples/content.tsx)

- 默认 copyable=true、showLineNumbers=false，语言缺失时按文本展示。
- 语言不受支持或输入超过 50,000 字符时展示完整纯文本。
- header=false 隐藏头部和其中的复制操作。

```ts
export function CodeHighlighter({ children, lang, header, copyable, showLineNumbers, className, strings: stringsOverride, }: CodeHighlighterProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `children` | 是 | `string` |
| `lang` | 否 | `string \| undefined` |
| `header` | 否 | `ReactNode \| (() => ReactNode)` |
| `copyable` | 否 | `boolean \| undefined` |
| `showLineNumbers` | 否 | `boolean \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<CodeHighlighterStrings> \| undefined` |

<!-- source-sha256: c72f5f9d669e1f0c45a9c62ed36f4c1ff2731f4aae66718495da3a9949f6a6d6; doc-sha256: 5e893c1449ab5b8639063e05c653b1d764952c40713b6214e59972fdcc20c47a -->

## FileCard

展示文件标识、缩略图和元数据，打开与下载通过注入的操作处理。

从 `@openagentpack/kit-chat-ui` 导入 `FileCard`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/file-card/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/file-card.mdx`。
[可编译示例](../examples/content.tsx)

- 默认 loading=false、disabled=false。
- 有 onClick 时以它为主操作，否则使用 onDownload。
- 调用方提供 src 并执行下载。

```ts
export function FileCard({ name, type, src, description, loading, disabled, onClick, onDownload, className, strings: stringsOverride, }: FileCardProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `name` | 是 | `string` |
| `type` | 否 | `string \| undefined` |
| `src` | 否 | `string \| undefined` |
| `description` | 否 | `ReactNode` |
| `loading` | 否 | `boolean \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `onClick` | 否 | `(() => void) \| undefined` |
| `onDownload` | 否 | `(() => void) \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<FileCardStrings> \| undefined` |

<!-- source-sha256: 2a9de5ad9ba1fbabf40641bdb59159714379a7ddb5f6813d79364b85f8a44fea; doc-sha256: 57e042b47663a0d1bb06eaaa2d71ef2555ae9655628992670d66fefaeca81144 -->

## Markdown

渲染经净化的 GFM 文本、代码块和完整 Mermaid 围栏。

从 `@openagentpack/kit-chat-ui` 导入 `Markdown`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/markdown/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/markdown.mdx`。
[可编译示例](../examples/content.tsx)

- children 须为字符串。
- 自定义渲染不可信的消息正文时，保留 rehype-sanitize。
- 流式期间未闭合的 Mermaid 围栏按源码展示。

```ts
export function Markdown({ children, variant }: { children: string; variant?: MarkdownVariant; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `children` | 是 | `string` |
| `variant` | 否 | `MarkdownVariant \| undefined` |

<!-- source-sha256: 179ece04fa08adf1249e566e5a7048a2d944221addaf134b57507b9b3bb0c868; doc-sha256: db01a0f9e4d10ea6df8197e3f3599d838893a3950e3304d2c89086530776673b -->

## Mermaid

展示 Mermaid 图表或源码，支持流式过程中的安全回退。

从 `@openagentpack/kit-chat-ui` 导入 `Mermaid`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/mermaid/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/mermaid.mdx`。
[可编译示例](../examples/content.tsx)

- 默认 defaultRenderType="image"、copyable=true、streaming=false。
- 流式生成、无效语法或加载外部资源的语法均回退为源码。
- 在 Mermaid 严格安全模式下将 SVG 作为图片渲染。

```ts
export function Mermaid({ children, header, className, defaultRenderType, copyable, streaming, onRenderTypeChange, strings: stringsOverride, }: MermaidProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `children` | 是 | `string` |
| `header` | 否 | `ReactNode` |
| `className` | 否 | `string \| undefined` |
| `defaultRenderType` | 否 | `"code" \| "image" \| undefined` |
| `copyable` | 否 | `boolean \| undefined` |
| `streaming` | 否 | `boolean \| undefined` |
| `onRenderTypeChange` | 否 | `((value: "image" \| "code") => void) \| undefined` |
| `strings` | 否 | `Partial<MermaidStrings> \| undefined` |

<!-- source-sha256: 0e12a2d915ba071037c388c5de1ef994a26afb146db48e1e848b2b551e72db7e; doc-sha256: 8afd210d59db931e0e97d9f5cca6a4df1bdce57851c63bc9b99e4471be22bde3 -->

## ArtifactPreviewProvider

由宿主决定哪些输出产物可预览，保留独立的下载入口。

从 `@openagentpack/kit-chat-ui` 导入 `ArtifactPreviewProvider`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/artifact-card/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/artifact-card.mdx`。
[可编译示例](../examples/content.tsx)

- 在会话界面外提供 canPreview(filename, contentType)，正文和子任务产物复用该判断。
- HTML 仅在宿主有沙箱预览通道时开放。缺省按调用方是否提供 onOpen 显示预览入口。

```ts
export function ArtifactPreviewProvider({ canPreview, children, }: { canPreview: (filename: string, contentType?: string) => boolean; children: ReactNode; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `canPreview` | 是 | `(filename: string, contentType?: string) => boolean` |
| `children` | 是 | `ReactNode` |

<!-- source-sha256: 59304599cd1d6429053dbc75ccbc39015888ec12ee054c7e2e025ced0f22f8ce; doc-sha256: b5afe79ebd66589a391c190535dbb9828f3702b07bef0418f85cc4bcf97c2a6a -->

## ArtifactCard

将输出产物元数据适配到 FileCard，并注入预览与下载操作。

从 `@openagentpack/kit-chat-ui` 导入 `ArtifactCard`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/artifact-card/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/artifact-card.mdx`。
[可编译示例](../examples/content.tsx)

- 用于输出产物，输入文件使用附件组件。
- 调用方提供 filename，以及可选的 contentType、onOpen 和 onDownload。ArtifactPreviewProvider 接收 canPreview，供同一宿主统一限制产物预览。

```ts
export function ArtifactCard({ filename, contentType, onOpen, onDownload, className, strings: stringsOverride, }: { filename: string; contentType?: string; onOpen?: () => void; onDownload?: () => void; className?: string; strings?: Partial<ArtifactCardStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `filename` | 是 | `string` |
| `contentType` | 否 | `string \| undefined` |
| `onOpen` | 否 | `(() => void) \| undefined` |
| `onDownload` | 否 | `(() => void) \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ArtifactCardStrings> \| undefined` |

<!-- source-sha256: 59304599cd1d6429053dbc75ccbc39015888ec12ee054c7e2e025ced0f22f8ce; doc-sha256: b5afe79ebd66589a391c190535dbb9828f3702b07bef0418f85cc4bcf97c2a6a -->

## Message

展示一条已投影的 ChatMessage，保持富文本分片顺序和执行状态。

从 `@openagentpack/kit-chat-ui` 导入 `Message`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/message/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/message.mdx`。
[可编译示例](../examples/content.tsx)

- 直接消费由核心层提供的 ChatMessage。Provider SSE 在上层解析。
- 仅组合相邻的文本或推理分片，保留工具及产物的顺序。
- 包含文本的已完成助手消息支持复制。
- renderMessageContent 可替换正文。返回 undefined 使用默认分片。

```ts
export function Message(props: MessageProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `processDisplay` | 否 | `"detailed" \| "compact" \| undefined` |
| `toolWaits` | 否 | `ToolWaits \| undefined` |
| `message` | 是 | `ChatMessage` |
| `variant` | 否 | `"default" \| "workspace" \| undefined` |
| `onArtifactDownload` | 否 | `((fileId: string) => void) \| undefined` |
| `onArtifactOpen` | 否 | `((fileId: string, contentType?: string) => void) \| undefined` |
| `onCopy` | 否 | `((text: string) => void \| Promise<void>) \| undefined` |
| `multiAgent` | 否 | `ChatMultiAgent \| undefined` |
| `skills` | 否 | `string[] \| undefined` |
| `mcpServers` | 否 | `string[] \| undefined` |
| `header` | 否 | `ReactNode` |
| `renderMessageContent` | 否 | `((message: ChatMessage) => ReactNode) \| undefined` |
| `onRegenerate` | 否 | `(() => void) \| undefined` |
| `feedback` | 否 | `ActionsFeedbackValue \| undefined` |
| `onFeedbackChange` | 否 | `((value: ActionsFeedbackValue) => void) \| undefined` |
| `strings` | 否 | `Partial<MessageStrings> \| undefined` |

<!-- source-sha256: 1c3b27ece920b08a5b883859c1a4476dcd4c2a0b8c69b0efc17c88b962c19abb; doc-sha256: 972f2ad588cb296298d92de703a27f50540d71b87177c53d273e489f0bf2ccbe -->

## MessageList

展示可滚动的消息列表、空态和滚动跟随。

从 `@openagentpack/kit-chat-ui` 导入 `MessageList`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/message-list/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/message-list.mdx`。
[可编译示例](../examples/content.tsx)

- autoScroll 默认 true，父容器需设置有界高度。
- historyHeader 随首行测量，historyCursor 在翻页完成后更新。列表句柄支持 scrollToApprovals。
- 浏览较早消息时暂停跟随，回到底部时恢复。
- 切换 scrollKey 或清空消息会重置跟随状态，autoScroll=false 时始终禁止自动滚动。

```ts
export function MessageList(props: MessageListProps & RefAttributes<MessageListRef>): ReactNode;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `processDisplay` | 否 | `"detailed" \| "compact" \| undefined` |
| `toolWaits` | 否 | `ToolWaits \| undefined` |
| `messages` | 是 | `ChatMessage[]` |
| `variant` | 否 | `"default" \| "workspace" \| undefined` |
| `onArtifactDownload` | 否 | `((fileId: string) => void) \| undefined` |
| `onArtifactOpen` | 否 | `((fileId: string, contentType?: string) => void) \| undefined` |
| `onCopy` | 否 | `((text: string) => void \| Promise<void>) \| undefined` |
| `empty` | 否 | `ReactNode` |
| `autoScroll` | 否 | `boolean \| undefined` |
| `className` | 否 | `string \| undefined` |
| `scrollKey` | 否 | `string \| null \| undefined` |
| `active` | 否 | `boolean \| undefined` |
| `historyCursor` | 否 | `string \| null \| undefined` |
| `pending` | 否 | `boolean \| undefined` |
| `pendingLabel` | 否 | `string \| undefined` |
| `approvals` | 否 | `ReactNode` |
| `anchorRail` | 否 | `boolean \| undefined` |
| `firstTurnNumber` | 否 | `number \| undefined` |
| `multiAgent` | 否 | `ChatMultiAgent \| undefined` |
| `virtualize` | 否 | `boolean \| undefined` |
| `skills` | 否 | `string[] \| undefined` |
| `mcpServers` | 否 | `string[] \| undefined` |
| `renderMessageHeader` | 否 | `((message: ChatMessage) => ReactNode) \| undefined` |
| `historyHeader` | 否 | `ReactNode` |
| `renderMessageContent` | 否 | `((message: ChatMessage) => ReactNode) \| undefined` |
| `onRegenerate` | 否 | `((message: ChatMessage) => void) \| undefined` |
| `messageFeedback` | 否 | `((message: ChatMessage) => ActionsFeedbackValue) \| undefined` |
| `onFeedbackChange` | 否 | `((message: ChatMessage, value: ActionsFeedbackValue) => void) \| undefined` |
| `strings` | 否 | `Partial<MessageListStrings> \| undefined` |
| `scrollBottomButton` | 否 | `boolean \| undefined` |
| `tailFade` | 否 | `boolean \| undefined` |
| `onAtBottomChange` | 否 | `((atBottom: boolean) => void) \| undefined` |
| `onScaleOnBlurChange` | 否 | `((scaleOnBlur: boolean) => void) \| undefined` |

<!-- source-sha256: 7ec01845504cb899d8ee00a926d3e30159362b02ad58adf257403cad0cab6035; doc-sha256: 74d8530dbd801b60eedcdc6a1ef2e8c5c329c607a6f5c5bf04c7a1496246cba6 -->

## MessageHeader

展示助手消息头部的头像、名称和时间。

从 `@openagentpack/kit-chat-ui` 导入 `MessageHeader`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/message-header/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/message.mdx`。
[可编译示例](../examples/content.tsx)

- 纯展示组件；跳转等业务行为由调用方通过 name 或 avatar 节点自带。
- Message.renderMessageHeader 提供时助手消息正文前渲染，省略时操作行回落显示时间。

```ts
export function MessageHeader({ avatar, avatarUrl, name, time, className }: MessageHeaderProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `avatar` | 否 | `ReactNode` |
| `avatarUrl` | 否 | `string \| undefined` |
| `name` | 否 | `ReactNode` |
| `time` | 否 | `ReactNode` |
| `className` | 否 | `string \| undefined` |

<!-- source-sha256: 44d32cc94038e177aaafb00f10b5bb6e3af5d1ab4e198cfb2872e8e5bf7b5a50; doc-sha256: 972f2ad588cb296298d92de703a27f50540d71b87177c53d273e489f0bf2ccbe -->

## MessageAnchorRail

显示会话右侧锚点轨道。每轮用户消息有一个等距锚点，悬停显示回合标题和回复摘要，并高亮当前回合。

从 `@openagentpack/kit-chat-ui` 导入 `MessageAnchorRail`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/message-anchor-rail/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/message-list.mdx`。
[可编译示例](../examples/general.tsx)

- 至少两个回合时才渲染，小于 md 断点时隐藏。
- MessageList.anchorRail 派生回合，随滚动更新当前锚点。跳转只滚动自身容器。

```ts
export function MessageAnchorRail({ items, firstTurnNumber, activeIndex, activeIndexes, onSelect, className, strings: stringsOverride, }: { items: readonly MessageAnchorItem[]; firstTurnNumber?: number; activeIndex?: number; activeIndexes?: readonly number[]; onSelect?: (index: number) => void; className?: string; strings?: Partial<MessageAnchorRailStrings>; }): JSX.Element | null;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `items` | 是 | `readonly MessageAnchorItem[]` |
| `firstTurnNumber` | 否 | `number \| undefined` |
| `activeIndex` | 否 | `number \| undefined` |
| `activeIndexes` | 否 | `readonly number[] \| undefined` |
| `onSelect` | 否 | `((index: number) => void) \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<MessageAnchorRailStrings> \| undefined` |

<!-- source-sha256: c6e1e3ab222b4a594182e5ea6ad149c735a09c55e79ad493b177ef8ebd506ca1; doc-sha256: 74d8530dbd801b60eedcdc6a1ef2e8c5c329c607a6f5c5bf04c7a1496246cba6 -->

## MessageListSkeleton

展示会话加载骨架屏。占位块对应消息布局，用户气泡在右、助手卡片在左，带扫过的微光。

从 `@openagentpack/kit-chat-ui` 导入 `MessageListSkeleton`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/message-skeleton/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/message-list.mdx`。
[可编译示例](../examples/general.tsx)

- 通过 role=status 和 aria-label 让辅助技术读取加载状态，界面只显示占位块。
- 颜色及扫光时序来自 theme.css 的 --kit-skeleton-* token 和 --kit-animate-skeleton。减少动效偏好下显示静态块。

```ts
export function MessageListSkeleton({ className, strings: stringsOverride, }: { className?: string; strings?: Partial<MessageListSkeletonStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<MessageListSkeletonStrings> \| undefined` |

<!-- source-sha256: c9516cf0c0ac8fdad353ca4ff58823fc236bc254d1e2d746144e0c53d62a974e; doc-sha256: 74d8530dbd801b60eedcdc6a1ef2e8c5c329c607a6f5c5bf04c7a1496246cba6 -->

## ReasoningBlock

显示可折叠的推理文本和生命周期状态。

从 `@openagentpack/kit-chat-ui` 导入 `ReasoningBlock`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/process/reasoning-block/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/reasoning-block.mdx`。
[可编译示例](../examples/reasoning.tsx)

- 流式思考或已有正文时默认展开，所属执行组可以独立收起。默认开合条件相同时保留用户的手动选择。
- 使用推理分片自己的状态。缺少状态时无法判定完成。
- contentMaxHeight 可覆盖展开内容区默认的 max-h-80。

```ts
export function ReasoningBlock({ text, status, className, contentMaxHeight, strings: stringsOverride, }: { text: string; status?: "streaming" | "done" | "failed" | "interrupted"; className?: string; contentMaxHeight?: string; strings?: Partial<ReasoningBlockStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `text` | 是 | `string` |
| `status` | 否 | `"streaming" \| "failed" \| "done" \| "interrupted" \| undefined` |
| `className` | 否 | `string \| undefined` |
| `contentMaxHeight` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ReasoningBlockStrings> \| undefined` |

<!-- source-sha256: 84f4b6b79024afea0e76f406e7002f1e0a361fab0286f697266620b6106c6508; doc-sha256: bb2d6d3186f1f97d859ec1cdb6c0cd1013eb73348a8447e6d3d12e510ec1528d -->

## ToolCallCard

展示已投影的工具调用、结构化参数、输出和状态。

从 `@openagentpack/kit-chat-ui` 导入 `ToolCallCard`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/process/tool-call-card/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/tool-call-card.mdx`。
[可编译示例](../examples/content.tsx)

- part 必须是 MessagePart 的 tool 分支。
- 工具执行与审批由相应的业务操作负责。

```ts
export function ToolCallCard({ part, waitingLabel, className, contentMaxHeight, strings: stringsOverride, }: { part: ToolPart; waitingLabel?: string; className?: string; contentMaxHeight?: string; strings?: Partial<ToolCallCardStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `part` | 是 | `{ type: "tool"; toolId: string; toolRequest?: { kind: "function_call" \| "tool_call" \| "mcp_call"; threadId: string; eventId?: string; }; approvalStatus?: "pending" \| "submitting" \| "submitted" \| "denied" \| "uncertain" \| "stale"; toolSource?: "local" \| "cloud"; extensionLabel?: string; catalogThread?: string; name: string; status: "running" \| "done" \| "error"; input?: unknown; output?: unknown; startedAt?: string; endedAt?: string; } & { id?: string; }` |
| `waitingLabel` | 否 | `string \| undefined` |
| `className` | 否 | `string \| undefined` |
| `contentMaxHeight` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ToolCallCardStrings> \| undefined` |

<!-- source-sha256: 830bb0d220e1f0cfd3d668922a94ff6271d7b9bbf48f8c91fe1dccadb1499132; doc-sha256: f32b30a2cf0add6cd26f3ea0ad125937beac9126063c0991b1cd89404a3b06fa -->

## Prompts

提供开场问题或分组快捷入口，发送由调用方触发。

从 `@openagentpack/kit-chat-ui` 导入 `Prompts`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/prompts/index.tsx`。
说明来自 `apps/storybook/content/docs/components/wake/prompts.mdx`。
[可编译示例](../examples/prompts-suggestion.tsx)

- 默认 items=[]、vertical=false、wrap=false、fadeIn=false、fadeInLeft=false。
- items 为空时不渲染，分组父卡片不可选。
- 由调用方决定填入草稿还是发送。

```ts
export function Prompts({ items, title, onItemClick, vertical, wrap, fadeIn, fadeInLeft, className, classNames, ...rest }: PromptsProps): JSX.Element | null;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `items` | 否 | `PromptsItem[] \| undefined` |
| `title` | 否 | `ReactNode` |
| `onItemClick` | 否 | `((info: { data: PromptsItem; }) => void) \| undefined` |
| `vertical` | 否 | `boolean \| undefined` |
| `wrap` | 否 | `boolean \| undefined` |
| `fadeIn` | 否 | `boolean \| undefined` |
| `fadeInLeft` | 否 | `boolean \| undefined` |
| `classNames` | 否 | `Partial<Record<PromptsSemantic, string>> \| undefined` |

<!-- source-sha256: d372f42cc369fa772c3f7389edafc9a34743ffc68ab7138562c053c4db9f416e; doc-sha256: da16e5e1291acba6cef4b9e120584679df38a841002fde7d4ce97c83e7d09dd3 -->

## Sender

编辑、提交或停止消息，并接入调用方管理的附件与建议。

从 `@openagentpack/kit-chat-ui` 导入 `Sender`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/sender/index.tsx`。
说明来自 `apps/storybook/content/docs/components/chat/sender.mdx`。
[可编译示例](../examples/attachment-sender.tsx)

- 默认 defaultValue=""、submitType="enter"、loading=false、submitDisabled=false、disabled=false、readOnly=false。
- autoSize 默认在一到六行间自适应。
- variant=workspace 把编辑区放在工具栏上方，前缀在左，发送或停止在右。默认 variant 使用行内布局。
- onSubmit 后由调用方清理文本，submitDisabled 禁止提交但保留编辑。
- skills 将已知 /name 标记显示为原子标签，斜杠选择器通过 Suggestion 组合。
- 文件上传和会话挂载由调用方负责。
- strings 覆盖内置文案；界面语言由 KitLocaleProvider 提供，未提供时回落 zh-CN，词典键对齐由 check:i18n 守护。

```ts
export function Sender(props: SenderProps & RefAttributes<SenderRef>): ReactNode;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `variant` | 否 | `"default" \| "workspace" \| undefined` |
| `scaleOnBlur` | 否 | `boolean \| undefined` |
| `value` | 否 | `string \| undefined` |
| `defaultValue` | 否 | `string \| undefined` |
| `onChange` | 否 | `((value: string) => void) \| undefined` |
| `onSubmit` | 否 | `((message: string, skills?: string[]) => void) \| undefined` |
| `onCancel` | 否 | `(() => void) \| undefined` |
| `onKeyDown` | 否 | `((event: KeyboardEvent<HTMLDivElement>) => void) \| undefined` |
| `onPasteFile` | 否 | `((files: File[]) => void) \| undefined` |
| `loading` | 否 | `boolean \| undefined` |
| `glow` | 否 | `boolean \| undefined` |
| `submitDisabled` | 否 | `boolean \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `readOnly` | 否 | `boolean \| undefined` |
| `placeholder` | 否 | `string \| SenderPlaceholderSegment[] \| undefined` |
| `skills` | 否 | `SenderSkill[] \| undefined` |
| `mcpServers` | 否 | `SenderMcpServer[] \| undefined` |
| `onSelectionChange` | 否 | `((selection: SenderSelection) => void) \| undefined` |
| `submitType` | 否 | `SenderSubmitType \| undefined` |
| `strings` | 否 | `Partial<SenderStrings> \| undefined` |
| `autoSize` | 否 | `boolean \| { minRows?: number; maxRows?: number; } \| undefined` |
| `inputProps` | 否 | `(AriaAttributes & { id?: string; role?: AriaRole; }) \| undefined` |
| `prefix` | 否 | `ReactNode` |
| `suffix` | 否 | `ReactNode \| ((origin: ReactNode, info: { components: SenderComponents; }) => ReactNode)` |
| `header` | 否 | `ReactNode` |
| `footer` | 否 | `ReactNode \| ((info: { components: SenderComponents; }) => ReactNode)` |
| `className` | 否 | `string \| undefined` |
| `classNames` | 否 | `Partial<Record<SenderSemantic, string>> \| undefined` |

<!-- source-sha256: 007b39fecac09d93121e4cabffc5501ff9de74bf31a5895df3209e0b6bf0da5e; doc-sha256: 8cac5d4d3dbe61e1d0e8ba51d1f9606c22060ec5b92631cf346555bc616b1684 -->

## SenderHeader

可选 Sender 顶部面板的独立导出。

从 `@openagentpack/kit-chat-ui` 导入 `SenderHeader`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/sender/index.tsx`。
说明来自 `apps/storybook/content/docs/components/chat/sender.mdx`。
[可编译示例](../examples/content.tsx)

- 与 Sender.Header 是同一组件，默认 open=false、closable=true。

```ts
export function SenderHeader({ title, open, onOpenChange, closable, children, className, }: SenderHeaderProps): JSX.Element | null;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 否 | `ReactNode` |
| `open` | 否 | `boolean \| undefined` |
| `onOpenChange` | 否 | `((open: boolean) => void) \| undefined` |
| `closable` | 否 | `boolean \| undefined` |
| `children` | 否 | `ReactNode` |
| `className` | 否 | `string \| undefined` |

<!-- source-sha256: 007b39fecac09d93121e4cabffc5501ff9de74bf31a5895df3209e0b6bf0da5e; doc-sha256: 8cac5d4d3dbe61e1d0e8ba51d1f9606c22060ec5b92631cf346555bc616b1684 -->

## Sender.Header

在文本输入框上方显示受控的可展开面板。

从 `@openagentpack/kit-chat-ui` 导入 `Sender`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/sender/index.tsx`。
说明来自 `apps/storybook/content/docs/components/chat/sender.mdx`。
[可编译示例](../examples/attachment-sender.tsx)

- 默认 open=false、closable=true。
- 关闭面板后保留附件和输入。

```ts
// Sender.Header 的类型
({ title, open, onOpenChange, closable, children, className, }: SenderHeaderProps) => JSX.Element | null
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 否 | `ReactNode` |
| `open` | 否 | `boolean \| undefined` |
| `onOpenChange` | 否 | `((open: boolean) => void) \| undefined` |
| `closable` | 否 | `boolean \| undefined` |
| `children` | 否 | `ReactNode` |
| `className` | 否 | `string \| undefined` |

<!-- source-sha256: 007b39fecac09d93121e4cabffc5501ff9de74bf31a5895df3209e0b6bf0da5e; doc-sha256: 8cac5d4d3dbe61e1d0e8ba51d1f9606c22060ec5b92631cf346555bc616b1684 -->

## SenderScaleContext

workspace 输入 dock 的缩放态请求上下文：Chat 依滚动离底距离写入，Sender 在未聚焦且草稿为空时收缩成紧凑胶囊。

从 `@openagentpack/kit-chat-ui` 导入 `SenderScaleContext`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/sender/index.tsx`。
说明来自 `apps/storybook/content/docs/components/chat/sender.mdx`。
[可编译示例](../examples/workspace-scale.tsx)

- 无 Provider 时为 false；Sender 也可用 scaleOnBlur prop 显式传入覆盖上下文。
- 宿主自定义 dock 布局时提供该上下文，配合 useSenderScaleRequest 读取后做附加门控。

```ts
export function SenderScaleContext(props: ProviderProps<boolean>): ReactNode;
```


<!-- source-sha256: 007b39fecac09d93121e4cabffc5501ff9de74bf31a5895df3209e0b6bf0da5e; doc-sha256: 8cac5d4d3dbe61e1d0e8ba51d1f9606c22060ec5b92631cf346555bc616b1684 -->

## SenderScaledChangeContext

缩放态生效结果回传上下文：Sender 把聚焦与草稿闸门后的最终收缩状态上报，外层布局据此与胶囊同步收放。

从 `@openagentpack/kit-chat-ui` 导入 `SenderScaledChangeContext`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/sender/index.tsx`。
说明来自 `apps/storybook/content/docs/components/chat/sender.mdx`。
[可编译示例](../examples/workspace-scale.tsx)

- Chat 的 dock 列宽与回底按钮行消费该状态，点击紧凑胶囊展开时列宽回到正常列宽。
- 默认实现为空函数，独立使用 Sender 无需 Provider。

```ts
export function SenderScaledChangeContext(props: ProviderProps<(scaled: boolean) => void>): ReactNode;
```


<!-- source-sha256: 007b39fecac09d93121e4cabffc5501ff9de74bf31a5895df3209e0b6bf0da5e; doc-sha256: 8cac5d4d3dbe61e1d0e8ba51d1f9606c22060ec5b92631cf346555bc616b1684 -->

## useSenderScaleRequest

读取当前缩放态请求，宿主需要附加门控（如附件面板展开时不缩放）时取值再传给 Sender。

从 `@openagentpack/kit-chat-ui` 导入 `useSenderScaleRequest`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/sender/index.tsx`。
说明来自 `apps/storybook/content/docs/components/chat/sender.mdx`。
[可编译示例](../examples/workspace-scale.tsx)

- 返回最近 SenderScaleContext 的值；缺省 false。

```ts
export function useSenderScaleRequest(): boolean;
```


<!-- source-sha256: 007b39fecac09d93121e4cabffc5501ff9de74bf31a5895df3209e0b6bf0da5e; doc-sha256: 8cac5d4d3dbe61e1d0e8ba51d1f9606c22060ec5b92631cf346555bc616b1684 -->

## SenderScaleContext.Provider

提供输入 dock 缩放态请求的值，Chat 在 workspace 形态内部接线。

从 `@openagentpack/kit-chat-ui` 导入 `SenderScaleContext`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/index.ts`。
说明来自 `apps/storybook/content/docs/components/chat/sender.mdx`。
[可编译示例](../examples/workspace-scale.tsx)

- 消费方用 useSenderScaleRequest 读取；Sender 也可用 scaleOnBlur prop 覆盖。

```ts
// SenderScaleContext.Provider 的类型
ProviderExoticComponent<ProviderProps<boolean>>
```


<!-- source-sha256: 045c1b395851aa71ef76393398466330fe1eeebc113c8085eefc6d84abea3a88; doc-sha256: 8cac5d4d3dbe61e1d0e8ba51d1f9606c22060ec5b92631cf346555bc616b1684 -->

## SenderScaleContext.Consumer

缩放态请求的 render-prop 消费端，等价于 useContext(SenderScaleContext)。

从 `@openagentpack/kit-chat-ui` 导入 `SenderScaleContext`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/index.ts`。
说明来自 `apps/storybook/content/docs/components/chat/sender.mdx`。
[可编译示例](../examples/workspace-scale.tsx)

- 新代码建议直接 useSenderScaleRequest。

```ts
// SenderScaleContext.Consumer 的类型
ExoticComponent<ConsumerProps<boolean>>
```


<!-- source-sha256: 045c1b395851aa71ef76393398466330fe1eeebc113c8085eefc6d84abea3a88; doc-sha256: 8cac5d4d3dbe61e1d0e8ba51d1f9606c22060ec5b92631cf346555bc616b1684 -->

## SenderScaledChangeContext.Provider

接收 Sender 上报的缩放态生效结果，Chat 以 setDockScaled 接线。

从 `@openagentpack/kit-chat-ui` 导入 `SenderScaledChangeContext`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/index.ts`。
说明来自 `apps/storybook/content/docs/components/chat/sender.mdx`。
[可编译示例](../examples/workspace-scale.tsx)

- 回调以 useEffect 跟随最终 scaled 变化触发；Sender 卸载时上报 false。

```ts
// SenderScaledChangeContext.Provider 的类型
ProviderExoticComponent<ProviderProps<(scaled: boolean) => void>>
```


<!-- source-sha256: 045c1b395851aa71ef76393398466330fe1eeebc113c8085eefc6d84abea3a88; doc-sha256: 8cac5d4d3dbe61e1d0e8ba51d1f9606c22060ec5b92631cf346555bc616b1684 -->

## SenderScaledChangeContext.Consumer

缩放态回传的 render-prop 消费端，等价于 useContext(SenderScaledChangeContext)。

从 `@openagentpack/kit-chat-ui` 导入 `SenderScaledChangeContext`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/index.ts`。
说明来自 `apps/storybook/content/docs/components/chat/sender.mdx`。
[可编译示例](../examples/workspace-scale.tsx)

- 缺省实现为空函数，独立使用 Sender 无需 Provider。

```ts
// SenderScaledChangeContext.Consumer 的类型
ExoticComponent<ConsumerProps<(scaled: boolean) => void>>
```


<!-- source-sha256: 045c1b395851aa71ef76393398466330fe1eeebc113c8085eefc6d84abea3a88; doc-sha256: 8cac5d4d3dbe61e1d0e8ba51d1f9606c22060ec5b92631cf346555bc616b1684 -->

## SessionList

展示受控的会话选择、状态标记和由应用管理的行菜单插槽。

从 `@openagentpack/kit-chat-ui` 导入 `SessionList`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/session-list/index.tsx`。
说明来自 `apps/storybook/content/docs/components/general/session-list.mdx`。
[可编译示例](../examples/general.tsx)

- sessions、activeId、onSelect 为必填。工作区列表超过 40 条时按可视范围渲染，保留选中、编辑与最近交互的行。
- menu 是逐行调用的渲染参数 menu(session)。返回的元素绑定对应会话，由调用方渲染触发器、菜单和选项，onClick 直接读取该会话。
- 行内重命名受控。设置 editingId 进入编辑，onEdited 返回去首尾空格并截断为 120 字符的标题，空值或未变更时跳过。提交或 Escape 触发 onEditEnd，由调用方清理 editingId。
- 组件控制操作槽何时出现，悬停时显示、编辑时隐藏。容器、破坏性操作确认和请求由调用方负责。

```ts
export function SessionList({ sessions, activeId, activeStatus, onSelect, menu, editingId, onEdited, onEditEnd, variant, ariaLabel, className, strings: stringsOverride, }: SessionListProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `sessions` | 是 | `{ session_id: string; agent_slug: string; created_at: string; permission?: "read" \| "use" \| undefined; history_only?: boolean \| undefined; title?: string \| undefined; status?: string \| undefined; last_event_at?: string \| undefined; }[]` |
| `activeId` | 是 | `string \| null` |
| `onSelect` | 是 | `(session: SessionSummary) => void` |
| `menu` | 否 | `((session: SessionSummary) => ReactNode) \| undefined` |
| `editingId` | 否 | `string \| null \| undefined` |
| `onEdited` | 否 | `((id: string, title: string) => void) \| undefined` |
| `onEditEnd` | 否 | `((id: string) => void) \| undefined` |
| `activeStatus` | 否 | `"failed" \| "running" \| "attention" \| "completed" \| undefined` |
| `variant` | 否 | `"default" \| "workspace" \| undefined` |
| `ariaLabel` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<SessionListStrings> \| undefined` |
| `className` | 否 | `string \| undefined` |

<!-- source-sha256: 4052bd9887a58c099430d03b5edfa314161fe5bf65292c886c58663f57030b0a; doc-sha256: 7e98a42f3fe62a96e0086427acbec0a8aedf44cbd53b5b86a98eecb383965f64 -->

## Tooltip

在触发器的上方、下方或侧面显示由悬停或聚焦触发的提示。

从 `@openagentpack/kit-chat-ui` 导入 `Tooltip`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/tooltip/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/tooltip.mdx`。
[可编译示例](../examples/general.tsx)

- 触发器行内渲染，截断和布局类通过调用方的 className 传入。
- overflowOnly 只在触发器内容确实被截断时显示浮层。
- 浮层可悬停，外部滚动或调整窗口时隐藏，超过最大高度可在内部滚动，仅在客户端渲染。

```ts
export function Tooltip({ content, side, tone, overflowOnly, className, anchorRef, children, }: { content?: ReactNode; side?: TooltipSide; tone?: TooltipTone; overflowOnly?: boolean; className?: string; anchorRef?: RefObject<HTMLElement | null>; children: ReactNode; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `content` | 否 | `ReactNode` |
| `side` | 否 | `TooltipSide \| undefined` |
| `tone` | 否 | `TooltipTone \| undefined` |
| `overflowOnly` | 否 | `boolean \| undefined` |
| `className` | 否 | `string \| undefined` |
| `anchorRef` | 否 | `RefObject<HTMLElement \| null> \| undefined` |
| `children` | 是 | `ReactNode` |

<!-- source-sha256: f79cfe4a7045c07436fa21de5aa0ee37273191f222e486895fc8bca14429b987; doc-sha256: e18a6d432bcd23717dad206fb503418b48bd27fbf8429e3f37cae83734d51966 -->

## Menu

在触发器旁打开可用键盘操作的命令菜单。

从 `@openagentpack/kit-chat-ui` 导入 `Menu`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/menu.mdx`。
[可编译示例](../examples/general.tsx)

- 基于 Radix DropdownMenu 根组件，受控用法传入 open 和 onOpenChange。

```ts
export function Menu(props: DropdownMenu.DropdownMenuProps): ReactNode | Promise<ReactNode>;
```


<!-- source-sha256: da676a478d30c9ccb60c5dfa0d637da08a5089e1311f3cddffd65f7f08d52676; doc-sha256: 368ad70a915b58383a4b4225d1e81c32251463ab9b3009f489f52cd7640f4123 -->

## MenuTrigger

标记用于切换菜单的元素。

从 `@openagentpack/kit-chat-ui` 导入 `MenuTrigger`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/menu.mdx`。
[可编译示例](../examples/general.tsx)

- 使用 asChild 保留自己的按钮样式，Radix 补齐 aria-haspopup 和 aria-expanded。

```ts
export function MenuTrigger(props: DropdownMenu.DropdownMenuTriggerProps & RefAttributes<HTMLButtonElement>): ReactNode;
```


<!-- source-sha256: da676a478d30c9ccb60c5dfa0d637da08a5089e1311f3cddffd65f7f08d52676; doc-sha256: 368ad70a915b58383a4b4225d1e81c32251463ab9b3009f489f52cd7640f4123 -->

## MenuContent

通过 Portal 渲染带主题的悬浮菜单，包含边框、阴影和入场动效。

从 `@openagentpack/kit-chat-ui` 导入 `MenuContent`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/menu.mdx`。
[可编译示例](../examples/general.tsx)

- 默认 align=start、sideOffset=6，视口不够时 Radix 会翻转显示方向。

```ts
export function MenuContent(props: Omit<DropdownMenu.DropdownMenuContentProps & RefAttributes<HTMLDivElement>, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```


<!-- source-sha256: da676a478d30c9ccb60c5dfa0d637da08a5089e1311f3cddffd65f7f08d52676; doc-sha256: 368ad70a915b58383a4b4225d1e81c32251463ab9b3009f489f52cd7640f4123 -->

## MenuItem

渲染一个可选菜单行，鼠标悬停和键盘焦点共用高亮。

从 `@openagentpack/kit-chat-ui` 导入 `MenuItem`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/menu.mdx`。
[可编译示例](../examples/general.tsx)

- 图标和标签直接放进 children，点击或按 Enter 触发 onSelect。

```ts
export function MenuItem(props: Omit<DropdownMenu.DropdownMenuItemProps & RefAttributes<HTMLDivElement> & { icon?: ReactNode; description?: ReactNode; trailing?: ReactNode; active?: boolean; }, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `description` | 否 | `ReactNode` |
| `icon` | 否 | `ReactNode` |
| `active` | 否 | `boolean \| undefined` |
| `trailing` | 否 | `ReactNode` |

<!-- source-sha256: da676a478d30c9ccb60c5dfa0d637da08a5089e1311f3cddffd65f7f08d52676; doc-sha256: 368ad70a915b58383a4b4225d1e81c32251463ab9b3009f489f52cd7640f4123 -->

## MenuSeparator

在菜单条目之间渲染分组分隔线，默认实线。

从 `@openagentpack/kit-chat-ui` 导入 `MenuSeparator`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/menu.mdx`。
[可编译示例](../examples/general.tsx)

- dashed 传 true 换虚线用于轻分组；上下 4px、左右 12px 留白由组件持有。

```ts
export function MenuSeparator(props: Omit<DropdownMenu.DropdownMenuSeparatorProps & RefAttributes<HTMLDivElement> & { dashed?: boolean; }, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `dashed` | 否 | `boolean \| undefined` |

<!-- source-sha256: da676a478d30c9ccb60c5dfa0d637da08a5089e1311f3cddffd65f7f08d52676; doc-sha256: 368ad70a915b58383a4b4225d1e81c32251463ab9b3009f489f52cd7640f4123 -->

## Switch

渲染开关控件，状态由调用方受控。

从 `@openagentpack/kit-chat-ui` 导入 `Switch`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/switch/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/switch.mdx`。
[可编译示例](../examples/composer-menu.tsx)

- checked 与 onCheckedChange 受控；行内使用时把 aria-label 交给调用方。

```ts
export function Switch({ checked, onCheckedChange, disabled, className, "aria-label": ariaLabel, }: { checked: boolean; onCheckedChange?: (checked: boolean) => void; disabled?: boolean; className?: string; "aria-label"?: string; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `checked` | 是 | `boolean` |
| `onCheckedChange` | 否 | `((checked: boolean) => void) \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `className` | 否 | `string \| undefined` |
| `aria-label` | 否 | `string \| undefined` |

<!-- source-sha256: 8ff5f3ef44c59c024197f23e2c169850533e1ccf2b38beae57dce643fa61581d; doc-sha256: c3f8237fb3f29e1b11aa53216680c6d635920bcf78aa4c9e017f8961722c094c -->

## IconStack

把多个图标叠成带描边的图标堆栈。

从 `@openagentpack/kit-chat-ui` 导入 `IconStack`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icon-stack/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icon-stack.mdx`。
[可编译示例](../examples/composer-menu.tsx)

- items 为图标节点数组；常作为已选连接器的触发形态。

```ts
export function IconStack({ items, max, className, }: { items: ReactNode[]; max?: number; className?: string; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `items` | 是 | `ReactNode[]` |
| `max` | 否 | `number \| undefined` |
| `className` | 否 | `string \| undefined` |

<!-- source-sha256: 54ed73e0d8d243ee656c8000eac169539918eb36a0d509e4f775f54126bfea92; doc-sha256: adaa8e974487040c4a28184ef5aa9d3fadcbd66e86d9c36e59bf70bc29f0b011 -->

## FileTypeIcon

渲染带品牌色的产物文件类型图标，覆盖文档、表格、代码与媒体等常见类型。

从 `@openagentpack/kit-chat-ui` 导入 `FileTypeIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/file-icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- 源 PNG 放 scripts/kit/file-icons/（源不入库），由 pnpm gen:icons 以 base64 内联生成，不产生独立资产文件。
- 图标固定彩色，无 color 属性；size 默认 16，产物卡常用 24。
- copy-in 与 npm dist 均零 bundler 配置。
- file 键为灰色空白文件兜底图标：未收录扩展名由调用方以 fileIconType 返回 undefined 时回落到它。

```ts
export function FileTypeIcon({ type, size, className, style }: FileTypeIconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `type` | 是 | `FileTypeIconName` |
| `size` | 否 | `string \| number \| undefined` |
| `className` | 否 | `string \| undefined` |
| `style` | 否 | `CSSProperties \| undefined` |

<!-- source-sha256: 0467db0111e97250a7d1cf6c3d0f9483537273f1f402b1a308afdb7d1e928c59; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## fileIconType

按 MIME 与扩展名判定 FileTypeIcon 类型键，未收录扩展返回 undefined。

从 `@openagentpack/kit-chat-ui` 导入 `fileIconType`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/file-card/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- MIME 优先（image/audio/video、application/pdf），其次扩展名别名表（如 csv 归入 xls、tsx 归入 ts）。
- 返回 undefined 时调用方回落 FileTypeIcon type="file" 兜底图标（产物卡与文件卡已内置）。

```ts
export function fileIconType(name: string, type?: string): FileTypeIconName | undefined;
```


<!-- source-sha256: 2a9de5ad9ba1fbabf40641bdb59159714379a7ddb5f6813d79364b85f8a44fea; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## Badge

显示等待消息数量或当前共享目标。

从 `@openagentpack/kit-chat-ui` 导入 `Badge`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/composer-controls/index.tsx`。
说明来自 `packages/chat-ui/src/components/composer-controls/README.md`。
[可编译示例](../examples/composer-controls.tsx)


```ts
export function Badge({ className, variant, ...props }: ComponentPropsWithoutRef<"span"> & VariantProps<typeof badgeVariants>): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `variant` | 否 | `"default" \| "outline" \| "secondary" \| null \| undefined` |

<!-- source-sha256: 06805aafaa438ee93b5011d80793e03f8faa1905af795816b4bc0a26aa749d36; doc-sha256: 3a97846152a3dc680e83f852925bd2f5d97f15b494b90b9db4e62b30b713b130 -->

## Button

组合带图标的按钮，支持操作层级、紧凑尺寸和 Radix 插槽。

从 `@openagentpack/kit-chat-ui` 导入 `Button`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/composer-controls/index.tsx`。
说明来自 `packages/chat-ui/src/components/composer-controls/README.md`。
[可编译示例](../examples/composer-controls.tsx)


```ts
export function Button(props: Omit<DetailedHTMLProps<ButtonHTMLAttributes<HTMLButtonElement>, HTMLButtonElement>, "ref"> & VariantProps<(props?: ({ variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | null | undefined; size?: "default" | "icon" | "sm" | "xs" | "icon-sm" | "icon-xs" | null | undefined; } & ClassProp) | undefined) => string> & { asChild?: boolean; } & RefAttributes<HTMLButtonElement>): ReactNode;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `size` | 否 | `"default" \| "icon" \| "sm" \| "xs" \| "icon-sm" \| "icon-xs" \| null \| undefined` |
| `variant` | 否 | `"default" \| "destructive" \| "outline" \| "secondary" \| "ghost" \| null \| undefined` |
| `asChild` | 否 | `boolean \| undefined` |

<!-- source-sha256: 06805aafaa438ee93b5011d80793e03f8faa1905af795816b4bc0a26aa749d36; doc-sha256: 3a97846152a3dc680e83f852925bd2f5d97f15b494b90b9db4e62b30b713b130 -->

## ButtonGroup

将相关按钮横向组合，保留独立的键盘焦点。

从 `@openagentpack/kit-chat-ui` 导入 `ButtonGroup`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/composer-controls/index.tsx`。
说明来自 `packages/chat-ui/src/components/composer-controls/README.md`。
[可编译示例](../examples/composer-controls.tsx)


```ts
export function ButtonGroup({ className, ...props }: ComponentPropsWithoutRef<"fieldset">): JSX.Element;
```


<!-- source-sha256: 06805aafaa438ee93b5011d80793e03f8faa1905af795816b4bc0a26aa749d36; doc-sha256: 3a97846152a3dc680e83f852925bd2f5d97f15b494b90b9db4e62b30b713b130 -->

## Card

在输入框上方承载可折叠的队列或实时协作控件。

从 `@openagentpack/kit-chat-ui` 导入 `Card`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/composer-controls/index.tsx`。
说明来自 `packages/chat-ui/src/components/composer-controls/README.md`。
[可编译示例](../examples/composer-controls.tsx)


```ts
export function Card(props: Omit<DetailedHTMLProps<HTMLAttributes<HTMLDivElement>, HTMLDivElement>, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```


<!-- source-sha256: 06805aafaa438ee93b5011d80793e03f8faa1905af795816b4bc0a26aa749d36; doc-sha256: 3a97846152a3dc680e83f852925bd2f5d97f15b494b90b9db4e62b30b713b130 -->

## Input

输入单行桌面任务，支持受控草稿。

从 `@openagentpack/kit-chat-ui` 导入 `Input`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/composer-controls/index.tsx`。
说明来自 `packages/chat-ui/src/components/composer-controls/README.md`。
[可编译示例](../examples/composer-controls.tsx)


```ts
export function Input(props: Omit<DetailedHTMLProps<InputHTMLAttributes<HTMLInputElement>, HTMLInputElement>, "ref"> & RefAttributes<HTMLInputElement>): ReactNode;
```


<!-- source-sha256: 06805aafaa438ee93b5011d80793e03f8faa1905af795816b4bc0a26aa749d36; doc-sha256: 3a97846152a3dc680e83f852925bd2f5d97f15b494b90b9db4e62b30b713b130 -->

## Textarea

编辑多行排队消息，支持保留草稿及错误标记。

从 `@openagentpack/kit-chat-ui` 导入 `Textarea`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/composer-controls/index.tsx`。
说明来自 `packages/chat-ui/src/components/composer-controls/README.md`。
[可编译示例](../examples/composer-controls.tsx)


```ts
export function Textarea(props: Omit<DetailedHTMLProps<TextareaHTMLAttributes<HTMLTextAreaElement>, HTMLTextAreaElement>, "ref"> & RefAttributes<HTMLTextAreaElement>): ReactNode;
```


<!-- source-sha256: 06805aafaa438ee93b5011d80793e03f8faa1905af795816b4bc0a26aa749d36; doc-sha256: 3a97846152a3dc680e83f852925bd2f5d97f15b494b90b9db4e62b30b713b130 -->

## PillButton

渲染胶囊形触发按钮，常配计数徽标与图标。

从 `@openagentpack/kit-chat-ui` 导入 `PillButton`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/pill-button/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/pill-button.mdx`。
[可编译示例](../examples/composer-menu.tsx)

- disabled 时整颗变暗；asChild 语义与 MenuTrigger 相同。

```ts
export function PillButton(props: Omit<ClassAttributes<HTMLButtonElement> & ButtonHTMLAttributes<HTMLButtonElement> & { icon?: React.ReactNode; trailing?: React.ReactNode; chevron?: boolean; }, "ref"> & RefAttributes<HTMLButtonElement>): ReactNode;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `icon` | 否 | `ReactNode` |
| `trailing` | 否 | `ReactNode` |
| `chevron` | 否 | `boolean \| undefined` |

<!-- source-sha256: eb3c60844d5faabba33860e9cfc81cfeacd949cbd5ee49beb1b032f9b4476c0f; doc-sha256: 7d7d8f7c65e5cd6508ed95053ba382b95fb77b3f3f58ebf6a59282e3bdb13a0d -->

## MenuSubContent

渲染二级菜单弹层，宽度由调用方固定避免勾选抖动。

从 `@openagentpack/kit-chat-ui` 导入 `MenuSubContent`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/menu.mdx`。
[可编译示例](../examples/composer-menu.tsx)

- 键盘右方向键进入，Escape 或左方向键返回一级。

```ts
export function MenuSubContent(props: Omit<DropdownMenu.DropdownMenuSubContentProps & RefAttributes<HTMLDivElement>, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```


<!-- source-sha256: da676a478d30c9ccb60c5dfa0d637da08a5089e1311f3cddffd65f7f08d52676; doc-sha256: 368ad70a915b58383a4b4225d1e81c32251463ab9b3009f489f52cd7640f4123 -->

## MenuSubTrigger

渲染打开二级菜单的触发行。

从 `@openagentpack/kit-chat-ui` 导入 `MenuSubTrigger`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/menu.mdx`。
[可编译示例](../examples/composer-menu.tsx)

- 缺省渲染右向箭头，trailing 插槽可接管右侧区；icon 与 description 组成四段 anatomy。

```ts
export function MenuSubTrigger(props: Omit<DropdownMenu.DropdownMenuSubTriggerProps & RefAttributes<HTMLDivElement> & { icon?: ReactNode; description?: ReactNode; trailing?: ReactNode; }, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `description` | 否 | `ReactNode` |
| `icon` | 否 | `ReactNode` |
| `trailing` | 否 | `ReactNode` |

<!-- source-sha256: da676a478d30c9ccb60c5dfa0d637da08a5089e1311f3cddffd65f7f08d52676; doc-sha256: 368ad70a915b58383a4b4225d1e81c32251463ab9b3009f489f52cd7640f4123 -->

## MenuSub

包裹二级菜单的触发器与内容。

从 `@openagentpack/kit-chat-ui` 导入 `MenuSub`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/menu.mdx`。
[可编译示例](../examples/composer-menu.tsx)

- MenuSubTrigger 与 MenuSubContent 必须成对出现在 MenuSub 内。

```ts
export function MenuSub(props: DropdownMenu.DropdownMenuSubProps): ReactNode | Promise<ReactNode>;
```


<!-- source-sha256: da676a478d30c9ccb60c5dfa0d637da08a5089e1311f3cddffd65f7f08d52676; doc-sha256: 368ad70a915b58383a4b4225d1e81c32251463ab9b3009f489f52cd7640f4123 -->

## MenuLabel

在菜单内渲染分组标题行。

从 `@openagentpack/kit-chat-ui` 导入 `MenuLabel`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/menu.mdx`。
[可编译示例](../examples/composer-menu.tsx)

- 左右 12px、上下 8px 留白由组件持有；行内容可以是文案或带计数的组合。

```ts
export function MenuLabel(props: Omit<DropdownMenu.DropdownMenuLabelProps & RefAttributes<HTMLDivElement>, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```


<!-- source-sha256: da676a478d30c9ccb60c5dfa0d637da08a5089e1311f3cddffd65f7f08d52676; doc-sha256: 368ad70a915b58383a4b4225d1e81c32251463ab9b3009f489f52cd7640f4123 -->

## ModelSelector

Sender 底栏的受控模型选择器：智能模式与推荐模型两个分区，内置 MA 目录。

从 `@openagentpack/kit-chat-ui` 导入 `ModelSelector`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/model-selector/index.tsx`。
说明来自 `apps/storybook/content/docs/components/express/model-selector.mdx`。
[可编译示例](../examples/model-selector.tsx)

- value 在模式与模型两份清单里查同一个 id；modes/models 传入即整组替换内置目录。
- icon 用 ReactNode 注入自带颜色的品牌 mark（不走单色 icon 管线），选中项回显在触发器上。

```ts
export function ModelSelector({ value, onChange, modes, models, strings: stringsOverride, open }: ModelSelectorProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `value` | 是 | `string` |
| `onChange` | 是 | `(id: string) => void` |
| `modes` | 否 | `readonly ModelSelectorOption[] \| undefined` |
| `models` | 否 | `readonly ModelSelectorOption[] \| undefined` |
| `strings` | 否 | `Partial<ModelSelectorStrings> \| undefined` |
| `open` | 否 | `boolean \| undefined` |

<!-- source-sha256: f763c64fb07f43355f1520da112a569147d0c0986b2355e31e408884856a4d5a; doc-sha256: 6e5118a3ad3cb69f1fbdbb1454265159b07af5739ae90e7e95ff860bd926c798 -->

## CascadeMenu

级联选择器根：透传 Radix DropdownMenu Root，受控 open 与 modal 原样可用。

从 `@openagentpack/kit-chat-ui` 导入 `CascadeMenu`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/cascade-menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/cascade-menu.mdx`。
[可编译示例](../examples/cascade-menu.tsx)

- 与 Menu 同形；需要更软的默认弹层（14px 圆角、token 阴影）时改用 Menu。

```ts
export function CascadeMenu(props: DropdownMenu.DropdownMenuProps): ReactNode | Promise<ReactNode>;
```


<!-- source-sha256: 16d34363a7af2cb01c80a736616ff8baba671010329ec56d59f09319767ae74b; doc-sha256: 5350e88333dcd2a088a15f082c2d2e491cc86ad9b2e003a6ac493ee3bedbdec0 -->

## CascadeMenuTrigger

级联选择器触发器，asChild 挂到自己的按钮。

从 `@openagentpack/kit-chat-ui` 导入 `CascadeMenuTrigger`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/cascade-menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/cascade-menu.mdx`。
[可编译示例](../examples/cascade-menu.tsx)

- 透传 Radix Trigger；键盘与 Escape 行为由 Radix 处理。

```ts
export function CascadeMenuTrigger(props: DropdownMenu.DropdownMenuTriggerProps & RefAttributes<HTMLButtonElement>): ReactNode;
```


<!-- source-sha256: 16d34363a7af2cb01c80a736616ff8baba671010329ec56d59f09319767ae74b; doc-sha256: 5350e88333dcd2a088a15f082c2d2e491cc86ad9b2e003a6ac493ee3bedbdec0 -->

## CascadeMenuContent

定型级联一级弹层：16px 圆角、设计稿阴影、内边距 4 与条目间 2，宽度由调用方固定。

从 `@openagentpack/kit-chat-ui` 导入 `CascadeMenuContent`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/cascade-menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/cascade-menu.mdx`。
[可编译示例](../examples/cascade-menu.tsx)

- 224 宽等设计宽度用 className 固定（如 w-56）。
- align、sideOffset、alignOffset 可配；弹层挂侧栏右侧这类偏移由调用方配置。

```ts
export function CascadeMenuContent(props: Omit<DropdownMenu.DropdownMenuContentProps & RefAttributes<HTMLDivElement>, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```


<!-- source-sha256: 16d34363a7af2cb01c80a736616ff8baba671010329ec56d59f09319767ae74b; doc-sha256: 5350e88333dcd2a088a15f082c2d2e491cc86ad9b2e003a6ac493ee3bedbdec0 -->

## CascadeMenuItem

定型级联条目：32 高、13/20 文案、12px 圆角，danger 置危险色。

从 `@openagentpack/kit-chat-ui` 导入 `CascadeMenuItem`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/cascade-menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/cascade-menu.mdx`。
[可编译示例](../examples/cascade-menu.tsx)

- 图标由调用方按 16px 传入（如 size-4 的 svg），色随行内 currentColor。
- 基座与 MenuItem 共享；不可逆操作仍须先走确认弹窗。

```ts
export function CascadeMenuItem(props: Omit<DropdownMenu.DropdownMenuItemProps & RefAttributes<HTMLDivElement> & { icon?: ReactNode; danger?: boolean; }, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `icon` | 否 | `ReactNode` |
| `danger` | 否 | `boolean \| undefined` |

<!-- source-sha256: 16d34363a7af2cb01c80a736616ff8baba671010329ec56d59f09319767ae74b; doc-sha256: 5350e88333dcd2a088a15f082c2d2e491cc86ad9b2e003a6ac493ee3bedbdec0 -->

## CascadeMenuSeparator

定型危险区前的实线分组线（--kit-border，上下 4、左右 12 缩进）。

从 `@openagentpack/kit-chat-ui` 导入 `CascadeMenuSeparator`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/cascade-menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/cascade-menu.mdx`。
[可编译示例](../examples/cascade-menu.tsx)

- 与 MenuSeparator 的 border-subtle 轻分组线不同档；本组件固定实线。

```ts
export function CascadeMenuSeparator(props: Omit<DropdownMenu.DropdownMenuSeparatorProps & RefAttributes<HTMLDivElement>, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```


<!-- source-sha256: 16d34363a7af2cb01c80a736616ff8baba671010329ec56d59f09319767ae74b; doc-sha256: 5350e88333dcd2a088a15f082c2d2e491cc86ad9b2e003a6ac493ee3bedbdec0 -->

## CascadeMenuSub

包裹级联二级的触发器与内容，透传 Radix Sub。

从 `@openagentpack/kit-chat-ui` 导入 `CascadeMenuSub`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/cascade-menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/cascade-menu.mdx`。
[可编译示例](../examples/cascade-menu.tsx)

- CascadeMenuSubTrigger 与 CascadeMenuSubContent 必须成对出现在 CascadeMenuSub 内。

```ts
export function CascadeMenuSub(props: DropdownMenu.DropdownMenuSubProps): ReactNode | Promise<ReactNode>;
```


<!-- source-sha256: 16d34363a7af2cb01c80a736616ff8baba671010329ec56d59f09319767ae74b; doc-sha256: 5350e88333dcd2a088a15f082c2d2e491cc86ad9b2e003a6ac493ee3bedbdec0 -->

## CascadeMenuSubTrigger

级联二级触发行，缺省渲染右向箭头，与 MenuSubTrigger 同形。

从 `@openagentpack/kit-chat-ui` 导入 `CascadeMenuSubTrigger`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/cascade-menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/cascade-menu.mdx`。
[可编译示例](../examples/cascade-menu.tsx)

- trailing 插槽可接管右侧区；icon 与 description 组成四段 anatomy。

```ts
export function CascadeMenuSubTrigger(props: Omit<DropdownMenu.DropdownMenuSubTriggerProps & RefAttributes<HTMLDivElement> & { icon?: ReactNode; description?: ReactNode; trailing?: ReactNode; }, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `description` | 否 | `ReactNode` |
| `icon` | 否 | `ReactNode` |
| `trailing` | 否 | `ReactNode` |

<!-- source-sha256: 16d34363a7af2cb01c80a736616ff8baba671010329ec56d59f09319767ae74b; doc-sha256: 5350e88333dcd2a088a15f082c2d2e491cc86ad9b2e003a6ac493ee3bedbdec0 -->

## CascadeMenuSubContent

定型级联二级弹层，与一级弹层同规格，offset 可配。

从 `@openagentpack/kit-chat-ui` 导入 `CascadeMenuSubContent`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/cascade-menu/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/cascade-menu.mdx`。
[可编译示例](../examples/cascade-menu.tsx)

- 宽度由调用方固定避免抖动；align、sideOffset、alignOffset 可配。

```ts
export function CascadeMenuSubContent(props: Omit<DropdownMenu.DropdownMenuSubContentProps & RefAttributes<HTMLDivElement>, "ref"> & RefAttributes<HTMLDivElement>): ReactNode;
```


<!-- source-sha256: 16d34363a7af2cb01c80a736616ff8baba671010329ec56d59f09319767ae74b; doc-sha256: 5350e88333dcd2a088a15f082c2d2e491cc86ad9b2e003a6ac493ee3bedbdec0 -->

## Suggestion

将可用键盘操作的命令菜单与受控文本输入框组合。

从 `@openagentpack/kit-chat-ui` 导入 `Suggestion`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/suggestion/index.tsx`。
说明来自 `apps/storybook/content/docs/components/express/suggestion.mdx`。
[可编译示例](../examples/prompts-suggestion.tsx)

- 默认 items=[]、block=false。未提供 trigger 时，调用 onTrigger 才打开。
- 自动模式接收受控 value、caret 和 trigger。Escape 关闭本次查询，直至查询值变化。
- 将 onKeyDown 和 inputProps 同时传给 Sender，确保 Enter 或 Tab 选择选项时不发送消息。
- 调用方通过 onSelect(value, item, context) 定义筛选后的插入行为。

```ts
export function Suggestion<T = unknown>({ items, value, caret, trigger, filter, open, onOpenChange, onSelect, block, children, className, classNames, strings: stringsOverride, }: SuggestionProps<T>): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `items` | 否 | `SuggestionItem[] \| ((info?: T \| undefined) => SuggestionItem[]) \| undefined` |
| `value` | 否 | `string \| undefined` |
| `caret` | 否 | `number \| undefined` |
| `trigger` | 否 | `string \| ((state: { value: string; caret: number; }) => TriggerQuery \| null) \| undefined` |
| `filter` | 否 | `((item: SuggestionItem, query: string) => boolean) \| undefined` |
| `open` | 否 | `boolean \| undefined` |
| `onOpenChange` | 否 | `((open: boolean) => void) \| undefined` |
| `onSelect` | 否 | `((value: string, item: SuggestionItem, context: SuggestionSelectContext \| undefined) => void) \| undefined` |
| `block` | 否 | `boolean \| undefined` |
| `children` | 是 | `(props: SuggestionRenderProps<T>) => ReactNode` |
| `className` | 否 | `string \| undefined` |
| `classNames` | 否 | `Partial<Record<SuggestionSemantic, string>> \| undefined` |
| `strings` | 否 | `Partial<SuggestionStrings> \| undefined` |

<!-- source-sha256: cde8ef6e8015419832cf95838b41dcc070817623d8b2d197a0d13b59be55bc2f; doc-sha256: f320870970c84a798596399d8c6fc4e526493f31c70f26c3b25195fbaa3d8201 -->

## ToolApprovalCard

审阅真实工具参数并明确允许或拒绝一个待处理调用。

从 `@openagentpack/kit-chat-ui` 导入 `ToolApprovalCard`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/tool-approval-card/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/tool-approval.mdx`。
[可编译示例](../examples/approval-card.tsx)

- 只有可操作的待审批请求允许做决定。
- 允许和拒绝直接提交，服务端按 Provider 状态再次校验。
- 提交失败或结果不确定时须刷新。submitted 只表示审批决定已提交。
- 调用方提供 submitApproval、refreshApprovals，以及可选的 stop。

```ts
export function ToolApprovalCard(props: ToolApprovalCardProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `approval` | 是 | `ChatToolApproval` |
| `onDecision` | 是 | `(decision: ToolApprovalDecision) => Promise<void>` |
| `onRefresh` | 是 | `() => Promise<void>` |
| `onStop` | 否 | `(() => void) \| undefined` |
| `onDenyAndDraft` | 否 | `((approval: ChatToolApproval) => Promise<void>) \| undefined` |
| `strings` | 否 | `Partial<ToolApprovalCardStrings> \| undefined` |

<!-- source-sha256: 9fd781893ba0bc0fd179605ca5a866618b66bd39076963be2c4bac164d6051bf; doc-sha256: 0ed0ea8507c3b049c5558fe45100f43d538921f59b59003e61972c174ca78237 -->

## ClarificationCard

在聊天输入区上方回答智能体提出的问答、单选或多选问题。

从 `@openagentpack/kit-chat-ui` 导入 `ClarificationCard`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/clarification-card/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/tool-approval.mdx`。
[可编译示例](../examples/clarification-card.tsx)

- 调用方传入已经核对的待答请求，按 request_event_id 保持组件身份。
- 可部分提交并确认未答题数，或跳过整组。
- 提交由 onResponse 回调执行，调用方法以 SDK 会话待办与回填接口为准。

```ts
export function ClarificationCard({ call, onResponse, strings: override, }: { call: ClarificationCall; onResponse: (response: ClarificationResponse) => Promise<void>; strings?: Partial<ClarificationCardStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `call` | 是 | `{ request_event_id: string; call_id: string; questions: { id: string; prompt: string; type: "text" \| "single" \| "multiple"; options?: { id: string; label: string; }[] \| undefined; allowOther?: boolean \| undefined; }[] \| null; session_thread_id?: string \| undefined; }` |
| `onResponse` | 是 | `(response: ClarificationResponse) => Promise<void>` |
| `strings` | 否 | `Partial<{ title: string; single: string; multiple: string; answer: string; other: string; otherAnswer: string; clear: string; note: string; skip: string; submit: string; sending: string; partialTitle: string; partialBody: string; back: string; invalid: string; error: string; empty: string; }> \| undefined` |

<!-- source-sha256: ec9a189a052d661731e110cf54c51fc963d89c7ca034c058387856a532e4a430; doc-sha256: 0ed0ea8507c3b049c5558fe45100f43d538921f59b59003e61972c174ca78237 -->

## ToolApprovalGroup

横向分页展示多个待审批工具，每次显示一张卡片。

从 `@openagentpack/kit-chat-ui` 导入 `ToolApprovalGroup`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/tool-approval-group/index.tsx`。
说明来自 `apps/storybook/content/docs/components/feedback/tool-approval.mdx`。
[可编译示例](../examples/approvals.tsx)

- 仅渲染当前项和 1/N 分页指示，决定当前项后自动前往下一个待审批项。
- 提交期间保留所选请求，提交成功后切换到剩余待审批项。
- approvals 为空时不渲染，回调与 ToolApprovalCard 相同。

```ts
export function ToolApprovalGroup({ approvals, onDecision, onDenyAndDraft, onRefresh, onStop, strings: stringsOverride, }: { approvals: ChatToolApproval[]; onDecision: (decision: ToolApprovalDecision) => Promise<void>; onDenyAndDraft?: (approval: ChatToolApproval) => Promise<void>; onRefresh: () => Promise<void>; onStop?: () => void; strings?: Partial<ToolApprovalGroupStrings>; }): JSX.Element | null;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `approvals` | 是 | `ChatToolApproval[]` |
| `onDecision` | 是 | `(decision: ToolApprovalDecision) => Promise<void>` |
| `onDenyAndDraft` | 否 | `((approval: ChatToolApproval) => Promise<void>) \| undefined` |
| `onRefresh` | 是 | `() => Promise<void>` |
| `onStop` | 否 | `(() => void) \| undefined` |
| `strings` | 否 | `Partial<ToolApprovalGroupStrings> \| undefined` |

<!-- source-sha256: b5261961eb532aa18c10717b090cbb28bacb015993154c4ae5675aa190c5c71e; doc-sha256: 0ed0ea8507c3b049c5558fe45100f43d538921f59b59003e61972c174ca78237 -->

## PlazaCard

展示一个广场条目，在打开 Agent 时通知调用方。

从 `@openagentpack/kit-chat-ui` 导入 `PlazaCard`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/plaza-card/index.tsx`。
说明来自 `apps/storybook/content/docs/components/plaza/plaza-card.mdx`。
[可编译示例](../examples/discovery-usage.tsx)

- onOpen 接收条目 slug，导航及会话选择由调用方负责。

```ts
export function PlazaCard({ entry, onOpen, strings: stringsOverride, variant, coverIndex, }: { entry: PlazaEntry; onOpen: (slug: string) => void; strings?: Partial<PlazaCardStrings>; variant?: "default" | "feature"; coverIndex?: number; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `entry` | 是 | `{ slug: string; display_name: string; suggested_prompts: string[]; capabilities: { streaming: boolean; fileUpload: boolean; artifacts: boolean; threads: boolean; reasoning: boolean; }; category: "data" \| "general" \| "writing" \| "coding" \| "other"; featured: boolean; stats: { mine: boolean; turns_30d: number; last_used_at?: string \| undefined; }; permission?: "read" \| "use" \| undefined; description?: string \| undefined; icon?: string \| undefined; opening_remarks?: string \| undefined; theme?: { accent?: string \| undefined; iconBackground?: string \| undefined; } \| undefined; }` |
| `onOpen` | 是 | `(slug: string) => void` |
| `strings` | 否 | `Partial<PlazaCardStrings> \| undefined` |
| `variant` | 否 | `"default" \| "feature" \| undefined` |
| `coverIndex` | 否 | `number \| undefined` |

<!-- source-sha256: 26b6416bbedb7ab568a60c30ae86b803d17c67eb152690e0abec388d95856561; doc-sha256: eed3a6b303cdeb52d8872533bb8f998868e0ee6b489c68dc54f5b0d50b99d354 -->

## CategoryTabs

受控选择广场分类或精选标签页。

从 `@openagentpack/kit-chat-ui` 导入 `CategoryTabs`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/category-tabs/index.tsx`。
说明来自 `apps/storybook/content/docs/components/plaza/category-tabs.mdx`。
[可编译示例](../examples/discovery-usage.tsx)

- 在传入分类的开头插入 featured。
- 分类数据可包含数量，当前界面只展示分类。

```ts
export function CategoryTabs({ categories, active, onChange, strings: stringsOverride, }: { categories: { id: PlazaCategory; name: string; count: number; }[]; active: PlazaTabId; onChange: (next: PlazaTabId) => void; strings?: Partial<CategoryTabsStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `categories` | 是 | `{ id: PlazaCategory; name: string; count: number; }[]` |
| `active` | 是 | `PlazaTabId` |
| `onChange` | 是 | `(next: PlazaTabId) => void` |
| `strings` | 否 | `Partial<CategoryTabsStrings> \| undefined` |

<!-- source-sha256: c742a84fccb85fc26fe937a8c257ee719cc34c07125b3bcf15d9ca39455fb0ec; doc-sha256: 057608242ca2569d98f84947377fd11e7c983781b5ba0cb29466712c789447a7 -->

## MeterBar

将额度用量展示为有界进度或不限量轨道。

从 `@openagentpack/kit-chat-ui` 导入 `MeterBar`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/meter-bar/index.tsx`。
说明来自 `apps/storybook/content/docs/components/plaza/meter-bar.mdx`。
[可编译示例](../examples/discovery-usage.tsx)

- 默认 unlimited=false、className=""。
- 填充限制在 0–100%，max 为非正数时不填充。

```ts
export function MeterBar({ value, max, unlimited, className, strings: stringsOverride, }: { value: number; max: number; unlimited?: boolean; className?: string; strings?: Partial<MeterBarStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `value` | 是 | `number` |
| `max` | 是 | `number` |
| `unlimited` | 否 | `boolean \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<MeterBarStrings> \| undefined` |

<!-- source-sha256: 778569f6551270386dbddbbc99b01714ee652d27cd68ea1a1b80b93e48e2702f; doc-sha256: 3dbf6d8bd368edc8f1b141f73342a21a5c7acd1648d2265cac01e857e991d767 -->

## ActivityHeatmap

展示调用方提供的每日活动及相对强度。

从 `@openagentpack/kit-chat-ui` 导入 `ActivityHeatmap`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/activity-heatmap/index.tsx`。
说明来自 `apps/storybook/content/docs/components/plaza/activity-heatmap.mdx`。
[可编译示例](../examples/discovery-usage.tsx)

- 保留输入顺序，日期字符串须唯一。
- 查询、排序和补齐缺失日期由调用方负责。

```ts
export function ActivityHeatmap({ days, strings: stringsOverride, }: { days: { day: string; turns: number; }[]; strings?: Partial<ActivityHeatmapStrings>; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `days` | 是 | `{ day: string; turns: number; }[]` |
| `strings` | 否 | `Partial<ActivityHeatmapStrings> \| undefined` |

<!-- source-sha256: aa81f47f0614d72dce971caa259f768e962f7efc4817d4030a4dbf2e659fb769; doc-sha256: e880992b0747553605b97120af39c7ee30f5eb6ea3e57faa6399b7cb06186220 -->

## SkillGlyph

渲染技能标签和建议条目共用的书本图标。

从 `@openagentpack/kit-chat-ui` 导入 `SkillGlyph`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/sender/index.tsx`。
说明来自 `apps/storybook/content/docs/components/express/suggestion.mdx`。
[可编译示例](../examples/prompts-suggestion.tsx)

- 装饰性 SVG 带 aria-hidden=true，尺寸和颜色由 className 指定。
- 可用作 Suggestion 条目图标，使自定义技能选择器与 Sender 的技能标签一致。

```ts
export function SkillGlyph({ className }: { className?: string; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `className` | 否 | `string \| undefined` |

<!-- source-sha256: 007b39fecac09d93121e4cabffc5501ff9de74bf31a5895df3209e0b6bf0da5e; doc-sha256: f320870970c84a798596399d8c6fc4e526493f31c70f26c3b25195fbaa3d8201 -->

## McpGlyph

渲染 MCP 标签和建议条目共用的扳手图标。

从 `@openagentpack/kit-chat-ui` 导入 `McpGlyph`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/sender/index.tsx`。
说明来自 `apps/storybook/content/docs/components/express/suggestion.mdx`。
[可编译示例](../examples/attachment-sender.tsx)

- 装饰性 SVG 带 aria-hidden=true，尺寸和颜色由 className 指定。
- 可用作 Suggestion 的 MCP 候选条目图标，与 Sender 的 @name 标记投影 chip 同形（ADR-0016）。

```ts
export function McpGlyph({ className }: { className?: string; }): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `className` | 否 | `string \| undefined` |

<!-- source-sha256: 007b39fecac09d93121e4cabffc5501ff9de74bf31a5895df3209e0b6bf0da5e; doc-sha256: f320870970c84a798596399d8c6fc4e526493f31c70f26c3b25195fbaa3d8201 -->

## ArchiveIcon

渲染用于归档操作的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `ArchiveIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)


```ts
export function ArchiveIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## ArrowsDiagonalIcon

渲染对角向外双箭头形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `ArrowsDiagonalIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function ArrowsDiagonalIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## ArrowsDiagonalMinimize2Icon

渲染对角向内双箭头形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `ArrowsDiagonalMinimize2Icon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function ArrowsDiagonalMinimize2Icon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## BookIcon

渲染打开书本形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `BookIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function BookIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## BrainIcon

渲染大脑形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `BrainIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function BrainIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## BrandBilibiliIcon

渲染 Bilibili 电视形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `BrandBilibiliIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function BrandBilibiliIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## BrandGithubIcon

渲染 GitHub 品牌标志形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `BrandGithubIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function BrandGithubIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## CircleCheckFilledIcon

渲染实心圆内对勾的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `CircleCheckFilledIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。
- 实心图标：执行过程完成态由调用方显式传主文字色，非成功语义色。

```ts
export function CircleCheckFilledIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## CircleCheckIcon

渲染圆圈内的描边对勾图标。

从 `@openagentpack/kit-chat-ui` 导入 `CircleCheckIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)


```ts
export function CircleCheckIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## CircleXIcon

渲染圆圈内的描边叉号图标。

从 `@openagentpack/kit-chat-ui` 导入 `CircleXIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)


```ts
export function CircleXIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## ClipboardIcon

渲染剪贴板形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `ClipboardIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)


```ts
export function ClipboardIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## CodeIcon

渲染尖括号代码形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `CodeIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function CodeIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## CopyIcon

渲染双层卡片复制形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `CopyIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function CopyIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## DownloadIcon

渲染向下箭头与托盘形状的单色下载图标。

从 `@openagentpack/kit-chat-ui` 导入 `DownloadIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function DownloadIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## EditIcon

渲染编辑笔与底框形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `EditIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function EditIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## ExitFullscreenIcon

渲染用于退出全屏的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `ExitFullscreenIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)


```ts
export function ExitFullscreenIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## FileDescriptionIcon

渲染带文字行的文档形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `FileDescriptionIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function FileDescriptionIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## InfoIcon

渲染用于提示说明的单色信息图标。

从 `@openagentpack/kit-chat-ui` 导入 `InfoIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)


```ts
export function InfoIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## LayoutSidebarRightCollapseIcon

渲染右侧栏收起形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `LayoutSidebarRightCollapseIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function LayoutSidebarRightCollapseIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## PackageIcon

渲染立体包裹形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `PackageIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function PackageIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## PaperclipIcon

渲染回形针形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `PaperclipIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function PaperclipIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## PinnedIcon

渲染用于标记置顶状态的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `PinnedIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)


```ts
export function PinnedIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## PlayerPlayIcon

渲染播放三角形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `PlayerPlayIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function PlayerPlayIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## PreviewIcon

渲染眼睛形状的单色预览图标。

从 `@openagentpack/kit-chat-ui` 导入 `PreviewIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function PreviewIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## RefreshIcon

渲染循环箭头形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `RefreshIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function RefreshIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## SearchIcon

渲染放大镜形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `SearchIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function SearchIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## SettingsIcon

渲染齿轮形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `SettingsIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function SettingsIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## TextRecognitionIcon

渲染取景框与文字行形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `TextRecognitionIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function TextRecognitionIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## ToolIcon

渲染扳手形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `ToolIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function ToolIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## TrashIcon

渲染垃圾桶形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `TrashIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。
- 源文件的语义色（红）已归一，删除等危险操作请显式传 color="var(--kit-danger)"。

```ts
export function TrashIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## WorldIcon

渲染地球经纬线形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `WorldIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function WorldIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## XIcon

渲染交叉关闭形状的单色图标。

从 `@openagentpack/kit-chat-ui` 导入 `XIcon`。
公开入口为 `packages/chat-ui/src/index.ts`，声明位于 `packages/chat-ui/src/components/icons/index.tsx`。
说明来自 `apps/storybook/content/docs/components/basic/icons.mdx`。
[可编译示例](../examples/icons.tsx)

- size 设置宽高，默认 16；color 落 style.color，经 currentColor 染色，默认继承父级文字色。
- 源 SVG 放 scripts/kit/icons/（源不入库），经 pnpm gen:icons 生成 React 与 Vue 组件；生成器把色值统一归一为 currentColor。

```ts
export function XIcon({ size, color, style, ...rest }: IconProps): JSX.Element;
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |

<!-- source-sha256: d3d8e0390296d3a45c09973171921966401daba2bc4af3560aa297698c6d1785; doc-sha256: 5d27c45c2dc0e5f029dfce1bdffd05295933cf8aeefb077e6dbec5d7e921be1e -->

## 相关类型

以下公开类型可供离线查阅。

### ActionsClickInfo

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ActionsClickInfo } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `key` | 是 | `string` |
| `item` | 是 | `ActionsItem` |
| `domEvent` | 是 | `MouseEvent<HTMLButtonElement, globalThis.MouseEvent>` |


### ActionsCopyProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ActionsCopyProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `text` | 是 | `string` |
| `onCopy` | 否 | `((text: string) => void \| Promise<void>) \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `label` | 否 | `string \| undefined` |
| `iconOnly` | 否 | `boolean \| undefined` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |


### ActionsFeedbackProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ActionsFeedbackProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `value` | 是 | `ActionsFeedbackValue` |
| `onChange` | 是 | `(value: ActionsFeedbackValue) => void` |
| `disabled` | 否 | `boolean \| undefined` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |


### ActionsFeedbackValue

来自 `@openagentpack/kit-chat-ui`。

```ts
export type ActionsFeedbackValue = "default" | "like" | "dislike";
```



### ActionsItem

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ActionsItem } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `key` | 是 | `string` |
| `label` | 是 | `ReactNode` |
| `icon` | 否 | `ReactNode` |
| `disabled` | 否 | `boolean \| undefined` |
| `danger` | 否 | `boolean \| undefined` |
| `onItemClick` | 否 | `((info: ActionsClickInfo) => void) \| undefined` |
| `subItems` | 否 | `ActionsItem[] \| undefined` |


### ActionsProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ActionsProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `items` | 否 | `ActionsItem[] \| undefined` |
| `onClick` | 否 | `((info: ActionsClickInfo) => void) \| undefined` |
| `children` | 否 | `ReactNode` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `aria-label` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |


### ActionsRegenerateProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ActionsRegenerateProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `onRegenerate` | 否 | `(() => void) \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `variant` | 否 | `ActionsVariant \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<ActionsStrings> \| undefined` |


### ActionsStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ActionsStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `listAriaLabel` | 是 | `string` |
| `copy` | 是 | `string` |
| `copying` | 是 | `string` |
| `copied` | 是 | `string` |
| `copyFailed` | 是 | `string` |
| `copyFailedRetry` | 是 | `string` |
| `feedbackAriaLabel` | 是 | `string` |
| `like` | 是 | `string` |
| `dislike` | 是 | `string` |
| `regenerate` | 是 | `string` |


### ActionsVariant

来自 `@openagentpack/kit-chat-ui`。

```ts
export type ActionsVariant = "borderless" | "outlined" | "filled";
```



### ActivityHeatmapStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ActivityHeatmapStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `empty` | 是 | `string` |
| `day` | 是 | `string` |
| `join` | 是 | `string` |
| `less` | 是 | `string` |
| `more` | 是 | `string` |


### AgentHeaderProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AgentHeaderProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `agent` | 是 | `{ slug: string; display_name: string; suggested_prompts: string[]; capabilities: { streaming: boolean; fileUpload: boolean; artifacts: boolean; threads: boolean; reasoning: boolean; }; category: "data" \| "general" \| "writing" \| "coding" \| "other"; featured: boolean; permission?: "read" \| "use" \| undefined; description?: string \| undefined; icon?: string \| undefined; opening_remarks?: string \| undefined; theme?: { accent?: string \| undefined; iconBackground?: string \| undefined; } \| undefined; } \| null` |
| `agents` | 否 | `{ slug: string; display_name: string; suggested_prompts: string[]; capabilities: { streaming: boolean; fileUpload: boolean; artifacts: boolean; threads: boolean; reasoning: boolean; }; category: "data" \| "general" \| "writing" \| "coding" \| "other"; featured: boolean; permission?: "read" \| "use" \| undefined; description?: string \| undefined; icon?: string \| undefined; opening_remarks?: string \| undefined; theme?: { accent?: string \| undefined; iconBackground?: string \| undefined; } \| undefined; }[] \| undefined` |
| `onPickAgent` | 否 | `((slug: string) => void) \| undefined` |
| `leading` | 否 | `ReactNode` |
| `compact` | 否 | `boolean \| undefined` |
| `actions` | 否 | `ReactNode` |
| `onNewSession` | 否 | `(() => void) \| undefined` |
| `strings` | 否 | `Partial<AgentHeaderStrings> \| undefined` |


### AgentHeaderStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AgentHeaderStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `noAgent` | 是 | `string` |
| `switchAgent` | 是 | `string` |
| `newSession` | 是 | `string` |


### ArtifactDescriptor

来自 `@openagentkit/sdk/protocol`。

```ts
import type { ArtifactDescriptor } from "@openagentkit/sdk/protocol";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `file_id` | 是 | `string` |
| `filename` | 否 | `string \| undefined` |
| `content_type` | 否 | `string \| undefined` |
| `size` | 否 | `number \| undefined` |


### AsidePanelProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AsidePanelProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `ReactNode` |
| `closeButton` | 否 | `ReactNode` |
| `collapsedSections` | 否 | `ReadonlySet<string> \| undefined` |
| `onSectionToggle` | 否 | `((sectionId: string, open: boolean) => void) \| undefined` |
| `children` | 是 | `ReactNode` |


### AsidePanelSectionProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AsidePanelSectionProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `ReactNode` |
| `count` | 否 | `number \| undefined` |
| `divider` | 否 | `boolean \| undefined` |
| `collapsible` | 否 | `boolean \| undefined` |
| `defaultOpen` | 否 | `boolean \| undefined` |
| `sectionId` | 否 | `string \| undefined` |
| `indicator` | 否 | `boolean \| undefined` |
| `scrollable` | 否 | `boolean \| undefined` |
| `children` | 否 | `ReactNode` |
| `className` | 否 | `string \| undefined` |


### AsideToggleProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AsideToggleProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `open` | 是 | `boolean` |
| `onToggle` | 是 | `() => void` |
| `openLabel` | 是 | `string` |
| `closeLabel` | 是 | `string` |
| `className` | 否 | `string \| undefined` |


### AttachmentFileCardProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AttachmentFileCardProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `item` | 是 | `AttachmentItem` |
| `onRemove` | 否 | `((item: AttachmentItem) => void) \| undefined` |
| `onRetry` | 否 | `(() => void) \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `exiting` | 否 | `boolean \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<AttachmentsStrings> \| undefined` |


### AttachmentItem

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AttachmentItem } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `uid` | 是 | `string` |
| `name` | 是 | `string` |
| `size` | 否 | `number \| undefined` |
| `type` | 否 | `string \| undefined` |
| `status` | 否 | `"error" \| "done" \| "uploading" \| undefined` |
| `percent` | 否 | `number \| undefined` |
| `thumbUrl` | 否 | `string \| undefined` |
| `description` | 否 | `ReactNode` |


### AttachmentRef

来自 `@openagentkit/sdk/protocol`。

```ts
export type AttachmentRef = { file_id: string; filename?: string | undefined; mount_path?: string | undefined; size?: number | undefined; };
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `file_id` | 是 | `string` |
| `filename` | 否 | `string \| undefined` |
| `mount_path` | 否 | `string \| undefined` |
| `size` | 否 | `number \| undefined` |


### AttachmentsPlaceholder

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AttachmentsPlaceholder } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `icon` | 否 | `ReactNode` |
| `title` | 否 | `ReactNode` |
| `description` | 否 | `ReactNode` |


### AttachmentsProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AttachmentsProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `items` | 否 | `AttachmentItem[] \| undefined` |
| `onSelectFiles` | 否 | `((files: File[]) => void) \| undefined` |
| `onPick` | 否 | `(() => void) \| undefined` |
| `onRemove` | 否 | `((item: AttachmentItem) => void) \| undefined` |
| `onRetry` | 否 | `(() => void) \| undefined` |
| `accept` | 否 | `string \| undefined` |
| `multiple` | 否 | `boolean \| undefined` |
| `maxCount` | 否 | `number \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `overflow` | 否 | `"wrap" \| "scrollX" \| "scrollY" \| undefined` |
| `placeholder` | 否 | `AttachmentsPlaceholder \| ((type: "inline" \| "drop") => AttachmentsPlaceholder) \| undefined` |
| `getDropContainer` | 否 | `(() => HTMLElement \| null \| undefined) \| undefined` |
| `className` | 否 | `string \| undefined` |
| `classNames` | 否 | `Partial<Record<AttachmentsSemantic, string>> \| undefined` |
| `strings` | 否 | `Partial<AttachmentsStrings> \| undefined` |


### AttachmentsRef

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AttachmentsRef } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `nativeElement` | 是 | `HTMLDivElement \| null` |
| `select` | 是 | `() => void` |


### AttachmentsSemantic

来自 `@openagentpack/kit-chat-ui`。

```ts
export type AttachmentsSemantic = "placeholder" | "root" | "list" | "item" | "drop";
```



### AttachmentsStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { AttachmentsStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `inlineTitle` | 是 | `string` |
| `inlineDescription` | 是 | `string` |
| `dropTitle` | 是 | `string` |
| `uploading` | 是 | `string` |
| `uploadingPercent` | 是 | `string` |
| `progressAria` | 是 | `string` |
| `uploadFailed` | 是 | `string` |
| `retryAria` | 是 | `string` |
| `removeAria` | 是 | `string` |
| `addFile` | 是 | `string` |


### CategoryTabsStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { CategoryTabsStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `all` | 是 | `string` |
| `aria` | 是 | `string` |


### ChatAgentThread

来自 `@openagentkit/sdk/chat`。

```ts
import type { ChatAgentThread } from "@openagentkit/sdk/chat";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `id` | 是 | `string` |
| `name` | 是 | `string` |
| `task` | 否 | `string \| undefined` |
| `status` | 是 | `string \| null` |
| `createdAt` | 否 | `string \| undefined` |
| `endedAt` | 否 | `string \| undefined` |
| `messages` | 是 | `ChatMessage[]` |
| `loading` | 是 | `boolean` |
| `error` | 是 | `string \| null` |
| `nextPageToken` | 是 | `string \| null` |
| `historyAvailable` | 是 | `boolean` |
| `loaded` | 是 | `boolean` |


### ChatMessage

来自 `@openagentkit/sdk/messages`。

```ts
import type { ChatMessage } from "@openagentkit/sdk/messages";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `id` | 是 | `string` |
| `role` | 是 | `"user" \| "assistant"` |
| `parts` | 是 | `MessagePart[]` |
| `status` | 是 | `MessageStatus` |
| `threadId` | 否 | `string \| undefined` |
| `createdAt` | 否 | `string \| undefined` |
| `clientMessageId` | 否 | `string \| undefined` |


### ChatMultiAgent

来自 `@openagentkit/sdk/chat`。

```ts
import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `selectedThreadId` | 是 | `string \| null` |
| `threads` | 是 | `ChatAgentThread[]` |
| `loading` | 是 | `boolean` |
| `error` | 是 | `string \| null` |
| `selectThread` | 是 | `(id: string \| null) => void` |
| `refreshThreads` | 是 | `() => Promise<void>` |
| `loadThreadEvents` | 是 | `(id: string, options?: { more?: boolean; retry?: boolean; }) => Promise<void>` |


### ChatStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ChatStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `sending` | 是 | `string` |
| `awaitingApproval` | 是 | `string` |
| `backToBottom` | 是 | `string` |


### ChatToolApproval

来自 `@openagentkit/sdk/chat`。

```ts
export type ChatToolApproval = Omit<{ batch_id: string; call_id: string; request_event_id: string | null; name: string; arguments: unknown; tool_type: string; actionable: boolean; write_target?: { location: "local" | "cloud" | "none" | "confirm"; path?: string | undefined; source?: "inferred" | undefined; } | undefined; write_blocked?: boolean | undefined; server_label?: string | undefined; session_thread_id?: string | undefined; status?: "pending" | "submitted" | "uncertain" | undefined; result?: "allow" | "deny" | undefined; }, "status"> & { status: "pending" | "submitting" | "submitted" | "uncertain" | "stale"; };
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `write_target` | 否 | `{ location: "local" \| "cloud" \| "none" \| "confirm"; path?: string \| undefined; source?: "inferred" \| undefined; } \| undefined` |
| `batch_id` | 是 | `string` |
| `write_blocked` | 否 | `boolean \| undefined` |
| `call_id` | 是 | `string` |
| `request_event_id` | 是 | `string \| null` |
| `name` | 是 | `string` |
| `arguments` | 是 | `unknown` |
| `tool_type` | 是 | `string` |
| `server_label` | 否 | `string \| undefined` |
| `session_thread_id` | 否 | `string \| undefined` |
| `actionable` | 是 | `boolean` |
| `result` | 否 | `"allow" \| "deny" \| undefined` |
| `status` | 是 | `"pending" \| "submitted" \| "uncertain" \| "submitting" \| "stale"` |


### ClarificationCall

来自 `@openagentkit/sdk/protocol`。

```ts
export type ClarificationCall = { request_event_id: string; call_id: string; questions: { id: string; prompt: string; type: "text" | "single" | "multiple"; options?: { id: string; label: string; }[] | undefined; allowOther?: boolean | undefined; }[] | null; session_thread_id?: string | undefined; };
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `request_event_id` | 是 | `string` |
| `call_id` | 是 | `string` |
| `questions` | 是 | `{ id: string; prompt: string; type: "text" \| "single" \| "multiple"; options?: { id: string; label: string; }[] \| undefined; allowOther?: boolean \| undefined; }[] \| null` |
| `session_thread_id` | 否 | `string \| undefined` |


### ClarificationCardStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
export type ClarificationCardStrings = { title: string; single: string; multiple: string; answer: string; other: string; otherAnswer: string; clear: string; note: string; skip: string; submit: string; sending: string; partialTitle: string; partialBody: string; back: string; invalid: string; error: string; empty: string; };
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `string` |
| `single` | 是 | `string` |
| `multiple` | 是 | `string` |
| `answer` | 是 | `string` |
| `other` | 是 | `string` |
| `otherAnswer` | 是 | `string` |
| `clear` | 是 | `string` |
| `note` | 是 | `string` |
| `skip` | 是 | `string` |
| `submit` | 是 | `string` |
| `sending` | 是 | `string` |
| `partialTitle` | 是 | `string` |
| `partialBody` | 是 | `string` |
| `back` | 是 | `string` |
| `invalid` | 是 | `string` |
| `error` | 是 | `string` |
| `empty` | 是 | `string` |


### ClarificationResponse

来自 `@openagentkit/sdk/protocol`。

```ts
export type ClarificationResponse = { request_event_id: string; call_id: string; status: "submitted" | "skipped"; answers: { questionId: string; optionIds?: string[] | undefined; text?: string | undefined; other?: string | undefined; }[]; note?: string | undefined; };
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `request_event_id` | 是 | `string` |
| `call_id` | 是 | `string` |
| `status` | 是 | `"submitted" \| "skipped"` |
| `answers` | 是 | `{ questionId: string; optionIds?: string[] \| undefined; text?: string \| undefined; other?: string \| undefined; }[]` |
| `note` | 否 | `string \| undefined` |


### CodeHighlighterProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { CodeHighlighterProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `children` | 是 | `string` |
| `lang` | 否 | `string \| undefined` |
| `header` | 否 | `ReactNode \| (() => ReactNode)` |
| `copyable` | 否 | `boolean \| undefined` |
| `showLineNumbers` | 否 | `boolean \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<CodeHighlighterStrings> \| undefined` |


### CodeHighlighterStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { CodeHighlighterStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `blockAria` | 是 | `string` |
| `copyCode` | 是 | `string` |
| `contentAria` | 是 | `string` |


### ConfirmDialogStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ConfirmDialogStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `confirm` | 是 | `string` |
| `cancel` | 是 | `string` |
| `close` | 是 | `string` |


### ConnectionState

来自 `@openagentkit/sdk/chat`。

```ts
export type ConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting";
```



### DeployPromoCardProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { DeployPromoCardProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `mascotSrc` | 是 | `string` |
| `title` | 是 | `string` |
| `description` | 是 | `string` |
| `actionLabel` | 是 | `string` |
| `onAction` | 是 | `() => void` |
| `onGithub` | 否 | `(() => void) \| undefined` |
| `dismissedKey` | 否 | `string \| undefined` |
| `ariaLabel` | 否 | `string \| undefined` |
| `githubAriaLabel` | 否 | `string \| undefined` |
| `closeAriaLabel` | 否 | `string \| undefined` |
| `className` | 否 | `string \| undefined` |


### ErrorStateStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ErrorStateStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `heading` | 是 | `string` |
| `retry` | 是 | `string` |


### ExecutionGroupStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ExecutionGroupStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `running` | 是 | `string` |
| `failed` | 是 | `string` |
| `interrupted` | 是 | `string` |
| `done` | 是 | `string` |
| `aria` | 是 | `string` |
| `thinking` | 否 | `string \| undefined` |
| `reading` | 否 | `string \| undefined` |
| `writing` | 否 | `string \| undefined` |
| `searching` | 否 | `string \| undefined` |
| `command` | 否 | `string \| undefined` |
| `processing` | 否 | `string \| undefined` |
| `answer` | 否 | `string \| undefined` |
| `confirm` | 否 | `string \| undefined` |
| `connect` | 否 | `string \| undefined` |
| `resend` | 否 | `string \| undefined` |
| `paused` | 否 | `string \| undefined` |
| `checking` | 否 | `string \| undefined` |
| `unknown` | 否 | `string \| undefined` |
| `receipt` | 否 | `string \| undefined` |
| `verify` | 否 | `string \| undefined` |
| `submitting` | 否 | `string \| undefined` |
| `submitted` | 否 | `string \| undefined` |
| `denied` | 否 | `string \| undefined` |
| `uncertain` | 否 | `string \| undefined` |
| `stale` | 否 | `string \| undefined` |
| `failureCount` | 否 | `string \| undefined` |
| `stopped` | 否 | `string \| undefined` |
| `viewProcess` | 否 | `string \| undefined` |
| `viewThinking` | 否 | `string \| undefined` |


### FileCardProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { FileCardProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `name` | 是 | `string` |
| `type` | 否 | `string \| undefined` |
| `src` | 否 | `string \| undefined` |
| `description` | 否 | `ReactNode` |
| `loading` | 否 | `boolean \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `onClick` | 否 | `(() => void) \| undefined` |
| `onDownload` | 否 | `(() => void) \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<FileCardStrings> \| undefined` |


### FileCardStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { FileCardStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `types` | 是 | `{ spreadsheet: string; image: string; audio: string; video: string; text: string; archive: string; }` |
| `loading` | 是 | `string` |
| `open` | 是 | `string` |
| `download` | 是 | `string` |


### FileTypeIconName

来自 `@openagentpack/kit-chat-ui`。

```ts
export type FileTypeIconName = "file" | "url" | "key" | "audio" | "img" | "video" | "go" | "css" | "doc" | "docx" | "js" | "json" | "md" | "pdf" | "ppt" | "pptx" | "py" | "sql" | "ts" | "txt" | "xls" | "xlsx" | "xml" | "yaml" | "zip";
```



### IconProps

来自 `@openagentpack/kit-chat-ui`。

```ts
export type IconProps = SVGProps<SVGSVGElement> & { size?: number | string; color?: string; };
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `color` | 否 | `string \| undefined` |
| `size` | 否 | `string \| number \| undefined` |


### KitLocale

来自 `@openagentpack/kit-chat-ui`。

```ts
export type KitLocale = "zh-CN" | "en";
```



### KitStringTable

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { KitStringTable } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `zh-CN` | 是 | `T` |
| `en` | 是 | `T` |


### LayoutAsideControls

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { LayoutAsideControls } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `closeButton` | 是 | `ReactNode` |


### LayoutProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { LayoutProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `sidebar` | 否 | `ReactNode \| ((controls: LayoutSidebarControls) => ReactNode)` |
| `header` | 否 | `((menuToggle: ReactNode) => ReactNode) \| undefined` |
| `mobileTitle` | 否 | `ReactNode` |
| `sidebarLabel` | 否 | `string \| undefined` |
| `dialogs` | 否 | `ReactNode` |
| `aside` | 否 | `ReactNode \| ((controls: LayoutAsideControls) => ReactNode)` |
| `asideOpen` | 否 | `boolean \| undefined` |
| `asideLabel` | 否 | `string \| undefined` |
| `onAsideOpenChange` | 否 | `((open: boolean) => void) \| undefined` |
| `fitViewport` | 否 | `boolean \| undefined` |
| `children` | 是 | `ReactNode` |
| `strings` | 否 | `Partial<LayoutStrings> \| undefined` |


### LayoutSidebarControls

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { LayoutSidebarControls } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `closeSidebar` | 是 | `() => void` |
| `closeButton` | 是 | `ReactNode` |


### LayoutStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { LayoutStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `closeAria` | 是 | `string` |
| `openAria` | 是 | `string` |
| `sidebarLabel` | 是 | `string` |
| `asideLabel` | 是 | `string` |


### MarkdownStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MarkdownStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `table` | 是 | `string` |
| `scrollHint` | 是 | `string` |


### MarkdownVariant

来自 `@openagentpack/kit-chat-ui`。

```ts
export type MarkdownVariant = "default" | "prose" | "thinking";
```



### MermaidProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MermaidProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `children` | 是 | `string` |
| `header` | 否 | `ReactNode` |
| `className` | 否 | `string \| undefined` |
| `defaultRenderType` | 否 | `"code" \| "image" \| undefined` |
| `copyable` | 否 | `boolean \| undefined` |
| `streaming` | 否 | `boolean \| undefined` |
| `onRenderTypeChange` | 否 | `((value: "image" \| "code") => void) \| undefined` |
| `strings` | 否 | `Partial<MermaidStrings> \| undefined` |


### MermaidStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MermaidStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `header` | 是 | `string` |
| `chart` | 是 | `string` |
| `source` | 是 | `string` |
| `copySource` | 是 | `string` |
| `resourceNotice` | 是 | `string` |
| `streamingNotice` | 是 | `string` |
| `renderError` | 是 | `string` |
| `rerender` | 是 | `string` |
| `rendering` | 是 | `string` |


### MessageAnchorItem

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MessageAnchorItem } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `id` | 否 | `string \| undefined` |
| `label` | 是 | `string` |
| `summary` | 否 | `string \| undefined` |


### MessageAnchorRailStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MessageAnchorRailStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `toolsCount` | 是 | `string` |
| `attachmentMessage` | 是 | `string` |
| `newTurn` | 是 | `string` |
| `railAria` | 是 | `string` |
| `turnAria` | 是 | `string` |


### MessageHeaderProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MessageHeaderProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `avatar` | 否 | `ReactNode` |
| `avatarUrl` | 否 | `string \| undefined` |
| `name` | 否 | `ReactNode` |
| `time` | 否 | `ReactNode` |
| `className` | 否 | `string \| undefined` |


### MessageInput

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MessageInput } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `ReactNode` |
| `children` | 否 | `ReactNode` |
| `actions` | 否 | `ReactNode` |
| `description` | 否 | `ReactNode` |
| `closable` | 否 | `boolean \| undefined` |
| `duration` | 否 | `number \| undefined` |


### MessageItem

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MessageItem } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `id` | 是 | `string` |
| `type` | 是 | `MessageType` |
| `title` | 是 | `ReactNode` |
| `children` | 否 | `ReactNode` |
| `actions` | 否 | `ReactNode` |
| `description` | 否 | `ReactNode` |
| `closable` | 否 | `boolean \| undefined` |
| `duration` | 否 | `number \| undefined` |


### MessageListRef

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MessageListRef } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `scrollToBottom` | 是 | `() => void` |
| `scrollToApprovals` | 是 | `() => void` |
| `dockResized` | 是 | `(delta: number) => void` |


### MessageListSkeletonStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MessageListSkeletonStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `loading` | 是 | `string` |


### MessageListStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MessageListStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `threadIntro` | 是 | `string` |
| `backToBottom` | 是 | `string` |
| `listAriaLabel` | 是 | `string` |


### MessagePart

来自 `@openagentkit/sdk/messages`。

```ts
export type MessagePart = ({ type: "text"; text: string; } | { type: "reasoning"; text: string; status?: "streaming" | "done" | "failed" | "interrupted"; startedAt?: string; } | { type: "tool"; toolId: string; toolRequest?: { kind: "function_call" | "tool_call" | "mcp_call"; threadId: string; eventId?: string; }; approvalStatus?: "pending" | "submitting" | "submitted" | "denied" | "uncertain" | "stale"; toolSource?: "local" | "cloud"; extensionLabel?: string; catalogThread?: string; name: string; status: "running" | "done" | "error"; input?: unknown; output?: unknown; startedAt?: string; endedAt?: string; } | { type: "artifact"; artifact: ArtifactDescriptor; } | { type: "attachment"; file: AttachmentRef; } | { type: "status"; text: string; } | { type: "sub-agent"; threadId: string; } | { type: "unknown"; label: string; value: unknown; }) & { id?: string; };
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `type` | 是 | `"unknown" \| "text" \| "status" \| "reasoning" \| "tool" \| "artifact" \| "attachment" \| "sub-agent"` |
| `id` | 否 | `string \| undefined` |


### MessageStatus

来自 `@openagentkit/sdk/messages`。

```ts
export type MessageStatus = "pending" | "streaming" | "failed" | "done" | "interrupted";
```



### MessageStore

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MessageStore } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `push` | 是 | `(type: MessageType, input: MessageInput) => string` |
| `dismiss` | 是 | `(id: string) => void` |
| `subscribe` | 是 | `(listener: () => void) => () => void` |
| `getSnapshot` | 是 | `() => MessageItem[]` |


### MessageStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MessageStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `sending` | 是 | `string` |
| `sendFailed` | 是 | `string` |
| `generationFailed` | 是 | `string` |
| `awaitingClarification` | 是 | `string` |
| `clarificationAnswered` | 是 | `string` |
| `clarificationNote` | 是 | `string` |
| `clarificationChoiceSeparator` | 是 | `string` |
| `interrupted` | 是 | `string` |
| `unrecognizedPrefix` | 是 | `string` |
| `serializeFallback` | 是 | `string` |
| `actionsAriaLabel` | 是 | `string` |
| `regenerate` | 是 | `string` |
| `showMore` | 是 | `string` |
| `collapse` | 是 | `string` |


### MessageType

来自 `@openagentpack/kit-chat-ui`。

```ts
export type MessageType = "success" | "error";
```



### MeterBarStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { MeterBarStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `unlimited` | 是 | `string` |
| `used` | 是 | `string` |


### ModelSelectorOption

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ModelSelectorOption } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `id` | 是 | `string` |
| `name` | 是 | `string` |
| `description` | 否 | `string \| undefined` |
| `tags` | 否 | `string[] \| undefined` |
| `vision` | 否 | `boolean \| undefined` |
| `icon` | 否 | `ReactNode` |


### ModelSelectorProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ModelSelectorProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `value` | 是 | `string` |
| `onChange` | 是 | `(id: string) => void` |
| `modes` | 否 | `readonly ModelSelectorOption[] \| undefined` |
| `models` | 否 | `readonly ModelSelectorOption[] \| undefined` |
| `strings` | 否 | `Partial<ModelSelectorStrings> \| undefined` |
| `open` | 否 | `boolean \| undefined` |


### ModelSelectorStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ModelSelectorStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `triggerAria` | 是 | `string` |
| `smartModes` | 是 | `string` |
| `recommended` | 是 | `string` |
| `vision` | 是 | `string` |


### NotificationInput

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { NotificationInput } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `variant` | 否 | `"error" \| undefined` |
| `title` | 是 | `string` |
| `description` | 否 | `string \| undefined` |
| `duration` | 否 | `number \| undefined` |


### NotificationItem

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { NotificationItem } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `id` | 是 | `string` |
| `variant` | 是 | `"error"` |
| `title` | 是 | `string` |
| `description` | 否 | `string \| undefined` |


### NotificationStore

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { NotificationStore } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `push` | 是 | `(input: NotificationInput) => string` |
| `dismiss` | 是 | `(id: string) => void` |
| `subscribe` | 是 | `(listener: () => void) => () => void` |
| `getSnapshot` | 是 | `() => NotificationItem[]` |


### NotificationStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { NotificationStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `close` | 是 | `string` |


### NotificationVariant

来自 `@openagentpack/kit-chat-ui`。

```ts
export type NotificationVariant = "error";
```



### PlazaCardStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { PlazaCardStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `categories` | 是 | `{ general: string; writing: string; coding: string; data: string; other: string; }` |
| `capabilities` | 是 | `{ streaming: string; fileUpload: string; artifacts: string; threads: string; reasoning: string; }` |
| `usedToday` | 是 | `string` |
| `usedYesterday` | 是 | `string` |
| `usedDaysAgo` | 是 | `string` |
| `featured` | 是 | `string` |
| `mine` | 是 | `string` |
| `noDescription` | 是 | `string` |
| `tryAsk` | 是 | `string` |
| `turns30dPrefix` | 是 | `string` |
| `turns30dSuffix` | 是 | `string` |
| `turns30dTooltip` | 是 | `string` |
| `start` | 是 | `string` |
| `view` | 是 | `string` |


### PlazaCategory

来自 `@openagentkit/sdk/protocol`。

```ts
export type PlazaCategory = "data" | "general" | "writing" | "coding" | "other";
```



### PlazaEntry

来自 `@openagentkit/sdk/protocol`。

```ts
export type PlazaEntry = { slug: string; display_name: string; suggested_prompts: string[]; capabilities: { streaming: boolean; fileUpload: boolean; artifacts: boolean; threads: boolean; reasoning: boolean; }; category: "data" | "general" | "writing" | "coding" | "other"; featured: boolean; stats: { mine: boolean; turns_30d: number; last_used_at?: string | undefined; }; permission?: "read" | "use" | undefined; description?: string | undefined; icon?: string | undefined; opening_remarks?: string | undefined; theme?: { accent?: string | undefined; iconBackground?: string | undefined; } | undefined; };
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `slug` | 是 | `string` |
| `display_name` | 是 | `string` |
| `suggested_prompts` | 是 | `string[]` |
| `capabilities` | 是 | `{ streaming: boolean; fileUpload: boolean; artifacts: boolean; threads: boolean; reasoning: boolean; }` |
| `category` | 是 | `"data" \| "general" \| "writing" \| "coding" \| "other"` |
| `featured` | 是 | `boolean` |
| `stats` | 是 | `{ mine: boolean; turns_30d: number; last_used_at?: string \| undefined; }` |
| `permission` | 否 | `"read" \| "use" \| undefined` |
| `description` | 否 | `string \| undefined` |
| `icon` | 否 | `string \| undefined` |
| `opening_remarks` | 否 | `string \| undefined` |
| `theme` | 否 | `{ accent?: string \| undefined; iconBackground?: string \| undefined; } \| undefined` |


### PlazaTabId

来自 `@openagentpack/kit-chat-ui`。

```ts
export type PlazaTabId = "data" | "general" | "writing" | "coding" | "other" | "all";
```



### ProcessingIndicatorStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ProcessingIndicatorStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `processing` | 是 | `string` |


### PromptDialogProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { PromptDialogProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `string` |
| `initialValue` | 否 | `string \| undefined` |
| `placeholder` | 否 | `string \| undefined` |
| `busy` | 否 | `boolean \| undefined` |
| `onConfirm` | 是 | `(value: string) => void` |
| `onCancel` | 是 | `() => void` |
| `strings` | 否 | `Partial<PromptDialogStrings> \| undefined` |


### PromptDialogStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { PromptDialogStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `confirm` | 是 | `string` |
| `cancel` | 是 | `string` |
| `inputAria` | 是 | `string` |


### PromptsItem

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { PromptsItem } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `children` | 否 | `PromptsItemBase[] \| undefined` |
| `key` | 是 | `string` |
| `icon` | 否 | `ReactNode` |
| `label` | 否 | `ReactNode` |
| `description` | 否 | `ReactNode` |
| `disabled` | 否 | `boolean \| undefined` |


### PromptsItemBase

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { PromptsItemBase } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `key` | 是 | `string` |
| `icon` | 否 | `ReactNode` |
| `label` | 否 | `ReactNode` |
| `description` | 否 | `ReactNode` |
| `disabled` | 否 | `boolean \| undefined` |


### PromptsProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { PromptsProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `items` | 否 | `PromptsItem[] \| undefined` |
| `title` | 否 | `ReactNode` |
| `onItemClick` | 否 | `((info: { data: PromptsItem; }) => void) \| undefined` |
| `vertical` | 否 | `boolean \| undefined` |
| `wrap` | 否 | `boolean \| undefined` |
| `fadeIn` | 否 | `boolean \| undefined` |
| `fadeInLeft` | 否 | `boolean \| undefined` |
| `classNames` | 否 | `Partial<Record<PromptsSemantic, string>> \| undefined` |


### PromptsSemantic

来自 `@openagentpack/kit-chat-ui`。

```ts
export type PromptsSemantic = "title" | "root" | "list" | "item" | "itemContent" | "subList" | "subItem";
```



### ReasoningBlockStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ReasoningBlockStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `label` | 是 | `string` |
| `failed` | 是 | `string` |
| `interrupted` | 是 | `string` |
| `aria` | 是 | `string` |


### SenderComponents

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SenderComponents } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `SendButton` | 是 | `({ children }: { children?: ReactNode; }) => JSX.Element` |
| `LoadingButton` | 是 | `({ children }: { children?: ReactNode; }) => JSX.Element` |
| `ClearButton` | 是 | `({ children }: { children?: ReactNode; }) => JSX.Element` |


### SenderHeaderProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SenderHeaderProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 否 | `ReactNode` |
| `open` | 否 | `boolean \| undefined` |
| `onOpenChange` | 否 | `((open: boolean) => void) \| undefined` |
| `closable` | 否 | `boolean \| undefined` |
| `children` | 否 | `ReactNode` |
| `className` | 否 | `string \| undefined` |


### SenderMcpServer

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SenderMcpServer } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `name` | 是 | `string` |
| `description` | 否 | `string \| undefined` |


### SenderPlaceholderSegment

来自 `@openagentpack/kit-chat-ui`。

```ts
export type SenderPlaceholderSegment = string | { tag: string; };
```



### SenderProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SenderProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `variant` | 否 | `"default" \| "workspace" \| undefined` |
| `scaleOnBlur` | 否 | `boolean \| undefined` |
| `value` | 否 | `string \| undefined` |
| `defaultValue` | 否 | `string \| undefined` |
| `onChange` | 否 | `((value: string) => void) \| undefined` |
| `onSubmit` | 否 | `((message: string, skills?: string[]) => void) \| undefined` |
| `onCancel` | 否 | `(() => void) \| undefined` |
| `onKeyDown` | 否 | `((event: KeyboardEvent<HTMLDivElement>) => void) \| undefined` |
| `onPasteFile` | 否 | `((files: File[]) => void) \| undefined` |
| `loading` | 否 | `boolean \| undefined` |
| `glow` | 否 | `boolean \| undefined` |
| `submitDisabled` | 否 | `boolean \| undefined` |
| `disabled` | 否 | `boolean \| undefined` |
| `readOnly` | 否 | `boolean \| undefined` |
| `placeholder` | 否 | `string \| SenderPlaceholderSegment[] \| undefined` |
| `skills` | 否 | `SenderSkill[] \| undefined` |
| `mcpServers` | 否 | `SenderMcpServer[] \| undefined` |
| `onSelectionChange` | 否 | `((selection: SenderSelection) => void) \| undefined` |
| `submitType` | 否 | `SenderSubmitType \| undefined` |
| `strings` | 否 | `Partial<SenderStrings> \| undefined` |
| `autoSize` | 否 | `boolean \| { minRows?: number; maxRows?: number; } \| undefined` |
| `inputProps` | 否 | `(AriaAttributes & { id?: string; role?: AriaRole; }) \| undefined` |
| `prefix` | 否 | `ReactNode` |
| `suffix` | 否 | `ReactNode \| ((origin: ReactNode, info: { components: SenderComponents; }) => ReactNode)` |
| `header` | 否 | `ReactNode` |
| `footer` | 否 | `ReactNode \| ((info: { components: SenderComponents; }) => ReactNode)` |
| `className` | 否 | `string \| undefined` |
| `classNames` | 否 | `Partial<Record<SenderSemantic, string>> \| undefined` |


### SenderRef

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SenderRef } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `nativeElement` | 是 | `HTMLFormElement \| null` |
| `inputElement` | 是 | `HTMLDivElement \| null` |
| `focus` | 是 | `() => void` |
| `blur` | 是 | `() => void` |
| `clear` | 是 | `() => void` |
| `insert` | 是 | `(text: string) => void` |
| `replaceRange` | 是 | `(start: number, end: number, text: string) => void` |


### SenderSelection

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SenderSelection } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `start` | 是 | `number` |
| `end` | 是 | `number` |


### SenderSemantic

来自 `@openagentpack/kit-chat-ui`。

```ts
export type SenderSemantic = "input" | "root" | "footer" | "prefix" | "suffix";
```



### SenderSkill

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SenderSkill } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `name` | 是 | `string` |
| `description` | 否 | `string \| undefined` |


### SenderStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SenderStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `send` | 是 | `string` |
| `stop` | 是 | `string` |
| `clear` | 是 | `string` |
| `inputLabel` | 是 | `string` |
| `collapseLabel` | 是 | `string` |
| `placeholderEnter` | 是 | `string` |
| `placeholderShiftEnter` | 是 | `string` |
| `placeholderPlain` | 是 | `string` |


### SenderSubmitType

来自 `@openagentpack/kit-chat-ui`。

```ts
export type SenderSubmitType = false | "enter" | "shiftEnter";
```



### SessionListProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SessionListProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `sessions` | 是 | `{ session_id: string; agent_slug: string; created_at: string; permission?: "read" \| "use" \| undefined; history_only?: boolean \| undefined; title?: string \| undefined; status?: string \| undefined; last_event_at?: string \| undefined; }[]` |
| `activeId` | 是 | `string \| null` |
| `onSelect` | 是 | `(session: SessionSummary) => void` |
| `menu` | 否 | `((session: SessionSummary) => ReactNode) \| undefined` |
| `editingId` | 否 | `string \| null \| undefined` |
| `onEdited` | 否 | `((id: string, title: string) => void) \| undefined` |
| `onEditEnd` | 否 | `((id: string) => void) \| undefined` |
| `activeStatus` | 否 | `"failed" \| "running" \| "attention" \| "completed" \| undefined` |
| `variant` | 否 | `"default" \| "workspace" \| undefined` |
| `ariaLabel` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<SessionListStrings> \| undefined` |
| `className` | 否 | `string \| undefined` |


### SessionListStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SessionListStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `status` | 是 | `{ running: string; attention: string; failed: string; completed: string; }` |
| `archived` | 是 | `string` |
| `renameAria` | 是 | `string` |
| `aria` | 是 | `string` |
| `empty` | 是 | `string` |


### SessionSearchItem

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SessionSearchItem } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `id` | 是 | `string` |
| `title` | 是 | `string` |
| `meta` | 否 | `string \| undefined` |
| `date` | 否 | `string \| undefined` |


### SessionSearchStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SessionSearchStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `string` |
| `searchPlaceholder` | 是 | `string` |
| `allTasks` | 是 | `string` |
| `selectHint` | 是 | `string` |
| `openHint` | 是 | `string` |
| `count` | 是 | `string` |
| `listAria` | 是 | `string` |
| `empty` | 是 | `string` |
| `emptyRecent` | 否 | `string \| undefined` |
| `loading` | 是 | `string` |
| `loadingMore` | 是 | `string` |
| `loadFailed` | 否 | `string \| undefined` |
| `loadMore` | 是 | `string` |


### SessionSidebarActiveStatus

来自 `@openagentpack/kit-chat-ui`。

```ts
export type SessionSidebarActiveStatus = "failed" | "running" | "attention" | "completed";
```



### SessionSidebarEditing

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SessionSidebarEditing } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `id` | 是 | `string` |
| `section` | 是 | `SessionSidebarSection` |


### SessionSidebarGroup

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SessionSidebarGroup } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `id` | 是 | `string` |
| `name` | 是 | `string` |
| `canCreate` | 否 | `boolean \| undefined` |
| `sessions` | 是 | `{ session_id: string; agent_slug: string; created_at: string; permission?: "read" \| "use" \| undefined; history_only?: boolean \| undefined; title?: string \| undefined; status?: string \| undefined; last_event_at?: string \| undefined; }[]` |
| `initialized` | 否 | `boolean \| undefined` |
| `loading` | 否 | `boolean \| undefined` |
| `loadingMore` | 否 | `boolean \| undefined` |
| `hasMore` | 否 | `boolean \| undefined` |
| `error` | 否 | `string \| null \| undefined` |
| `onLoad` | 否 | `(() => void) \| undefined` |
| `onRetry` | 否 | `(() => void) \| undefined` |
| `onLoadMore` | 否 | `(() => void) \| undefined` |


### SessionSidebarPage

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SessionSidebarPage } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `sessions` | 是 | `{ session_id: string; agent_slug: string; created_at: string; permission?: "read" \| "use" \| undefined; history_only?: boolean \| undefined; title?: string \| undefined; status?: string \| undefined; last_event_at?: string \| undefined; }[]` |
| `initialized` | 否 | `boolean \| undefined` |
| `loading` | 否 | `boolean \| undefined` |
| `loadingMore` | 否 | `boolean \| undefined` |
| `hasMore` | 否 | `boolean \| undefined` |
| `error` | 否 | `string \| null \| undefined` |
| `onLoad` | 否 | `(() => void) \| undefined` |
| `onRetry` | 否 | `(() => void) \| undefined` |
| `onLoadMore` | 否 | `(() => void) \| undefined` |


### SessionSidebarProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SessionSidebarProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `groups` | 是 | `SessionSidebarGroup[]` |
| `recent` | 是 | `SessionSidebarPage` |
| `loading` | 否 | `boolean \| undefined` |
| `error` | 否 | `string \| null \| undefined` |
| `onReload` | 否 | `(() => void) \| undefined` |
| `activeId` | 是 | `string \| null` |
| `activeSection` | 否 | `SessionSidebarSection \| undefined` |
| `activeStatus` | 否 | `SessionSidebarActiveStatus \| undefined` |
| `activeGroupId` | 否 | `string \| null \| undefined` |
| `onSelect` | 是 | `(session: SessionSummary, section: SessionSidebarSection) => void` |
| `onNewChat` | 否 | `((groupId: string) => void) \| undefined` |
| `menu` | 否 | `((session: SessionSummary, section: SessionSidebarSection) => ReactNode) \| undefined` |
| `editing` | 否 | `SessionSidebarEditing \| null \| undefined` |
| `onEdited` | 否 | `((id: string, title: string) => void) \| undefined` |
| `onEditEnd` | 否 | `((id: string) => void) \| undefined` |
| `actionError` | 否 | `string \| null \| undefined` |
| `onDismissError` | 否 | `(() => void) \| undefined` |
| `searchInput` | 否 | `string \| undefined` |
| `onSearchInput` | 否 | `((value: string) => void) \| undefined` |
| `onOpenSearch` | 否 | `(() => void) \| undefined` |
| `search` | 否 | `SessionSidebarPage \| undefined` |
| `agentName` | 否 | `((slug: string) => string) \| undefined` |
| `className` | 否 | `string \| undefined` |
| `strings` | 否 | `Partial<SessionSidebarStrings> \| undefined` |


### SessionSidebarSection

来自 `@openagentpack/kit-chat-ui`。

```ts
export type SessionSidebarSection = "groups" | "recent";
```



### SessionSidebarStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SessionSidebarStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `searchPlaceholder` | 是 | `string` |
| `closeError` | 是 | `string` |
| `agents` | 是 | `string` |
| `recent` | 是 | `string` |
| `recentSessions` | 是 | `string` |
| `alreadyShown` | 否 | `string \| undefined` |
| `allSessions` | 是 | `string` |
| `sessionsTitle` | 是 | `string` |
| `listAria` | 是 | `string` |
| `searchResultsAria` | 是 | `string` |
| `loadMore` | 是 | `string` |
| `loadingMore` | 是 | `string` |
| `loadFailed` | 否 | `string \| undefined` |
| `loadingSessions` | 是 | `string` |
| `loadingTitle` | 是 | `string` |
| `emptyTitle` | 是 | `string` |
| `noMatchLoaded` | 是 | `string` |
| `noMatch` | 是 | `string` |
| `noMatchShort` | 是 | `string` |
| `firstUse` | 是 | `string` |
| `firstUseHint` | 是 | `string` |
| `loadedCount` | 是 | `string` |
| `newInGroup` | 是 | `string` |


### SessionSummary

来自 `@openagentkit/sdk/protocol`。

```ts
export type SessionSummary = { session_id: string; agent_slug: string; created_at: string; permission?: "read" | "use" | undefined; history_only?: boolean | undefined; title?: string | undefined; status?: string | undefined; last_event_at?: string | undefined; };
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `session_id` | 是 | `string` |
| `agent_slug` | 是 | `string` |
| `created_at` | 是 | `string` |
| `permission` | 否 | `"read" \| "use" \| undefined` |
| `history_only` | 否 | `boolean \| undefined` |
| `title` | 否 | `string \| undefined` |
| `status` | 否 | `string \| undefined` |
| `last_event_at` | 否 | `string \| undefined` |


### SidebarCollapseHandleStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SidebarCollapseHandleStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `collapse` | 是 | `string` |
| `expand` | 是 | `string` |


### StatusIndicatorStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { StatusIndicatorStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `idle` | 是 | `string` |
| `running` | 是 | `string` |
| `requiresAction` | 是 | `string` |
| `stopping` | 是 | `string` |
| `failed` | 是 | `string` |
| `interrupted` | 是 | `string` |
| `connecting` | 是 | `string` |
| `reconnecting` | 是 | `string` |
| `error` | 是 | `string` |
| `errorPrefix` | 是 | `string` |


### SubAgentCardStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SubAgentCardStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `failed` | 是 | `string` |
| `completed` | 是 | `string` |
| `completedWithDuration` | 是 | `string` |
| `running` | 是 | `string` |
| `runningElapsed` | 是 | `string` |
| `dotPrefix` | 是 | `string` |
| `loadFailed` | 是 | `string` |
| `retry` | 是 | `string` |
| `loadingMessages` | 是 | `string` |
| `noMessages` | 是 | `string` |
| `currentConnectionOnly` | 是 | `string` |
| `loadEarlier` | 是 | `string` |
| `mainTaskPrefix` | 是 | `string` |
| `aria` | 是 | `string` |
| `label` | 是 | `string` |
| `taskSuffix` | 是 | `string` |


### SubAgentPanelStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SubAgentPanelStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `label` | 是 | `string` |
| `timesCount` | 是 | `string` |
| `statusRunning` | 是 | `string` |
| `statusError` | 是 | `string` |
| `failed` | 是 | `string` |
| `running` | 是 | `string` |
| `runningElapsed` | 是 | `string` |
| `completed` | 是 | `string` |
| `completedWithDuration` | 是 | `string` |
| `close` | 是 | `string` |
| `mainTaskPrefix` | 是 | `string` |
| `noTask` | 是 | `string` |


### SuggestionItem

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SuggestionItem } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `label` | 是 | `ReactNode` |
| `value` | 是 | `string` |
| `description` | 否 | `ReactNode` |
| `icon` | 否 | `ReactNode` |
| `extra` | 否 | `ReactNode` |
| `children` | 否 | `SuggestionItem[] \| undefined` |
| `keywords` | 否 | `string[] \| undefined` |
| `data` | 否 | `unknown` |


### SuggestionProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SuggestionProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `items` | 否 | `SuggestionItem[] \| ((info?: T) => SuggestionItem[]) \| undefined` |
| `value` | 否 | `string \| undefined` |
| `caret` | 否 | `number \| undefined` |
| `trigger` | 否 | `string \| ((state: { value: string; caret: number; }) => TriggerQuery \| null) \| undefined` |
| `filter` | 否 | `((item: SuggestionItem, query: string) => boolean) \| undefined` |
| `open` | 否 | `boolean \| undefined` |
| `onOpenChange` | 否 | `((open: boolean) => void) \| undefined` |
| `onSelect` | 否 | `((value: string, item: SuggestionItem, context: SuggestionSelectContext \| undefined) => void) \| undefined` |
| `block` | 否 | `boolean \| undefined` |
| `children` | 是 | `(props: SuggestionRenderProps<T>) => ReactNode` |
| `className` | 否 | `string \| undefined` |
| `classNames` | 否 | `Partial<Record<SuggestionSemantic, string>> \| undefined` |
| `strings` | 否 | `Partial<SuggestionStrings> \| undefined` |


### SuggestionRenderProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SuggestionRenderProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `onTrigger` | 是 | `(info?: T \| false) => void` |
| `onKeyDown` | 是 | `(event: KeyboardEvent<HTMLElement>) => void` |
| `inputProps` | 是 | `AriaAttributes & { role: "combobox"; }` |
| `query` | 否 | `string \| undefined` |


### SuggestionSelectContext

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SuggestionSelectContext } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `trigger` | 是 | `string` |
| `query` | 是 | `string` |
| `start` | 是 | `number` |
| `end` | 是 | `number` |


### SuggestionSemantic

来自 `@openagentpack/kit-chat-ui`。

```ts
export type SuggestionSemantic = "root" | "list" | "item" | "popup";
```



### SuggestionStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { SuggestionStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `shortcut` | 是 | `string` |
| `nextLevel` | 是 | `string` |


### ThreadPanelStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ThreadPanelStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `title` | 是 | `string` |


### ToolApprovalCardProps

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ToolApprovalCardProps } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `approval` | 是 | `ChatToolApproval` |
| `onDecision` | 是 | `(decision: ToolApprovalDecision) => Promise<void>` |
| `onRefresh` | 是 | `() => Promise<void>` |
| `onStop` | 否 | `(() => void) \| undefined` |
| `onDenyAndDraft` | 否 | `((approval: ChatToolApproval) => Promise<void>) \| undefined` |
| `strings` | 否 | `Partial<ToolApprovalCardStrings> \| undefined` |


### ToolApprovalCardStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ToolApprovalCardStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `noParams` | 是 | `string` |
| `paramError` | 是 | `string` |
| `status` | 是 | `{ pending: string; submitting: string; submitted: string; uncertain: string; stale: string; }` |
| `deny` | 是 | `string` |
| `allow` | 是 | `string` |
| `cloudWrite` | 是 | `string` |
| `pathUnknown` | 是 | `string` |
| `blocked` | 是 | `string` |
| `denyAndDraft` | 是 | `string` |
| `guard` | 是 | `{ local: string; cloud: string; none: string; confirm: string; }` |
| `submitting` | 是 | `string` |
| `stop` | 是 | `string` |
| `refreshing` | 是 | `string` |
| `refresh` | 是 | `string` |
| `viewParams` | 是 | `string` |
| `submitFailed` | 是 | `string` |
| `refreshFailed` | 是 | `string` |
| `aria` | 是 | `string` |
| `request` | 是 | `string` |
| `unknownTool` | 是 | `string` |
| `unknownType` | 是 | `string` |
| `notActionable` | 是 | `string` |


### ToolApprovalDecision

来自 `@openagentkit/sdk/protocol`。

```ts
export type ToolApprovalDecision = { batch_id: string; call_id: string; result: "allow" | "deny"; request_event_id?: string | undefined; deny_message?: string | undefined; };
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `batch_id` | 是 | `string` |
| `call_id` | 是 | `string` |
| `result` | 是 | `"allow" \| "deny"` |
| `request_event_id` | 否 | `string \| undefined` |
| `deny_message` | 否 | `string \| undefined` |


### ToolApprovalGroupStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ToolApprovalGroupStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `previous` | 是 | `string` |
| `next` | 是 | `string` |


### ToolCallCardStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ToolCallCardStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `serializeFallback` | 是 | `string` |
| `status` | 是 | `{ running: string; done: string; error: string; }` |
| `aria` | 是 | `string` |
| `inputParams` | 是 | `string` |
| `clarification` | 是 | `string` |
| `waitingForAnswer` | 是 | `string` |
| `result` | 是 | `string` |
| `noDetail` | 是 | `string` |


### ToolSummaryStrings

来自 `@openagentpack/kit-chat-ui`。

```ts
import type { ToolSummaryStrings } from "@openagentpack/kit-chat-ui";
```

| 字段 | 必填 | 类型 |
| --- | --- | --- |
| `source` | 是 | `{ local: string; cloud: string; }` |
| `verbs` | 是 | `{ readFile: string; writeFile: string; editFile: string; list: string; glob: string; grep: string; search: string; runCommand: string; catalog: string; extension: string; mcp: string; skill: string; script: string; }` |


### TooltipSide

来自 `@openagentpack/kit-chat-ui`。

```ts
export type TooltipSide = "top" | "bottom" | "left" | "right";
```
