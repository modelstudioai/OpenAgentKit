import AppKit
import Foundation

let file = CommandLine.arguments[1]
let iconPath = CommandLine.arguments[2]
guard let icon = NSImage(contentsOfFile: iconPath) else {
	fputs("无法读取图标 \(iconPath)\n", stderr)
	exit(1)
}
if !NSWorkspace.shared.setIcon(icon, forFile: file, options: []) {
	fputs("无法设置图标\n", stderr)
	exit(1)
}
var url = URL(fileURLWithPath: file)
var values = URLResourceValues()
values.hasHiddenExtension = true
do {
	try url.setResourceValues(values)
} catch {
	fputs("无法隐藏扩展名 \(error)\n", stderr)
	exit(1)
}
