import AppKit
import CoreText
import Foundation

/// 1x 画布与 electron-builder.yml 的图标坐标一致。@2x 只放大像素。
/// 员工端 workspace 的灰阶：四周压到 #d6d6d6，标题和三个图标落在白光里。
/// 轨道、点阵、暗角只用 #171717，不引入品牌色。
let pointWidth = 960
let pointHeight = 540
let appX = 180
let applicationsX = 480
let helperX = 780
let iconCenterYFromTop = 348
let iconSize = 104
let ink = (CGFloat(0.090), CGFloat(0.090), CGFloat(0.090))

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
	NSGraphicsContext.saveGraphicsState()
	NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: false)
	defer { NSGraphicsContext.restoreGraphicsState() }

	paintField()

	text("安装 OpenAgentKit", x: 56, baselineFromTop: 68, size: 28, weight: .semibold, rgb: ink)
	text("拖进「应用程序」后首次打开。再到「系统设置」的「隐私与安全性」授权打开。", x: 56, baselineFromTop: 104, size: 15, weight: .regular, rgb: (0.451, 0.451, 0.451))
	let rule = CGRect(x: 56, y: fromTop(136), width: CGFloat(pointWidth) - 112, height: 1)
	ctx.setFillColor(color(0.898, 0.898, 0.898))
	ctx.fill(rule)

	let steps: [(Int, String, String, String?)] = [
		(appX, "1", "拖过去", nil),
		(applicationsX, "2", "放进应用程序", nil),
		(helperX, "3", "打开隐私与安全性", nil),
	]
	for (center, number, label, hint) in steps {
		badge(number, centerX: CGFloat(center), top: 184)
		centered(label, centerX: CGFloat(center), baselineFromTop: 226, size: 15, weight: .semibold, rgb: ink)
		if let hint {
			centered(hint, centerX: CGFloat(center), baselineFromTop: 248, size: 12, weight: .regular, rgb: (0.451, 0.451, 0.451))
		}
	}

	let half = CGFloat(iconSize / 2 + 28)
	arrow(from: CGFloat(appX) + half, to: CGFloat(applicationsX) - half)

	guard let image = ctx.makeImage() else {
		fputs("无法导出图像\n", stderr)
		exit(1)
	}
	guard let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
		fputs("无法编码 PNG\n", stderr)
		exit(1)
	}
	return data
}

func paintField() {
	let space = CGColorSpaceCreateDeviceRGB()
	ctx().setFillColor(color(0.839, 0.839, 0.839))
	ctx().fill(CGRect(x: 0, y: 0, width: pointWidth, height: pointHeight))
	if let ceiling = CGGradient(colorsSpace: space, colors: [color(1, 1, 1, 1), color(1, 1, 1, 0)] as CFArray, locations: [0, 1]) {
		ctx().drawLinearGradient(
			ceiling,
			start: CGPoint(x: 0, y: CGFloat(pointHeight)),
			end: CGPoint(x: 0, y: CGFloat(pointHeight) - 300),
			options: []
		)
	}
	let center = CGPoint(x: CGFloat(pointWidth) / 2, y: CGFloat(pointHeight) / 2)
	if let shade = CGGradient(colorsSpace: space, colors: [color(0.09, 0.09, 0.09, 0), color(0.09, 0.09, 0.09, 0.22)] as CFArray, locations: [0, 1]) {
		ctx().drawRadialGradient(shade, startCenter: center, startRadius: 260, endCenter: center, endRadius: 740, options: [.drawsAfterEndLocation])
	}
	let sweep = CGPoint(x: CGFloat(pointWidth) / 2, y: fromTop(CGFloat(iconCenterYFromTop) - 8))
	whiteSweep(at: sweep, scaleX: 1, scaleY: 0.42, radius: 560, alpha: 1)
	whiteSweep(at: sweep, scaleX: 0.16, scaleY: 1, radius: 340, alpha: 0.42)
	whiteSweep(at: sweep, scaleX: 1, scaleY: 0.055, radius: 500, alpha: 0.7)
	stageRings(at: sweep)
	dotGrid(around: sweep)
}

func whiteSweep(at center: CGPoint, scaleX: CGFloat, scaleY: CGFloat, radius: CGFloat, alpha: CGFloat) {
	let space = CGColorSpaceCreateDeviceRGB()
	ctx().saveGState()
	ctx().translateBy(x: center.x, y: center.y)
	ctx().scaleBy(x: scaleX, y: scaleY)
	if let band = CGGradient(colorsSpace: space, colors: [color(1, 1, 1, alpha), color(1, 1, 1, 0)] as CFArray, locations: [0, 1]) {
		ctx().drawRadialGradient(band, startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: radius, options: [])
	}
	ctx().restoreGState()
}

