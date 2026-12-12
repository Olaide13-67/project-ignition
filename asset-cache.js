/**
 * PROJECT IGNITION — Persistent IndexedDB Asset Cache
 * Stores validated GLB/GLTF vehicle binaries and engine audio recordings persistently
 * in browser IndexedDB, enforces URL/version/byte integrity validation, handles
 * offline reads and storage errors gracefully, and never overwrites valid cache entries
 * with incomplete or failed downloads.
 */

const DB_NAME = 'project_ignition_asset_cache';
const DB_VERSION = 1;
const STORE_MODELS = 'models';
const STORE_AUDIO = 'audio';

function isGlbUrl(url) {
  return /\.glb(?:$|\?)/i.test(String(url || ''));
}

function toArrayBuffer(value) {
  if (!value) return null;
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }
  return null;
}

function hasValidGlbMagic(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength < 12) return false;
  const view = new DataView(arrayBuffer);
  // 0x46546C67 === 'glTF' in little-endian
  const magic = view.getUint32(0, true);
  const declaredLen = view.getUint32(8, true);
  return magic === 0x46546c67 && declaredLen <= arrayBuffer.byteLength;
}

function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || /aborted/i.test(String(err.message))));
}

export class PersistentAssetCache {
  constructor(idbFactory = null) {
    this.idbFactory =
      idbFactory || (typeof globalThis !== 'undefined' ? globalThis.indexedDB || null : null);
    this.dbPromise = null;
    this.storageStatus = {
      available: Boolean(this.idbFactory),
      reason: this.idbFactory ? null : 'IndexedDB is unavailable in this browser environment.',
    };
  }

  getStorageStatus() {
    return { ...this.storageStatus };
  }

  _markStorageError(err, fallbackMsg) {
    const name = err?.name || '';
    const msg = err?.message || fallbackMsg || 'IndexedDB storage error';
    let reason = msg;
    if (name === 'QuotaExceededError') {
      reason = 'Device storage quota exceeded. Falling back to session-only loading.';
    } else if (name === 'SecurityError' || /denied|disabled|private/i.test(msg)) {
      reason = 'Browser storage access denied (private mode or restricted permissions).';
    }
    this.storageStatus = { available: false, reason };
  }

  async _openDb() {
    if (!this.idbFactory) {
      this.storageStatus = {
        available: false,
        reason: 'IndexedDB is not supported in this browser.',
      };
      return null;
    }

    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve) => {
      try {
        const req = this.idbFactory.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(STORE_MODELS)) {
            db.createObjectStore(STORE_MODELS, { keyPath: 'vehicleId' });
          }
          if (!db.objectStoreNames.contains(STORE_AUDIO)) {
            db.createObjectStore(STORE_AUDIO, { keyPath: 'url' });
          }
        };

        req.onsuccess = (event) => {
          const db = event.target.result;
          db.onversionchange = () => {
            db.close();
            this.dbPromise = null;
          };
          this.storageStatus = { available: true, reason: null };
          resolve(db);
        };

        req.onerror = () => {
          this._markStorageError(req.error, 'Failed to open IndexedDB cache.');
          this.dbPromise = null;
          resolve(null);
        };

