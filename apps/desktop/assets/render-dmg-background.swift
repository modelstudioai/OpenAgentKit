import AppKit
import CoreText
import Foundation

/// 1x 画布与 electron-builder.yml 里的图标坐标一致。@2x 只放大像素。
let pointWidth = 720
let pointHeight = 460
let iconCenters = (app: 150, applications: 360, script: 570)
let iconCenterYFromTop = 268
let iconSize = 96

func render(scale: Int) -> Data {
	let width = pointWidth * scale
	let height = pointHeight * scale
	guard let ctx = CGContext(
		data: nil,
		width: width,
		height: height,
		bitsPerComponent: 8,
		bytesPerRow: 0,
		space: CGColorSpaceCreateDeviceRGB(),
		bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
	) else {
		fputs("无法创建画布\n", stderr)
		exit(1)
	}
	ctx.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
	ctx.setFillColor(CGColor(red: 0.949, green: 0.949, blue: 0.961, alpha: 1))
	ctx.fill(CGRect(x: 0, y: 0, width: pointWidth, height: pointHeight))

	func text(_ value: String, x: CGFloat, baselineFromTop: CGFloat, size: CGFloat, weight: NSFont.Weight, white: CGFloat) {
		let font = NSFont.systemFont(ofSize: size, weight: weight)
		let line = CTLineCreateWithAttributedString(NSAttributedString(string: value, attributes: [
			.font: font,
			.foregroundColor: NSColor(calibratedWhite: white, alpha: 1),
		]))
		ctx.textPosition = CGPoint(x: x, y: CGFloat(pointHeight) - baselineFromTop)
		CTLineDraw(line, ctx)
	}

	func arrow(from start: CGFloat, to end: CGFloat) {
		let y = CGFloat(pointHeight - iconCenterYFromTop)
		let head: CGFloat = 8
		ctx.saveGState()
		ctx.setStrokeColor(CGColor(red: 0.78, green: 0.78, blue: 0.80, alpha: 1))
		ctx.setLineWidth(1.5)
		ctx.setLineCap(.round)
		ctx.setLineJoin(.round)
		ctx.setLineDash(phase: 0, lengths: [1, 7])
		ctx.move(to: CGPoint(x: start, y: y))
		ctx.addLine(to: CGPoint(x: end - head - 2, y: y))
		ctx.strokePath()
		ctx.setLineDash(phase: 0, lengths: [])
		ctx.move(to: CGPoint(x: end - head - 2, y: y - 5))
		ctx.addLine(to: CGPoint(x: end, y: y))
		ctx.addLine(to: CGPoint(x: end - head - 2, y: y + 5))
		ctx.strokePath()
		ctx.restoreGState()
	}

	text("安装 OpenAgentKit", x: 48, baselineFromTop: 58, size: 26, weight: .semibold, white: 0.12)
	text("1    把 OpenAgentKit 拖到「应用程序」。", x: 48, baselineFromTop: 102, size: 15, weight: .regular, white: 0.38)
	text("2    若打不开，双击「允许打开」，到「隐私与安全性」点「仍要打开」。", x: 48, baselineFromTop: 128, size: 15, weight: .regular, white: 0.38)

	let gap = CGFloat(iconSize / 2 + 16)
	arrow(from: CGFloat(iconCenters.app) + gap, to: CGFloat(iconCenters.applications) - gap)
	arrow(from: CGFloat(iconCenters.applications) + gap, to: CGFloat(iconCenters.script) - gap)

	guard let image = ctx.makeImage() else {
		fputs("无法导出图像\n", stderr)
		exit(1)
	}
	let rep = NSBitmapImageRep(cgImage: image)
	guard let data = rep.representation(using: .png, properties: [:]) else {
		fputs("无法编码 PNG\n", stderr)
		exit(1)
	}
	return data
}

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try render(scale: 1).write(to: directory.appendingPathComponent("dmg-background.png"))
try render(scale: 2).write(to: directory.appendingPathComponent("dmg-background@2x.png"))
