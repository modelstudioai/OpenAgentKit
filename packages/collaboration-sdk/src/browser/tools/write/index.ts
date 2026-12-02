import type { FileArguments } from "../../../file-tools/index.js";
import { mutateFile } from "../../mutate-file.js";

export function writeFile(root: FileSystemDirectoryHandle, args: FileArguments<"write">, signal: AbortSignal) {
	return mutateFile(root, args, signal, () => args.content);
}
