import type { MemberView } from "@openagentkit/sdk/protocol";
import { Alert, Modal } from "antd";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useAdminMutation } from "../../lib/admin/use-admin-mutation.ts";

export function MemberUnbindDialog({
	member,
	sourceLabel,
	unbind,
	onPendingChange,
	onCancel,
	onUnbound,
}: {
	member: MemberView;
	sourceLabel?: string;
	unbind: (id: string) => Promise<void>;
	onPendingChange: (pending: boolean) => void;
	onCancel: () => void;
	onUnbound: () => void;
}) {
	const { t } = useTranslation("members");
	const mutation = useAdminMutation(() => unbind(member.member_id));
	useEffect(() => {
		if (!mutation.pending) return;
		onPendingChange(true);
		const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", beforeUnload);
		return () => {
			onPendingChange(false);
			window.removeEventListener("beforeunload", beforeUnload);
		};
	}, [mutation.pending, onPendingChange]);
	return (
		<Modal
			open
			title={t("binding.unbindTitle")}
			okText={t("binding.unbind")}
			okButtonProps={{ danger: true, loading: mutation.pending }}
			cancelText={t("binding.cancel")}
			cancelButtonProps={{ disabled: mutation.pending }}
			onOk={() => void mutation.run().then(onUnbound, () => {})}
			onCancel={mutation.pending ? undefined : onCancel}
			closable={!mutation.pending}
			keyboard={!mutation.pending}
			mask={{ closable: !mutation.pending }}
		>
			{sourceLabel && <p>{sourceLabel}</p>}
			<p>{t("binding.unbindDescription", { name: member.display_name, username: member.username })}</p>
			{mutation.error && <Alert type="error" showIcon message={mutation.error} />}
		</Modal>
	);
}
