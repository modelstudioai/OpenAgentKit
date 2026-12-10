export default {
	access: {
		readOnly: "Read-only access to the agent and your conversations.",
		historyOnly: "You can view past messages and download session outputs.",
		unavailable: "This conversation is no longer accessible.",
		emptyHistory: "No past messages",
	},
	untitledSession: "Untitled session",
	newSession: "New session",
	header: {
		asideLabel: "Resource panel",
		asideTrigger: "Resources",
		backToPlaza: "Back to plaza",
		asideCollapse: "Collapse resource panel",
		asideExpand: "Expand resource panel",
		closeError: "Dismiss error notice",
	},
	sessionDialog: {
		archiveTitle: "Archive session",
		archiveSuccess: "Session archived",
		deleteTitle: "Delete session",
		deleteSuccess: "Session deleted",
		processing: "Working…",
		confirm: "Confirm",
		refetchPlan: "Refetch plan",
		archiveEffect:
			"After archiving, the session stops accepting new messages; history stays queryable on the provider side.",
		deleteEffect:
			"If a member session still exists on the provider, Kit stops any active run and saves the latest usage before deleting it. Messages cannot be recovered. If the session is already gone, Kit removes it from the list and keeps recorded usage. You can retry if stopping or saving fails.",
		busyNote: "Processing, please wait…",
		planning: "Fetching the operation plan…",
	},
	attachment: {
		scanTimeout: "Scan timed out; remove the attachment and retry",
		scanning: "Security scan in progress…",
	},
	errors: {
		sendFailed: "Failed to send message: {{message}}",
		previewFailed: "File preview failed",
		downloadFailed: "File download failed",
		copyFailed: "Copy failed",
	},
	notification: {
		completedTitle: "{{name}} finished replying",
		completedBody: "Click to return to the conversation.",
	},
	noAgents: {
		title: "No agents published yet",
		hint: "Publish and list an agent in the console, and conversable roles will appear here.",
	},
	emptyChat: {
		chatWith: "Chat with {{name}}",
		hint: "Pick one prompt below, or type your own question",
	},
	aside: {
		agentInfo: "Agent info",
		artifacts: "Artifacts",
		artifactsEmpty: "Files and charts generated after you send a message will appear here",
		openFile: "Open {{name}}",
		downloadFile: "Download {{name}}",
		download: "Download",
		permissions: {
			allow: "Always allow",
			ask: "Ask each time",
		},
		resources: {
			skillsMcp: "Skills & MCP",
			tools: "Tools",
			memory: "Memory",
		},
	},
	sender: {
		attachmentNote: "Attachments are sent with your message",
		placeholderMobile: "Type a message…",
		sendingSr: "Sending",
		addAttachment: "Add attachment",
		attachments: "Attachments",
		uploadImage: "Upload image",
		uploadVideo: "Upload video",
		uploadFile: "Upload file",
	},
	recent: "Recently used",
};
