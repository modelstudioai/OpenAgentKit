import avatar1 from "../assets/agents/agent-avatar-1.png";
import avatar2 from "../assets/agents/agent-avatar-2.png";
import avatar3 from "../assets/agents/agent-avatar-3.png";
import avatar4 from "../assets/agents/agent-avatar-4.png";
import avatar5 from "../assets/agents/agent-avatar-5.png";

/** 内置智能体头像（2026-11-30 拍板）：五张吉祥物按目录顺序轮训分配，新建任务页的
 * 智能体列表与选中展示共用；第 1 张兼任侧栏未配置品牌 Logo 时的默认形象。
 * web-vue 按产品文案同款方式直接跨包导入本模块，不复制图片。 */
export const AGENT_AVATARS = [avatar1, avatar2, avatar3, avatar4, avatar5];
