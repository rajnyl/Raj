(() => {
    const DATABASE_NAME = 'ncgg-offline-data';
    const DATABASE_VERSION = 2;
    let databasePromise;

    function openDatabase() {
        if (databasePromise) return databasePromise;
        databasePromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
            request.onupgradeneeded = () => {
                const database = request.result;
                if (!database.objectStoreNames.contains('snapshots')) {
                    database.createObjectStore('snapshots', { keyPath: 'key' });
                }
                if (!database.objectStoreNames.contains('checkins')) {
                    database.createObjectStore('checkins', { keyPath: 'id' });
                }
                if (!database.objectStoreNames.contains('pos_queue')) {
                    database.createObjectStore('pos_queue', { keyPath: 'id' });
                }
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        return databasePromise;
    }

    async function getSnapshot(key) {
        const database = await openDatabase();
        return new Promise((resolve, reject) => {
            const request = database.transaction('snapshots').objectStore('snapshots').get(key);
            request.onsuccess = () => resolve(request.result?.value);
            request.onerror = () => reject(request.error);
        });
    }

    async function saveSnapshots(snapshots) {
        const database = await openDatabase();
        return new Promise((resolve, reject) => {
            const transaction = database.transaction('snapshots', 'readwrite');
            const store = transaction.objectStore('snapshots');
            for (const [key, value] of Object.entries(snapshots)) store.put({ key, value });
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('Could not save offline dashboard data.'));
        });
    }

    async function removeSnapshot(key) {
        const database = await openDatabase();
        return new Promise((resolve, reject) => {
            const transaction = database.transaction('snapshots', 'readwrite');
            transaction.objectStore('snapshots').delete(key);
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('Could not remove offline dashboard data.'));
        });
    }

    async function listCheckins() {
        const database = await openDatabase();
        return new Promise((resolve, reject) => {
            const request = database.transaction('checkins').objectStore('checkins').getAll();
            request.onsuccess = () => resolve(request.result.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
            request.onerror = () => reject(request.error);
        });
    }

    async function addCheckin(checkin) {
        const database = await openDatabase();
        return new Promise((resolve, reject) => {
            const transaction = database.transaction('checkins', 'readwrite');
            transaction.objectStore('checkins').add(checkin);
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('Could not queue this offline check-in.'));
        });
    }

    async function updateCheckin(checkin) {
        const database = await openDatabase();
        return new Promise((resolve, reject) => {
            const transaction = database.transaction('checkins', 'readwrite');
            transaction.objectStore('checkins').put(checkin);
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('Could not update the offline check-in.'));
        });
    }

    async function removeCheckin(id) {
        const database = await openDatabase();
        return new Promise((resolve, reject) => {
            const transaction = database.transaction('checkins', 'readwrite');
            transaction.objectStore('checkins').delete(id);
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('Could not remove the synced check-in.'));
        });
    }

    async function listPosQueue() {
        const database = await openDatabase();
        return new Promise((resolve, reject) => {
            const request = database.transaction('pos_queue').objectStore('pos_queue').getAll();
            request.onsuccess = () => resolve(request.result.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
            request.onerror = () => reject(request.error);
        });
    }

    async function putPosQueue(entry) {
        const database = await openDatabase();
        return new Promise((resolve, reject) => {
            const transaction = database.transaction('pos_queue', 'readwrite');
            transaction.objectStore('pos_queue').put(entry);
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('Could not save the POS queue.'));
        });
    }

    async function removePosQueue(id) {
        const database = await openDatabase();
        return new Promise((resolve, reject) => {
            const transaction = database.transaction('pos_queue', 'readwrite');
            transaction.objectStore('pos_queue').delete(id);
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('Could not remove the POS queue entry.'));
        });
    }

    function openRepositoryCache(databaseName) {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(databaseName, 1);
            request.onupgradeneeded = () => {
                const database = request.result;
                if (!database.objectStoreNames.contains('items')) database.createObjectStore('items', { keyPath: 'id' });
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async function replaceRepositoryCache(databaseName, items) {
        const database = await openRepositoryCache(databaseName);
        return new Promise((resolve, reject) => {
            const transaction = database.transaction('items', 'readwrite');
            const store = transaction.objectStore('items');
            store.clear();
            items.forEach((item) => store.put(item));
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('Could not save repository cache.'));
        });
    }

    async function listRepositoryCache(databaseName) {
        const database = await openRepositoryCache(databaseName);
        return new Promise((resolve, reject) => {
            const request = database.transaction('items').objectStore('items').getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    window.offlineStore = {
        getSnapshot,
        saveSnapshots,
        removeSnapshot,
        listCheckins,
        addCheckin,
        updateCheckin,
        removeCheckin,
        listPosQueue,
        putPosQueue,
        removePosQueue,
        replaceRepositoryCache,
        listRepositoryCache
    };
})();
