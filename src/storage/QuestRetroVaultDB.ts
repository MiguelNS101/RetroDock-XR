import type {
  MemoryCardId,
  StoredMemoryCardRecord,
  StoredRomRecord,
  StoredSaveRecord,
} from '../types.ts';

const DB_NAME = 'QuestRetroVaultDB';
const DB_VERSION = 2;
const STORE_ROMS = 'roms';
const STORE_SAVES = 'saves';
const STORE_MEMORY_CARDS = 'memory_cards';

export const DEFAULT_MEMORY_CARDS: readonly Omit<
  StoredMemoryCardRecord,
  'createdAt'
>[] = [
  { id: 'memcard_main', label: 'MAIN SAVE', colorHex: '#2563eb' },
  { id: 'memcard_rpg', label: 'RPG SLOTS', colorHex: '#dc2626' },
  { id: 'memcard_arcade', label: 'ARCADE', colorHex: '#10b981' },
  { id: 'memcard_backup', label: 'BACKUP', colorHex: '#d97706' },
] as const;

export const CUSTOM_MEMORY_CARD_PALETTE: readonly string[] = [
  '#9333ea', // Atomic Purple
  '#06b6d4', // Electric Cyan
  '#ec4899', // Neon Magenta
  '#84cc16', // Lime Volt
  '#f97316', // Sunset Orange
  '#6366f1', // Indigo Spark
  '#14b8a6', // Retro Teal
  '#eab308', // Championship Gold
  '#e11d48', // Crimson Rose
  '#64748b', // Brushed Titanium
] as const;

/**
 * Local-first IndexedDB persistence manager for RetroDock XR.
 * Persists user-imported ROM binaries, unlimited customizable Memory Cards,
 * and per-Memory-Card save states locally inside the browser/Quest headset.
 */
export class QuestRetroVaultDB {
  private db: IDBDatabase | null = null;
  private initPromise: Promise<IDBDatabase> | null = null;

  async init(): Promise<void> {
    await this.getDB();
  }

