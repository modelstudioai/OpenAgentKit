# ADR-0032：会话目录分区化与百炼主题随包发布

## 背景

业务侧（Solution）最初用 `SessionList` + 手写折叠分区复刻会话目录，同时手抄了一份
百炼配色 token。复盘发现两个结构性问题：

1. `SessionSidebar` 把「智能体分组 + 最近会话」写成固定结构：分区标题内置在组件
   strings 里，`groups`/`recent` 是根级 props，搜索框无条件渲染。业务侧要的
   「置顶/最近」平铺分区无法表达，只能绕开组件自写，样式与行为双份维护。
2. 百炼配色只存在于业务侧手抄文件，组件侧的 `theme.css` 是默认中性主题；消费方
   要拿设计稿配色必须复制 token，复制件与组件演进无同步机制。

包尚未发布（ADR-0030），此时调整公开 API 与包内容成本最低。

## 决策

**会话目录分区化**：`SessionSidebar` 改为 `sections` 驱动的可配置分区目录。

- 分区类型为判别联合：目录分区（`groups` + 目录级 `loading`/`error`/`onReload`/
  `activeGroupId`）与平铺分区（`page`，一列会话）按调用方传入顺序渲染，数量不限。
- 分区身份是字符串 `key`：`onSelect`/`menu`/`editing`/`activeSection` 均按 key
  归属；分区标题 `label` 是调用方内容，组件不再内置分区名。
- 搜索改为可选对象 `search`（`value`/`onValueChange`/`page`/`agentName`）：不传
  不渲染搜索框；注入 `page` 后检索覆盖全部历史会话，否则退化为过滤已加载行。
- 根级 `groups`/`recent`/`searchInput`/`onSearchInput`/`activeGroupId`/`agentName`/
  `loading`/`error`/`onReload` props 与 `SessionSidebarSection` 联合类型删除。
- 侧栏外框、品牌、新建会话、导航、账号仍归调用方（既有边界不变）。

**百炼主题随包发布**：新增 `theme-bailian.css`（`@openagentpack/kit-chat-ui/
theme-bailian.css` 导出），只覆盖颜色 token，几何沿用默认。数值来源为
console `antd-theme.ts` 与 chat 设计稿已验证色（#2564f8 主色、#14151c 中性色）；
未经 chat 侧验证的 token 不发明值。消费方在 `theme.css` 之后追加导入即得百炼
配色，不再手抄。

`apps/web` 作为仓内真实调用方迁移新 API；chat-ui-vue 按 ADR-0029 单向对齐镜像
同样接口。

## 理由

- 置顶/最近平铺与智能体目录是两个已存在的真实合同（业务侧方案页、`apps/web`
  工作台），分区化让同一组件承接两者，业务侧删除整段手写目录与样式。
- key 归属把「同一会话出现在多分区」的高亮串台问题收进组件一处仲裁。
- 主题以包内文件发布后，配色修正走组件版本升级，消灭手抄漂移。

## 后果

- `SessionSidebar` 公开 API 破坏性变更；发布前接入方需一次性迁移（当前仅
  `apps/web` 与业务侧，均有本 ADR 与组件 README 指引）。
- 分区组合的合法性（如目录分区缺 `groups`）由类型约束，运行时不再兜底。
- `theme-bailian.css` 与 console 管理端 antd 主题同源不同域：管理端的圆角、
  中性色透明度等 antd 语言不进 chat 主题；两处主题继续各自维护。
- 组件内不再区分「目录/平铺」以外的分区语义；若未来出现第三种分区形态，
  再扩判别联合，不提前抽象。
