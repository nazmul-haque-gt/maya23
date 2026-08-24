/**
 * vocab-store.js - IndexedDB-backed storage for the "Learn Words from PDF" feature.
 *
 * Why IndexedDB and not localStorage (like todo-store.js uses)?
 * localStorage is capped around 5-10MB and is synchronous (blocks the UI).
 * A single vocabulary PDF can have 1000+ pages of extracted text, which is
 * far too big for that. IndexedDB has a much larger quota (typically
 * hundreds of MB, browser-dependent) and is async, so extracting/reading a
 * huge book doesn't freeze the app.
 *
 * Data model:
 *   books:     { id, title, totalPages, wordCount(estimate), createdAt }
 *   pages:     { key: `${bookId}::${pageNumber}`, bookId, pageNumber, text }
 *   progress:  { bookId, lastPage, lastWord, updatedAt }
 */

class VocabStore {
  constructor() {
    this.DB_NAME = 'maya_vocab_db_v1';
    this.DB_VERSION = 1;
    this.db = null;
    this.listeners = new Set();
    this._ready = this._openDb();
  }

  _openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.DB_NAME, this.DB_VERSION);

      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('books')) {
          db.createObjectStore('books', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('pages')) {
          const pageStore = db.createObjectStore('pages', { keyPath: 'key' });
          pageStore.createIndex('bookId', 'bookId', { unique: false });
        }
        if (!db.objectStoreNames.contains('progress')) {
          db.createObjectStore('progress', { keyPath: 'bookId' });
        }
      };

      req.onsuccess = (e) => {
        this.db = e.target.result;
        resolve(this.db);
      };

      req.onerror = (e) => {
        console.error('VocabStore: failed to open IndexedDB', e);
        reject(e);
      };
    });
  }

  async ready() {
    return this._ready;
  }

  subscribe(callback) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  notify() {
    for (const listener of this.listeners) {
      try { listener(this); } catch (e) { console.error('VocabStore listener error', e); }
    }
  }

  _tx(storeNames, mode) {
    return this.db.transaction(storeNames, mode);
  }

  // --- Books ---

  async addBook({ id, title, totalPages, wordCount = null }) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this._tx(['books'], 'readwrite');
      tx.objectStore('books').put({
        id,
        title,
        totalPages,
        wordCount,
        createdAt: new Date().toISOString()
      });
      tx.oncomplete = () => { this.notify(); resolve(true); };
      tx.onerror = (e) => reject(e);
    });
  }

  async getBooks() {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this._tx(['books'], 'readonly');
      const req = tx.objectStore('books').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = (e) => reject(e);
    });
  }

  async getBook(bookId) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this._tx(['books'], 'readonly');
      const req = tx.objectStore('books').get(bookId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = (e) => reject(e);
    });
  }

  async deleteBook(bookId) {
    await this.ready();
    // Delete book record + progress + all its pages
    const pageKeys = await this._getPageKeysForBook(bookId);
    return new Promise((resolve, reject) => {
      const tx = this._tx(['books', 'pages', 'progress'], 'readwrite');
      tx.objectStore('books').delete(bookId);
      tx.objectStore('progress').delete(bookId);
      const pageStore = tx.objectStore('pages');
      pageKeys.forEach(k => pageStore.delete(k));
      tx.oncomplete = () => { this.notify(); resolve(true); };
      tx.onerror = (e) => reject(e);
    });
  }

  async _getPageKeysForBook(bookId) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this._tx(['pages'], 'readonly');
      const idx = tx.objectStore('pages').index('bookId');
      const req = idx.getAllKeys(IDBKeyRange.only(bookId));
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = (e) => reject(e);
    });
  }

  // --- Pages ---

  async savePage(bookId, pageNumber, text) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this._tx(['pages'], 'readwrite');
      tx.objectStore('pages').put({
        key: `${bookId}::${pageNumber}`,
        bookId,
        pageNumber,
        text
      });
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e);
    });
  }

  async savePagesBatch(bookId, pageEntries) {
    // pageEntries: [{ pageNumber, text }]
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this._tx(['pages'], 'readwrite');
      const store = tx.objectStore('pages');
      pageEntries.forEach(({ pageNumber, text }) => {
        store.put({ key: `${bookId}::${pageNumber}`, bookId, pageNumber, text });
      });
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e);
    });
  }

  async getPageRange(bookId, startPage, endPage) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this._tx(['pages'], 'readonly');
      const store = tx.objectStore('pages');
      const results = [];
      let pending = 0;
      let done = false;

      for (let p = startPage; p <= endPage; p++) {
        pending++;
        const req = store.get(`${bookId}::${p}`);
        req.onsuccess = () => {
          if (req.result) results.push(req.result);
          pending--;
          if (pending === 0 && done) finish();
        };
        req.onerror = (e) => reject(e);
      }
      done = true;
      if (pending === 0) finish();

      function finish() {
        results.sort((a, b) => a.pageNumber - b.pageNumber);
        resolve(results);
      }
    });
  }

  // --- Progress ---

  async getProgress(bookId) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this._tx(['progress'], 'readonly');
      const req = tx.objectStore('progress').get(bookId);
      req.onsuccess = () => resolve(req.result || { bookId, lastPage: 0, lastWord: '', updatedAt: null });
      req.onerror = (e) => reject(e);
    });
  }

  async setProgress(bookId, { lastPage, lastWord }) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this._tx(['progress'], 'readwrite');
      tx.objectStore('progress').put({
        bookId,
        lastPage,
        lastWord: lastWord || '',
        updatedAt: new Date().toISOString()
      });
      tx.oncomplete = () => { this.notify(); resolve(true); };
      tx.onerror = (e) => reject(e);
    });
  }

  async deleteAllData() {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this._tx(['books', 'pages', 'progress'], 'readwrite');
      tx.objectStore('books').clear();
      tx.objectStore('pages').clear();
      tx.objectStore('progress').clear();
      tx.oncomplete = () => { this.notify(); resolve(true); };
      tx.onerror = (e) => reject(e);
    });
  }
}

// Global singleton instance
window.vocabStore = new VocabStore();
