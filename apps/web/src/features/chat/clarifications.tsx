import type { ClarificationCall } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { watchClarifications } from "@openagentkit/sdk/sessions";
import { ClarificationCard } from "@openagentpack/kit-chat-ui";
import { useEffect, useState } from "react";

export function Clarifications({ client, sessionId }: { client: KitClient; sessionId: string }) {
	const [pending, setPending] = useState<ClarificationCall[]>([]);
	useEffect(() => watchClarifications(client, sessionId, setPending), [client, sessionId]);
	if (!pending.length) return null;
	return (
		<div className="grid max-h-[55dvh] w-full min-w-0 gap-2 overflow-y-auto overscroll-contain">
			{pending.map((call) => (
				<ClarificationCard
					key={call.request_event_id}
					call={call}
					onResponse={async (response) => void (await client.submitClarification(sessionId, response))}
				/>
			))}
		</div>
	);
}
