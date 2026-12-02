export const maxFileBytes = 64 * 1024;
export const maxResultBytes = 64 * 1024;
export const maxResultsPerPage = 100;

export function isVisibleRelativePath(path: string) {
	return (
		!path.includes("\\") &&
		!path.includes(":") &&
		!path.includes("\0") &&
		path.split("/").every((part) => part.length > 0 && !part.startsWith("."))
	);
}

export function textLines(text: string) {
	return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}