func stageRings(at center: CGPoint) {
	let graphics = ctx()
	graphics.saveGState()
	graphics.setStrokeColor(color(0.09, 0.09, 0.09, 0.09))
	graphics.setLineWidth(1.25)
	for radius in [CGFloat(176), CGFloat(300), CGFloat(440)] {
		let height = radius * 0.72
		graphics.addEllipse(in: CGRect(x: center.x - radius, y: center.y - height / 2, width: radius * 2, height: height))
	}
	graphics.strokePath()
	graphics.restoreGState()
}

func dotGrid(around origin: CGPoint) {
	let graphics = ctx()
	graphics.saveGState()
	let step: CGFloat = 18
	var y = step / 2
	while y < CGFloat(pointHeight) {
		var x = step / 2
		while x < CGFloat(pointWidth) {
			let dx = (x - origin.x) / 520
			let dy = (y - origin.y) / 200
			let distance = min(1, (dx * dx + dy * dy).squareRoot())
			let alpha = max(0, distance - 0.34) * 0.22
			if alpha >= 0.015 {
				graphics.setFillColor(color(0.09, 0.09, 0.09, alpha))
				graphics.fillEllipse(in: CGRect(x: x, y: y, width: 1.5, height: 1.5))
			}
			x += step
		}
		y += step
	}
	graphics.restoreGState()
}

func fromTop(_ y: CGFloat) -> CGFloat { CGFloat(pointHeight) - y }

func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor {
	CGColor(red: r, green: g, blue: b, alpha: a)
}

func arrow(from start: CGFloat, to end: CGFloat) {
	let y = fromTop(CGFloat(iconCenterYFromTop))
	let graphics = ctx()
	graphics.saveGState()
	graphics.setStrokeColor(color(0.09, 0.09, 0.09, 0.45))
	graphics.setFillColor(color(0.09, 0.09, 0.09, 0.45))
	graphics.setLineWidth(1.5)
	graphics.setLineCap(.round)
	graphics.setLineJoin(.round)
	graphics.move(to: CGPoint(x: start, y: y))
	graphics.addLine(to: CGPoint(x: end - 14, y: y))
	graphics.strokePath()
	graphics.move(to: CGPoint(x: end - 16, y: y - 6.5))
	graphics.addLine(to: CGPoint(x: end, y: y))
	graphics.addLine(to: CGPoint(x: end - 16, y: y + 6.5))
	graphics.closePath()
	graphics.fillPath()
	graphics.restoreGState()
}

func text(_ value: String, x: CGFloat, baselineFromTop: CGFloat, size: CGFloat, weight: NSFont.Weight, rgb: (CGFloat, CGFloat, CGFloat)) {
	let line = CTLineCreateWithAttributedString(styled(value, size: size, weight: weight, rgb: rgb))
	ctx().textPosition = CGPoint(x: x, y: fromTop(baselineFromTop))
	CTLineDraw(line, ctx())
}

func badge(_ number: String, centerX: CGFloat, top: CGFloat) {
	let side: CGFloat = 22
	let rect = CGRect(x: centerX - side / 2, y: fromTop(top + side), width: side, height: side)
	let graphics = ctx()
	graphics.saveGState()
	graphics.setFillColor(color(0.09, 0.09, 0.09))
	graphics.addEllipse(in: rect)
	graphics.fillPath()
	graphics.restoreGState()
	centered(number, centerX: centerX, baselineFromTop: top + 16, size: 12, weight: .semibold, rgb: (1, 1, 1))
}

func centered(_ value: String, centerX: CGFloat, baselineFromTop: CGFloat, size: CGFloat, weight: NSFont.Weight, rgb: (CGFloat, CGFloat, CGFloat)) {
	let line = CTLineCreateWithAttributedString(styled(value, size: size, weight: weight, rgb: rgb))
	let width = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
	ctx().textPosition = CGPoint(x: centerX - width / 2, y: fromTop(baselineFromTop))
	CTLineDraw(line, ctx())
}

func styled(_ value: String, size: CGFloat, weight: NSFont.Weight, rgb: (CGFloat, CGFloat, CGFloat)) -> NSAttributedString {
	NSAttributedString(string: value, attributes: [
		.font: NSFont.systemFont(ofSize: size, weight: weight),
		.foregroundColor: NSColor(calibratedRed: rgb.0, green: rgb.1, blue: rgb.2, alpha: 1),
	])
}

func ctx() -> CGContext {
	guard let current = NSGraphicsContext.current?.cgContext else {
		fputs("画布上下文丢失\n", stderr)
		exit(1)
	}
	return current
}

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try render(scale: 1).write(to: directory.appendingPathComponent("dmg-background.png"))
try render(scale: 2).write(to: directory.appendingPathComponent("dmg-background@2x.png"))
