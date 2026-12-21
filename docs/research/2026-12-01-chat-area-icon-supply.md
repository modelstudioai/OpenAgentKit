# 对话区复刻缺失图标供给清单

复刻 bailian-model-experience 核心对话区（范围拍板见同日规划讨论）时，Kit 图标库缺口清单。
用户后续供给正式 SVG 后覆盖同名占位文件，重跑 `pnpm gen:icons` 即完成替换，代码零改动。

## 供给方式

- 文件放 `scripts/kit/icons/<kebab-name>.svg`，覆盖同名占位文件。
- 跑 `pnpm gen:icons`，React 与 Vue 双端图标组件自动重新生成（kebab-case 文件名 → PascalCase `XxxIcon`）。
- SVG 规格（与现有 16 个一致）：`viewBox="0 0 16 16"`、`width/height 16`、`fill="none"`、线性图标 `stroke-width="1.1"`、`stroke-linecap/linejoin="round"`；正式源也可自带 viewBox/描边宽（如 24 viewBox + 1.65，16px 渲染下视觉粗细与 1.1@16 一致），管线按源保留。
- 颜色：源文件可不写色或写 `stroke="currentColor"`，生成管线统一归一为 `currentColor`；删除等危险/成功语义由调用方显式传 `color="var(--kit-danger)"` 等。

## 占位机制

正式图标到位前，各缺失图标先放统一占位形（16×16 描边空心圆 + 中心点），代码按正式组件名引用，
不 block 任何批次；替换占位文件后视觉自动更新。

## P0 — 核心对话区必需

| 占位文件名 | 组件名 | 语义 / 使用位置 | model-experience 参考 | 备注 |
| --- | --- | --- | --- | --- |
| `copy.svg` | CopyIcon | 复制（操作条、用户气泡、表格卡、代码卡顶栏） | BfalCopy | 16 |
| `thumb-up.svg` | ThumbUpIcon | 点赞线性态（操作条互斥） | BfalThumbUp | 与 filled 成对 |
| `thumb-up-filled.svg` | ThumbUpFilledIcon | 点赞选中态 | BfalThumbUpFilled | 实心 |
| `thumb-down.svg` | ThumbDownIcon | 点踩线性态 | BfalThumbDown | 与 filled 成对 |
| `thumb-down-filled.svg` | ThumbDownFilledIcon | 点踩选中态 | BfalThumbDownFilled | 实心 |
| `refresh.svg` | RefreshIcon | 重新生成（仅最后一条助手消息） | BfalRefresh | 16；正式源已入（24 viewBox + 1.65，2026-12-04） |
| `chevron-down.svg` | ChevronDownIcon | 折叠 chevron（思考卡、用户气泡长文折叠） | BfalChevronDown | 组件内 rotate 180 复用 |
| `circle-check-filled.svg` | CircleCheckFilledIcon | 思考卡完成勾 | BfalCircleCheckFilled | 实心圆+勾，调用方传 `--kit-success` |
| `arrow-down.svg` | ArrowDownIcon | 「回到底部」圆钮 | BfalArrowDown | 16 |
| `code.svg` | CodeIcon | 代码卡顶栏标识、预览面板「代码」tab | BfalCode | 正式源已入（24 viewBox + 1.65，2026-12-04；形取自用户供给的重派源） |
| `player-play.svg` | PlayerPlayIcon | HTML 预览面板「预览」tab | BfalPlayerPlay | 正式源已入（24 viewBox + 1.65，2026-12-04） |
| `arrows-diagonal.svg` | ArrowsDiagonalIcon | HTML 预览面板「全屏」 | BfalArrowsDiagonal | 正式源已入（24 viewBox + 1.65，2026-12-04） |
| `arrows-diagonal-minimize-2.svg` | ArrowsDiagonalMinimize2Icon | HTML 预览面板「退出全屏」 | BfalArrowsDiagonalMinimize2 | 2026-12-04 形重派后回占位，正式源待供给（用户供给的两形实际对应 code 与 arrows-diagonal） |

## P1 — 核心内、可随批次 2 后补

| 占位文件名 | 组件名 | 语义 / 使用位置 | 参考 | 备注 |
| --- | --- | --- | --- | --- |
| `arrow-up-right.svg` | ArrowUpRightIcon | 助手消息头部引用/跳转角标 | BfalArrowUpRight | 16 |
| `volume.svg` | VolumeIcon | 朗读（朗读能力业务注入，支持才展示） | BfalVolume | 16 |

## 业务侧 / 评测类（功能支持才展示，图标随插槽业务注入）

| 文件名 | 组件名 | 语义 / 使用位置 | 参考 | 备注 |
| --- | --- | --- | --- | --- |
| `brand-pushbullet.svg` | BrandPushbulletIcon | 复制 Request ID | BfalBrandPushbullet | 业务侧决定是否使用 |
| `feather.svg` | FeatherIcon | 性能指标区 | BfalFeather | 同上 |

## 范围外预留（本期不做，仅记名，届时另补）

`arrow-forward-up`（恢复默认参数钮）、`close`（媒体预览关闭）、`player-play` / `player-pause` / `music` / `file`
（媒体与文件列表消息卡，范围已排除）。

发送与停止按钮：BailianBox 内部形态不可得，以 Kit Sender 现有实现为准；附件复用已有 `paperclip`。
若对稿后需要专用发送/停止图标，届时补入本清单。

## 非 SVG 视觉资源

| 资源 | 现状 | 处理 |
| --- | --- | --- |
| 思考卡加载动画 | model-experience 用 alicdn 外链 apng | 开源仓不能外链内网 CDN。默认按 Kit 既有 CSS 动效近似占位；如需逐帧一致，请提供本地动画资源（apng / SVG 序列 / lottie） |
| 流式光标 | 5.4×22 竖条 #2564F8 | 自绘内联 SVG，无需供给 |
| 「正在思考」加载点 | 3×6px 三角点 CSS 动画 | 自绘，无需供给 |
| 来源 favicon、用户/模型头像 | 运行时数据 URL | 非图标管线范围 |

## Kit 现有可复用图标（参考）

book、brain、brand-bilibili、brand-github、download、edit、file-description、layout-sidebar-right-collapse、
package、paperclip、search、settings、text-recognition、tool、trash、world（`packages/chat-ui/src/components/icons/`）。
