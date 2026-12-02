import { type FileArguments, replaceUnique } from "../../../file-tools/index.js";
import { mutateFile } from "../../mutate-file.js";

export function editFile(root: FileSystemDirectoryHandle, args: FileArguments<"edit">, signal: AbortSignal) {
	return mutateFile(root, args, signal, (original) => replaceUnique(original, args.oldString, args.newString));
}
