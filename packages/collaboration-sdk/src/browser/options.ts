export interface BrowserLocalToolOptions {
	sessionId: string;
	directoryHandle: FileSystemDirectoryHandle;
	access?: "read" | "readwrite";
}
