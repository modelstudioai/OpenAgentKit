import type { useAttachments } from "@openagentkit/sdk/files/hooks";
import type { AttachmentItem } from "@openagentpack/kit-chat-ui";
import type { TFunction } from "i18next";

/** 输入框附件行投影：暂存（含扫描态）/失败/上传中三类来源统一成 AttachmentItem。
 * 独立成模块供 app（会话页）与 new-chat（新任务页）共用，避免两条视图互相导入。 */
export function stagedAttachmentItems({
	files,
	failures,
	pending,
	t,
}: Pick<ReturnType<typeof useAttachments>, "files" | "failures" | "pending"> & {
	t: TFunction<"chat">;
}): AttachmentItem[] {
	return [
		...files.map((file) => ({
			uid: file.file_id,
			name: file.filename,
			size: file.size,
			status: file.timedOut ? ("error" as const) : ("done" as const),
			description: file.available ? undefined : file.timedOut ? t("attachment.scanTimeout") : t("attachment.scanning"),
		})),
		...failures.map((file) => ({
			uid: file.uid,
			name: file.name,
			size: file.size,
			status: "error" as const,
			description: file.message,
		})),
		...pending.map((file) => ({ uid: file.uid, name: file.name, size: file.size, status: "uploading" as const })),
	];
}
