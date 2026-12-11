const workspaceKey = 'sochi.chats.v1';
let database;

function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('sochi-ai', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('workspaces');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Chat storage is blocked'));
  });
  return database;
}

export async function loadChats() {
  try {
    const db = await openDatabase();
    const saved = await new Promise((resolve, reject) => {
      const request = db.transaction('workspaces').objectStore('workspaces').get(workspaceKey);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (saved) return saved;
  } catch {
    // Older chats and browsers without IndexedDB can use localStorage.
  }
  return JSON.parse(localStorage.getItem(workspaceKey));
}

export async function saveChats(workspace) {
  let db;
  try {
    db = await openDatabase();
  } catch {
    localStorage.setItem(workspaceKey, JSON.stringify(workspace));
    return;
  }
  await new Promise((resolve, reject) => {
    const transaction = db.transaction('workspaces', 'readwrite');
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
    transaction.objectStore('workspaces').put(workspace, workspaceKey);
  });
}
