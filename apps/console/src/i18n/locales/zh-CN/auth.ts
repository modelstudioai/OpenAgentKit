/** auth 命名空间：管理端登录页。 */
export default {
	heading: "管理端登录",
	hintPrefix: "请输入",
	hintSuffix: "（本地开发见仓库根 .env.development，部署环境使用平台注入的值）。令牌仅发送给配置的服务。",
	submit: "进入",
	oidcLogin: "企业登录",
	oidcLogout: "退出登录",
	oidcFailed: "企业登录未完成，请重新登录。",
	oidcForbidden: "当前企业账号没有管理端访问权限，请联系管理员。",
	oidcRedirectMismatch: "此页面与已登记的 Console 回调地址来源不一致。",
	oidcLogoutFailed: "退出失败，请重试。",
};
