import type { InvocationResult, InvocationStore } from "../types.js";

/** Use a separate database per center and device. Only invocation receipts are stored, never directory handles. */
export function createIndexedDBInvocationStore(databaseName: string): InvocationStore {
	let pending: Promise<IDBDatabase> | undefined;
	function database() {
		if (!pending) {
			pending = new Promise((resolve, reject) => {
				const request = indexedDB.open(databaseName, 1);
				request.onupgradeneeded = () => request.result.createObjectStore("invocations");
				request.onerror = () => {
					pending = undefined;
					reject(request.error);
				};
				request.onsuccess = () => {
					const db = request.result;
					db.onversionchange = () => {
						db.close();
						pending = undefined;
					};
					resolve(db);
				};
			});
		}
		return pending;
	}
	async function transaction<T>(
		mode: IDBTransactionMode,
		run: (store: IDBObjectStore, set: (value: T) => void) => void,
	) {
		const db = await database();
		return new Promise<T>((resolve, reject) => {
			const tx = db.transaction("invocations", mode);
			let result: T;
			tx.oncomplete = () => resolve(result);
			tx.onabort = () => reject(tx.error ?? new Error("invocation_store_aborted"));
			run(tx.objectStore("invocations"), (value) => {
				result = value;
			});
		});
	}
	return {
		read(id) {
			return transaction<"started" | InvocationResult | undefined>("readonly", (store, set) => {
				const request = store.get(id);
				request.onsuccess = () => set(request.result);
			});
		},
		claim(id) {
			return transaction<boolean>("readwrite", (store, set) => {
				const request = store.getKey(id);
				request.onsuccess = () => {
					const claimed = request.result === undefined;
					if (claimed) store.add("started", id);
					set(claimed);
				};
			});
		},
		complete(id, result) {
			return transaction<void>("readwrite", (store) => {
				store.put(result, id);
			});
		},
	};
}
