import type { KitStringTable } from "../kit-i18n/index.ts";

/** ArtifactCard 文案键；types 叫法与 FileCard 词典同键，判定逻辑复用 file-card 的 typeLabel。 */
export interface ArtifactCardStrings {
	types: {
		spreadsheet: string;
		image: string;
		audio: string;
		video: string;
		text: string;
		archive: string;
	};
	download: string;
	downloadAria: string;
	open: string;
}

const artifactCardStrings: KitStringTable<ArtifactCardStrings> = {
	"zh-CN": {
		types: { spreadsheet: "表格", image: "图片", audio: "音频", video: "视频", text: "文本", archive: "压缩包" },
		download: "下载",
		downloadAria: "下载 {{name}}",
		open: "打开 {{name}}",
	},
	en: {
		types: {
			spreadsheet: "Spreadsheet",
			image: "Image",
			audio: "Audio",
			video: "Video",
			text: "Text",
			archive: "Archive",
		},
		download: "Download",
		downloadAria: "Download {{name}}",
		open: "Open {{name}}",
	},
};

export default artifactCardStrings;
export { artifactCardStrings };