  private getDB(): Promise<IDBDatabase> {
    if (this.db) return Promise.resolve(this.db);
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB is unavailable in this environment.'));
        return;
      }

      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_ROMS)) {
          const romStore = db.createObjectStore(STORE_ROMS, { keyPath: 'id' });
          romStore.createIndex('by_createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_SAVES)) {
          const saveStore = db.createObjectStore(STORE_SAVES, { keyPath: 'id' });
          saveStore.createIndex('by_romId', 'romId', { unique: false });
          saveStore.createIndex('by_memoryCardId', 'memoryCardId', {
            unique: false,
          });
        } else {
          const tx = request.transaction;
          if (tx) {
            const saveStore = tx.objectStore(STORE_SAVES);
            if (!saveStore.indexNames.contains('by_memoryCardId')) {
              saveStore.createIndex('by_memoryCardId', 'memoryCardId', {
                unique: false,
              });
            }
          }
        }
        if (!db.objectStoreNames.contains(STORE_MEMORY_CARDS)) {
          const cardStore = db.createObjectStore(STORE_MEMORY_CARDS, {
            keyPath: 'id',
          });
          cardStore.createIndex('by_createdAt', 'createdAt', { unique: false });
        }
      };

      request.onsuccess = () => {
        this.db = request.result;
        this.db.onversionchange = () => {
          this.db?.close();
          this.db = null;
          this.initPromise = null;
        };
        resolve(this.db);
      };

      request.onerror = () => {
        this.initPromise = null;
        reject(request.error ?? new Error('Failed to open QuestRetroVaultDB'));
      };
    });

    return this.initPromise;
  }

  // ---------------------------------------------------------------------------
  // ROM Persistence
  // ---------------------------------------------------------------------------

  async saveRom(record: StoredRomRecord): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ROMS, 'readwrite');
      tx.objectStore(STORE_ROMS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save ROM'));
    });
  }

  /**
   * Attaches a fetched box-art `coverBlob` to an existing stored ROM record
   * for offline rendering on future sessions.
   */
  async updateRomCover(romId: string, coverBlob: Blob): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ROMS, 'readwrite');
      const store = tx.objectStore(STORE_ROMS);
      const getReq = store.get(romId);
      getReq.onsuccess = () => {
        const existing = getReq.result as StoredRomRecord | undefined;
        if (!existing) return;
        existing.coverBlob = coverBlob;
        store.put(existing);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed to cache ROM cover art'));
    });
  }

  async getAllRoms(): Promise<StoredRomRecord[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ROMS, 'readonly');
      const req = tx.objectStore(STORE_ROMS).getAll();
      req.onsuccess = () => {
        const list = (req.result as StoredRomRecord[]) ?? [];
        list.sort((a, b) => a.createdAt - b.createdAt);
        resolve(list);
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to read ROMs'));
    });
  }

  async deleteRom(romId: string): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_ROMS, STORE_SAVES], 'readwrite');
      tx.objectStore(STORE_ROMS).delete(romId);

      // Clean up ALL associated Memory Card save records for this ROM
      const savesStore = tx.objectStore(STORE_SAVES);
      const romIndex = savesStore.index('by_romId');
      const cursorReq = romIndex.openKeyCursor(IDBKeyRange.only(romId));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          savesStore.delete(cursor.primaryKey);
          cursor.continue();
        }
      };

      // Also clean up any legacy v1 slot keys
      savesStore.delete(`${romId}_slot_1`);
      savesStore.delete(`${romId}_slot_2`);

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete ROM'));
    });
  }

  // ---------------------------------------------------------------------------
  // Memory Card Registry (Unlimited Creatable Cards)
  // ---------------------------------------------------------------------------

  /**
   * Returns all persisted Memory Cards sorted by creation time, seeding the
   * 4 default retro cards ("MAIN SAVE", "RPG SLOTS", "ARCADE", "BACKUP") on
   * first run.
   */
  async ensureAndGetMemoryCards(): Promise<StoredMemoryCardRecord[]> {
    const existing = await this.getAllMemoryCards();
    if (existing.length > 0) return existing;

    const now = Date.now();
    const seeded: StoredMemoryCardRecord[] = DEFAULT_MEMORY_CARDS.map(
      (def, idx) => ({
        id: def.id,
        label: def.label,
        colorHex: def.colorHex,
        createdAt: now + idx,
      }),
    );

    const db = await this.getDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MEMORY_CARDS, 'readwrite');
      const store = tx.objectStore(STORE_MEMORY_CARDS);
      for (const card of seeded) {
        store.put(card);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed to seed default memory cards'));
    });

    return seeded;
  }

  async getAllMemoryCards(): Promise<StoredMemoryCardRecord[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_MEMORY_CARDS, 'readonly');
      const req = tx.objectStore(STORE_MEMORY_CARDS).getAll();
      req.onsuccess = () => {
        const list = (req.result as StoredMemoryCardRecord[]) ?? [];
        list.sort((a, b) => a.createdAt - b.createdAt);
        resolve(list);
      };
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to read memory cards'));
    });
  }

  async saveMemoryCard(record: StoredMemoryCardRecord): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_MEMORY_CARDS, 'readwrite');
      tx.objectStore(STORE_MEMORY_CARDS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed to persist memory card'));
    });
  }

  /**
   * Computes active save-state counts per `memoryCardId` so each 3D card can
   * display its live save count on its procedural sticker label.
   */
  async countSavesByMemoryCard(): Promise<Map<MemoryCardId, number>> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const counts = new Map<MemoryCardId, number>();
      const tx = db.transaction(STORE_SAVES, 'readonly');
      const req = tx.objectStore(STORE_SAVES).getAll();
      req.onsuccess = () => {
        const records = (req.result as StoredSaveRecord[]) ?? [];
        for (const rec of records) {
          const cardId =
            rec.memoryCardId ??
            (rec.slot === 1
              ? 'memcard_main'
              : rec.slot === 2
                ? 'memcard_rpg'
                : null);
          if (!cardId) continue;
          counts.set(cardId, (counts.get(cardId) ?? 0) + 1);
        }
        resolve(counts);
      };
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to count memory card saves'));
    });
  }

  // ---------------------------------------------------------------------------
  // Dynamic Per-Memory-Card Save States (`${romId}_${memoryCardId}`)
  // ---------------------------------------------------------------------------

  async saveState(
    romId: string,
    memoryCardId: MemoryCardId,
    stateBlob: Blob,
    sramBlob?: Blob,
  ): Promise<void> {
    const db = await this.getDB();
    const record: StoredSaveRecord = {
      id: `${romId}_${memoryCardId}`,
      romId,
      memoryCardId,
      stateBlob,
      sramBlob,
      updatedAt: Date.now(),
    };
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SAVES, 'readwrite');
      tx.objectStore(STORE_SAVES).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed to save emulator state'));
    });
  }

  async loadState(
    romId: string,
    memoryCardId: MemoryCardId,
  ): Promise<StoredSaveRecord | null> {
    const db = await this.getDB();
    const key = `${romId}_${memoryCardId}`;
    const legacyKey =
      memoryCardId === 'memcard_main'
        ? `${romId}_slot_1`
        : memoryCardId === 'memcard_rpg'
          ? `${romId}_slot_2`
          : null;

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SAVES, 'readonly');
      const store = tx.objectStore(STORE_SAVES);
      const req = store.get(key);
      req.onsuccess = () => {
        const found = req.result as StoredSaveRecord | undefined;
        if (found) {
          resolve(found);
          return;
        }
        if (!legacyKey) {
          resolve(null);
          return;
        }
        const legacyReq = store.get(legacyKey);
        legacyReq.onsuccess = () =>
          resolve((legacyReq.result as StoredSaveRecord) ?? null);
        legacyReq.onerror = () => resolve(null);
      };
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to load emulator state'));
    });
  }
}
