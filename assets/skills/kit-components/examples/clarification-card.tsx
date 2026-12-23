import type { ClarificationCall, ClarificationResponse } from "@openagentkit/sdk/protocol";
import { ClarificationCard } from "@openagentpack/kit-chat-ui";

export function AskUser({
	call,
	respond,
}: {
	call: ClarificationCall;
	respond: (response: ClarificationResponse) => Promise<void>;
}) {
	return <ClarificationCard key={call.request_event_id} call={call} onResponse={respond} />;
}
