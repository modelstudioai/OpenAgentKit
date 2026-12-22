import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mp4Duration } from "../src/premiere.js";

const dir = new URL("../dist/Acceptance/", import.meta.url);
await mkdir(dir, { recursive: true });
const rate = "<rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate>";
const video =
	"<samplecharacteristics>" +
	rate +
	"<width>1280</width><height>720</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>";
const timecode =
	"<timecode>" + rate + "<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>";
const clips = [];
for (const [number, pattern, start] of [
	[1, "smptebars", 0],
	[2, "testsrc2", 200],
]) {
	const name = "HappyWan-test-" + number + ".mp4";
	const path = fileURLToPath(new URL(name, dir));
	execFileSync("ffmpeg", [
		"-nostdin",
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		pattern + "=size=1280x720:rate=25:duration=5",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-crf",
		"22",
		"-an",
		"-movflags",
		"+faststart",
		path,
	]);
	const bytes = await readFile(path);
	assert.equal(mp4Duration(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), 5);
	const info = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", path])).streams[0];
	assert.deepEqual(
		[info.width, info.height, info.nb_frames, info.r_frame_rate, info.codec_name],
		[1280, 720, "125", "25/1", "h264"],
	);
	const url = pathToFileURL(path).href.replace("file:///", "file://localhost/");
	clips.push(
		'<clipitem id="clipitem-' +
			number +
			'"><name>' +
			name +
			"</name><enabled>TRUE</enabled><duration>125</duration>" +
			rate +
			"<start>" +
			start +
			"</start><end>" +
			(start + 125) +
			"</end><in>0</in><out>125</out>" +
			'<file id="file-' +
			number +
			'"><name>' +
			name +
			"</name><pathurl>" +
			url +
			"</pathurl>" +
			rate +
			"<duration>125</duration>" +
			timecode +
			"<media><video>" +
			video +
			"</video></media></file></clipitem>",
	);
}
const xml =
	'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5"><sequence id="sequence-1"><name>HappyWan · 三秒补镜验收</name><duration>325</duration>' +
	rate +
	timecode +
	"<media><video><format>" +
	video +
	"</format><track>" +
	clips.join("") +
	"<enabled>TRUE</enabled><locked>FALSE</locked></track></video></media></sequence></xmeml>";
const path = fileURLToPath(new URL("HappyWan-3s.xml", dir));
await writeFile(path, xml);
const gap = execFileSync("xmllint", ["--nonet", "--xpath", "(//clipitem[2]/start - //clipitem[1]/end) div 25", path], {
	encoding: "utf8",
});
assert.equal(Number(gap), 3);
process.stdout.write("两段 125 帧 H.264 素材，25 fps，间隔 3 秒，XML 路径和时长已核对。\n");
