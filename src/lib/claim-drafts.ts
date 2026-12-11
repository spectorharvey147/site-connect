const storeName = 'drafts';

async function accessDraft<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('ipi-claim-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = operation(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export function readClaimDraft<T>(key: string): Promise<T | undefined> {
  return accessDraft('readonly', (store) => store.get(key));
}

export function saveClaimDraft<T>(key: string, draft: T) {
  return accessDraft('readwrite', (store) => store.put(draft, key));
}

export function deleteClaimDraft(key: string) {
  return accessDraft('readwrite', (store) => store.delete(key));
}