        req.onblocked = () => {
          this.storageStatus = {
            available: false,
            reason: 'IndexedDB cache upgrade was blocked by another tab.',
          };
          this.dbPromise = null;
          resolve(null);
        };
      } catch (err) {
        this._markStorageError(err, 'IndexedDB initialization failed.');
        this.dbPromise = null;
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  async _idbGet(storeName, key) {
    const db = await this._openDb();
    if (!db) return null;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const req = store.get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => {
          this._markStorageError(req.error, 'Failed reading from local cache.');
          resolve(null);
        };
      } catch (err) {
        this._markStorageError(err, 'Failed creating cache read transaction.');
        resolve(null);
      }
    });
  }

  async _idbPut(storeName, record) {
    const db = await this._openDb();
    if (!db) return false;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const req = store.put(record);
        tx.oncomplete = () => {
          this.storageStatus = { available: true, reason: null };
          resolve(true);
        };
        tx.onerror = () => {
          this._markStorageError(tx.error || req.error, 'Failed writing to local cache.');
          resolve(false);
        };
        tx.onabort = () => {
          this._markStorageError(tx.error || req.error, 'Cache write aborted by browser.');
          resolve(false);
        };
      } catch (err) {
        this._markStorageError(err, 'Failed creating cache write transaction.');
        resolve(false);
      }
    });
  }

  async _idbDelete(storeName, key) {
    const db = await this._openDb();
    if (!db) return false;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async _idbGetAll(storeName) {
    const db = await this._openDb();
    if (!db) return [];

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async _idbClear(storeName) {
    const db = await this._openDb();
    if (!db) return false;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => {
          this._markStorageError(tx.error, 'Failed clearing local cache.');
          resolve(false);
        };
      } catch (err) {
        this._markStorageError(err, 'Failed clearing local cache.');
        resolve(false);
      }
    });
  }

  _isValidModelRecord(record, expected) {
    if (!record || typeof record !== 'object') return false;
    if (record.vehicleId !== expected.vehicleId) return false;
    if (record.modelUrl !== expected.modelUrl) return false;
    if (record.version !== expected.version) return false;
    if (typeof record.cachedAt !== 'number' || !Number.isFinite(record.cachedAt)) return false;
    if (typeof record.contentType !== 'string' || !record.contentType) return false;

    const buf = toArrayBuffer(record.arrayBuffer);
    if (!buf || buf.byteLength <= 0) return false;
    if (record.fileSize !== buf.byteLength) return false;
    if (expected.expectedBytes && record.fileSize !== expected.expectedBytes) return false;
    if (isGlbUrl(expected.modelUrl) && !hasValidGlbMagic(buf)) return false;

    return true;
  }

  async _downloadValidatedBuffer(url, expectedBytes, onProgress, signal) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const offlineErr = new Error('Device is offline and this asset has not been cached locally yet.');
      offlineErr.code = 'OFFLINE';
      throw offlineErr;
    }

    const res = await fetch(url, { signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} while downloading ${url}`);
    }

    const contentType = res.headers?.get('content-type') || '';
    if (/text\/html/i.test(contentType)) {
      throw new Error(`Invalid response content-type (${contentType}) for ${url}`);
    }

    const headerLen = Number(res.headers?.get('content-length') || 0);
    const total = headerLen > 0 ? headerLen : expectedBytes || 0;

    let buffer;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          received += value.byteLength;
          if (onProgress) {
            onProgress({
              loaded: received,
              total,
              percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null,
            });
          }
        }
      }

      const merged = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      buffer = merged.buffer;
    } else {
      buffer = await res.arrayBuffer();
      if (onProgress) {
        onProgress({
          loaded: buffer.byteLength,
          total: total || buffer.byteLength,
          percent: 100,
        });
      }
    }

    if (!buffer || buffer.byteLength <= 0) {
      throw new Error('Downloaded model file was empty.');
    }
    if (headerLen > 0 && buffer.byteLength !== headerLen) {
      throw new Error(
        `Incomplete download (${buffer.byteLength} of ${headerLen} bytes received).`
      );
    }
    if (expectedBytes && buffer.byteLength !== expectedBytes) {
      throw new Error(
        `Model byte-size mismatch (${buffer.byteLength} vs expected ${expectedBytes} bytes).`
      );
    }
    if (isGlbUrl(url) && !hasValidGlbMagic(buffer)) {
      throw new Error('Downloaded binary is not a valid GLB container.');
    }

    return {
      arrayBuffer: buffer,
      fileSize: buffer.byteLength,
      contentType: contentType || (isGlbUrl(url) ? 'model/gltf-binary' : 'model/gltf+json'),
    };
  }

  /**
   * Resolves a vehicle's 3D model from IndexedDB when valid, or downloads, validates,
   * and persists it atomically. Never overwrites a valid cached model with a failed download.
   */
  async getOrFetchModel(descriptor, callbacks = {}) {
    const { vehicleId, modelUrl, version, expectedBytes } = descriptor;
    const { onStage, onProgress, signal } = callbacks;

    if (onStage) onStage('checking-cache');

    const existing = await this._idbGet(STORE_MODELS, vehicleId);
    if (this._isValidModelRecord(existing, descriptor)) {
      const normalizedBuf = toArrayBuffer(existing.arrayBuffer);
      if (onStage) onStage('loading-cache');
      return {
        arrayBuffer: normalizedBuf,
        fromCache: true,
        savedToCache: true,
        metadata: {
          vehicleId: existing.vehicleId,
          modelUrl: existing.modelUrl,
          version: existing.version,
          fileSize: existing.fileSize,
          cachedAt: existing.cachedAt,
          contentType: existing.contentType,
        },
        storageStatus: this.getStorageStatus(),
      };
    }

    // Stale/outdated or invalid entry: clean up before fetching fresh revision
    if (existing) {
      await this._idbDelete(STORE_MODELS, vehicleId);
    }

    if (onStage) onStage('downloading');
    let downloaded;
    try {
      downloaded = await this._downloadValidatedBuffer(modelUrl, expectedBytes, onProgress, signal);
    } catch (err) {
      if (isAbortError(err)) throw err;
      throw err;
    }

    if (onStage) onStage('saving-cache');
    const record = {
      vehicleId,
      modelUrl,
      version,
      fileSize: downloaded.fileSize,
      cachedAt: Date.now(),
      contentType: downloaded.contentType,
      arrayBuffer: downloaded.arrayBuffer,
    };

    const savedToCache = await this._idbPut(STORE_MODELS, record);

    return {
      arrayBuffer: downloaded.arrayBuffer,
      fromCache: false,
      savedToCache,
      metadata: {
        vehicleId: record.vehicleId,
        modelUrl: record.modelUrl,
        version: record.version,
        fileSize: record.fileSize,
        cachedAt: record.cachedAt,
        contentType: record.contentType,
      },
      storageStatus: this.getStorageStatus(),
    };
  }

  /**
   * Resolves audio binary from IndexedDB if valid, or fetches and persists it.
   */
  async getOrFetchAudio(url, version = 'audio-v1') {
    if (!url) return null;

    const existing = await this._idbGet(STORE_AUDIO, url);
    if (existing && existing.version === version) {
      const buf = toArrayBuffer(existing.arrayBuffer);
      if (buf && buf.byteLength > 0 && existing.fileSize === buf.byteLength) {
        return { arrayBuffer: buf, fromCache: true };
      }
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return null;
    }

    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const contentType = res.headers?.get('content-type') || 'audio/mpeg';
      if (/text\/html/i.test(contentType)) return null;

      const arrBuf = await res.arrayBuffer();
      if (!arrBuf || arrBuf.byteLength <= 0) return null;

      await this._idbPut(STORE_AUDIO, {
        url,
        version,
        fileSize: arrBuf.byteLength,
        cachedAt: Date.now(),
        contentType,
        arrayBuffer: arrBuf,
      });

      return { arrayBuffer: arrBuf, fromCache: false };
    } catch {
      return null;
    }
  }

  async hasCachedModel(descriptor) {
    const existing = await this._idbGet(STORE_MODELS, descriptor.vehicleId);
    return this._isValidModelRecord(existing, descriptor);
  }

  async getModelCacheSummary(vehicles, manifestsById) {
    const records = await this._idbGetAll(STORE_MODELS);
    const byId = new Map();
    for (const r of records) {
      if (r && r.vehicleId) byId.set(r.vehicleId, r);
    }

    let cachedCount = 0;
    let totalBytes = 0;
    const entries = vehicles.map((car) => {
      const manifest = manifestsById[car.id];
      const rec = byId.get(car.id);
      const valid = Boolean(
        manifest &&
          this._isValidModelRecord(rec, {
            vehicleId: car.id,
            modelUrl: manifest.modelUrl,
            version: manifest.modelVersion,
            expectedBytes: manifest.expectedBytes,
          })
      );
      if (valid) {
        cachedCount += 1;
        totalBytes += rec.fileSize;
      }
      return {
        vehicleId: car.id,
        name: car.name,
        indexLabel: car.indexLabel,
        cached: valid,
        stale: Boolean(rec && !valid),
        fileSize: valid ? rec.fileSize : 0,
        cachedAt: valid ? rec.cachedAt : null,
        version: valid ? rec.version : manifest?.modelVersion || '1',
        contentType: valid ? rec.contentType : null,
      };
    });

    return {
      storageStatus: this.getStorageStatus(),
      cachedCount,
      totalCount: vehicles.length,
      totalBytes,
      entries,
    };
  }

  async clearModelCache() {
    return this._idbClear(STORE_MODELS);
  }

  async clearAudioCache() {
    return this._idbClear(STORE_AUDIO);
  }
}

export const sharedAssetCache = new PersistentAssetCache();
