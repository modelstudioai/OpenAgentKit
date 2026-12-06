import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const target = process.argv[2] ?? join(root, "apps/desktop/release");
const icon = join(root, "apps/desktop/assets/system-settings.icns");
const swift = join(root, "scripts/stamp-desktop-dmg-link.swift");

function run(command, args) {
	const result = spawnSync(command, args, { encoding: "utf8" });
	if (result.status !== 0) {
		const detail = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
		throw new Error(detail || `${command} 退出 ${result.status}`);
	}
	return result.stdout ?? "";
}

function stampDmg(dmg) {
	const work = mkdtempSync(join(tmpdir(), "kit-dmg-link-"));
	const writable = join(work, "rw.dmg");
	const mount = join(work, "mount");
	run("/bin/mkdir", [mount]);
	let attached = false;
	try {
		run("/usr/bin/hdiutil", ["convert", dmg, "-format", "UDRW", "-ov", "-o", writable]);
		run("/usr/bin/hdiutil", ["attach", writable, "-nobrowse", "-mountpoint", mount]);
		attached = true;
		const link = readdirSync(mount).find((name) => name.endsWith(".inetloc"));
		if (!link) throw new Error(`${dmg} 里没有隐私与安全性网址文件`);
		run("/usr/bin/swift", [swift, join(mount, link), icon]);
		run("/usr/bin/hdiutil", ["detach", mount]);
		attached = false;
		const stamped = join(work, "stamped.dmg");
		run("/usr/bin/hdiutil", ["convert", writable, "-format", "UDZO", "-ov", "-o", stamped]);
		run("/bin/mv", [stamped, dmg]);
	} finally {
		if (attached) spawnSync("/usr/bin/hdiutil", ["detach", mount], { encoding: "utf8" });
		rmSync(work, { recursive: true, force: true });
	}
}

const dmgs = target.endsWith(".dmg")
	? [target]
	: readdirSync(target)
			.filter((name) => name.endsWith(".dmg"))
			.map((name) => join(target, name));
for (const dmg of dmgs) stampDmg(dmg);
