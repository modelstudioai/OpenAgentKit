#!/bin/bash
# 打开已放入「应用程序」的 OpenAgentKit，并唤起「隐私与安全性」。
# 确认框由系统弹出，用户自己点「仍要打开」。这里不去掉隔离标记，也不代点按钮。

APP="/Applications/OpenAgentKit.app"

hold() {
	printf '\n%s\n\n按回车关闭…\n' "$1"
	read -r _
}

if [[ ! -d "$APP" ]]; then
	hold "请先把 OpenAgentKit 拖进「应用程序」，再双击「允许打开」。"
	exit 1
fi

# 先启动一次，系统才会记下拦截，「仍要打开」才会出现在设置里。
open "$APP"
sleep 1
if ! open "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Security"; then
	open "x-apple.systempreferences:com.apple.preference.security"
fi

hold "若系统拦住了 OpenAgentKit：在「隐私与安全性」点「仍要打开」，再在确认框里点一次「仍要打开」。"
