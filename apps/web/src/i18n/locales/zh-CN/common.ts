/** 公共命名空间：跨视图通用词与外壳标题。 */
export default {
	serverErrors: {
		invalidCredentials: "用户名或密码错误",
		cookieSessionUnconfirmed: "浏览器未保存本次登录 Cookie，或会话已切换。请使用同站点地址重新登录。",
		memberNotBound: "企业账号尚未绑定 Kit 成员，请联系管理员",
		invalid_request: "请求参数无效",
		unauthorized: "登录状态已失效，请重新登录",
		forbidden: "当前身份无权执行此操作",
		not_found: "请求的资源不存在",
		conflict: "操作状态已变化，请刷新后重试",
		confirmation_required: "请重新确认操作",
		rate_limited: "请求过于频繁，请稍后重试",
		quota_exceeded: "额度不足",
		request_pending: "已有待处理的请求",
		provider_error: "上游服务暂时不可用",
		not_implemented: "该操作暂未实现",
		internal: "服务端内部错误",
	},
	languageSwitcher: {
		label: "界面语言",
		zh: "中文",
		en: "English",
		switchTo: "切换到{{language}}",
	},
	appTitle: "OpenAgentKit 体验页",
	bootstrapFailed: "无法读取服务配置",
	loading: "加载中…",
};
