/** Pure file contracts and transformations shared by the Node and Browser executors. */

export { type LocalFileToolErrorCode, ToolError } from "./errors.js";
export { type FileArguments, fileContracts, fileParameters } from "./file-contracts.js";
export { fileDiff } from "./file-diff.js";
export { collectFilePage } from "./file-page.js";
export { isVisibleRelativePath, maxFileBytes, maxResultBytes, maxResultsPerPage } from "./file-text.js";
export { LineWindow, maxLargeFileLineBytes, validateUtf8 } from "./line-window.js";
export { collectMatches } from "./match-lines.js";
export { replaceUnique } from "./replace-unique.js";
export type { FileToolName, OnSkipped } from "./types.js";
