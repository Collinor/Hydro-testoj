export const backgroundModeKey = 'copylc-ui/background-mode';
export const backgroundImageRevisionKey = 'copylc-ui/background-image-revision';
export const backgroundChangeEvent = 'copylc-background-change';
const databaseName = 'copylc-ui/background-images';
const storeName = 'images';
const imageKey = 'selected';

export interface StoredBackgroundImage {
  file: Blob;
  name: string;
  revision: string;
}

export function imageBackgroundEnabled(): boolean {
  if (window.copylcImageBackground) return window.copylcImageBackground.enabled;
  try { return localStorage.getItem(backgroundModeKey) === 'image'; } catch {
    return false;
  }
}

export function storedImageBackgroundEnabled(): boolean {
  try { return localStorage.getItem(backgroundModeKey) === 'image'; } catch {
    return false;
  }
}

export async function backgroundImageStore(
  action: 'read' | 'write' | 'remove', image?: StoredBackgroundImage,
): Promise<StoredBackgroundImage | null> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Background image database blocked'));
    };
  });
  database.onversionchange = () => database.close();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, action === 'read' ? 'readonly' : 'readwrite');
      const store = transaction.objectStore(storeName);
      const request = action === 'read' ? store.get(imageKey) : action === 'write' ? store.put(image, imageKey) : store.delete(imageKey);
      transaction.oncomplete = () => {
        const result = action === 'read' ? request.result : image;
        resolve(result?.file instanceof Blob && typeof result.name === 'string' && typeof result.revision === 'string' ? result : null);
      };
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { database.close(); }
}
