import type {
  CartridgeStyle,
  CoreName,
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

interface RemoteRomListItem {
  id: string;
  title: string;
  consoleType: CartridgeStyle;
  core: CoreName;
  extension: string;
  shellColor: number;
  createdAt: number;
  hasCover: boolean;
}

interface RemoteSaveMeta {
  id: string;
  romId: string;
  memoryCardId: MemoryCardId;
  updatedAt: number;
  hasSram: boolean;
}

/**
 * Dual-mode persistence manager for RetroDock XR:
 * - **Host PC Shared Vault Mode** (auto-detected when served by `RetroDock_XR_Portable.exe`):
 *   Persists ROMs, box-art covers, Memory Cards, and Save States directly into
 *   the Host PC's `RetroDock_Data/` folder via `/api/vault/*`, automatically
 *   sharing the entire library and saves between the Windows desktop app and
 *   Meta Quest 3 headsets over LAN.
 * - **Local IndexedDB Fallback Mode**:
 *   When hosted statically (e.g. GitHub Pages or dev server), stores all data
 *   locally inside the browser's IndexedDB (`QuestRetroVaultDB`).
 */
export class QuestRetroVaultDB {
  private db: IDBDatabase | null = null;
  private initPromise: Promise<IDBDatabase> | null = null;
  private hostVaultProbe: Promise<boolean> | null = null;
  private usingHostPcVault = false;

  async init(): Promise<void> {
    const hasHostVault = await this.detectHostPcVault();
    if (!hasHostVault) {
      await this.getDB();
    }
  }

  isUsingHostPcVault(): boolean {
    return this.usingHostPcVault;
  }

  private detectHostPcVault(): Promise<boolean> {
    if (this.hostVaultProbe) return this.hostVaultProbe;

    this.hostVaultProbe = (async () => {
      if (typeof fetch === 'undefined') return false;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1200);
      try {
        const res = await fetch('/api/lan-info', {
          signal: controller.signal,
          cache: 'no-store',
        });
        if (!res.ok) return false;
        const info = (await res.json()) as {
          portableServer?: boolean;
          vaultEnabled?: boolean;
        };
        const enabled = Boolean(info.portableServer && info.vaultEnabled);
        this.usingHostPcVault = enabled;
        return enabled;
      } catch {
        this.usingHostPcVault = false;
        return false;
      } finally {
        clearTimeout(timer);
      }
    })();

    return this.hostVaultProbe;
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
    if (await this.detectHostPcVault()) {
      const idEnc = encodeURIComponent(record.id);

      // Upload binary first so the backing file is always present before metadata is indexed
      const binRes = await fetch(`/api/vault/roms/${idEnc}/binary`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: record.romBlob,
      });
      if (!binRes.ok) {
        throw new Error(`Host PC ROM upload failed (${binRes.status})`);
      }

      const metaRes = await fetch(`/api/vault/roms/${idEnc}/meta`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: record.id,
          title: record.title,
          consoleType: record.consoleType,
          core: record.core,
          extension: record.extension,
          shellColor: record.shellColor,
          createdAt: record.createdAt,
        }),
      });
      if (!metaRes.ok) {
        throw new Error(`Host PC ROM metadata save failed (${metaRes.status})`);
      }

      if (record.coverBlob) {
        await fetch(`/api/vault/roms/${idEnc}/cover`, {
          method: 'PUT',
          headers: { 'Content-Type': 'image/png' },
          body: record.coverBlob,
        });
      }
      return;
    }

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
    if (await this.detectHostPcVault()) {
      const res = await fetch(
        `/api/vault/roms/${encodeURIComponent(romId)}/cover`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'image/png' },
          body: coverBlob,
        },
      );
      if (!res.ok) {
        throw new Error(`Host PC cover save failed (${res.status})`);
      }
      return;
    }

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
    if (await this.detectHostPcVault()) {
      const listRes = await fetch('/api/vault/roms', { cache: 'no-store' });
      if (!listRes.ok) {
        throw new Error(`Failed to list Host PC ROMs (${listRes.status})`);
      }
      const items = (await listRes.json()) as RemoteRomListItem[];

      const hydrated = await Promise.all(
        items.map(async (item): Promise<StoredRomRecord | null> => {
          const idEnc = encodeURIComponent(item.id);
          const binRes = await fetch(`/api/vault/roms/${idEnc}/binary`, {
            cache: 'no-store',
          });
          if (!binRes.ok) return null;
          const romBlob = await binRes.blob();

          let coverBlob: Blob | undefined;
          if (item.hasCover) {
            try {
              const coverRes = await fetch(`/api/vault/roms/${idEnc}/cover`, {
                cache: 'no-store',
              });
              if (coverRes.ok) {
                coverBlob = await coverRes.blob();
              }
            } catch {
              // Cover art is optional
            }
          }

          return {
            id: item.id,
            title: item.title,
            consoleType: item.consoleType,
            core: item.core,
            extension: item.extension,
            romBlob,
            coverBlob,
            shellColor: item.shellColor,
            createdAt: item.createdAt,
          };
        }),
      );

      const records = hydrated.filter(
        (rec): rec is StoredRomRecord => rec !== null,
      );
      records.sort((a, b) => a.createdAt - b.createdAt);
      return records;
    }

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
    if (await this.detectHostPcVault()) {
      const res = await fetch(`/api/vault/roms/${encodeURIComponent(romId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        throw new Error(`Host PC ROM delete failed (${res.status})`);
      }
      return;
    }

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

  async ensureAndGetMemoryCards(): Promise<StoredMemoryCardRecord[]> {
    if (await this.detectHostPcVault()) {
      const res = await fetch('/api/vault/memory-cards', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`Failed to load Host PC Memory Cards (${res.status})`);
      }
      const cards = (await res.json()) as StoredMemoryCardRecord[];
      cards.sort((a, b) => a.createdAt - b.createdAt);
      return cards;
    }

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
    if (await this.detectHostPcVault()) {
      return this.ensureAndGetMemoryCards();
    }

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
    if (await this.detectHostPcVault()) {
      const res = await fetch(
        `/api/vault/memory-cards/${encodeURIComponent(record.id)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(record),
        },
      );
      if (!res.ok) {
        throw new Error(`Host PC Memory Card save failed (${res.status})`);
      }
      return;
    }

    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_MEMORY_CARDS, 'readwrite');
      tx.objectStore(STORE_MEMORY_CARDS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed to persist memory card'));
    });
  }

  async countSavesByMemoryCard(): Promise<Map<MemoryCardId, number>> {
    if (await this.detectHostPcVault()) {
      const res = await fetch('/api/vault/saves/counts', { cache: 'no-store' });
      const counts = new Map<MemoryCardId, number>();
      if (!res.ok) return counts;
      const raw = (await res.json()) as Record<string, number>;
      for (const [cardId, count] of Object.entries(raw)) {
        counts.set(cardId, count);
      }
      return counts;
    }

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
    if (await this.detectHostPcVault()) {
      const romEnc = encodeURIComponent(romId);
      const cardEnc = encodeURIComponent(memoryCardId);

      const stateRes = await fetch(
        `/api/vault/saves/${romEnc}/${cardEnc}/state`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: stateBlob,
        },
      );
      if (!stateRes.ok) {
        throw new Error(`Host PC saveState failed (${stateRes.status})`);
      }

      if (sramBlob) {
        await fetch(`/api/vault/saves/${romEnc}/${cardEnc}/sram`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: sramBlob,
        });
      }
      return;
    }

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
    if (await this.detectHostPcVault()) {
      const romEnc = encodeURIComponent(romId);
      const cardEnc = encodeURIComponent(memoryCardId);

      const metaRes = await fetch(`/api/vault/saves/${romEnc}/${cardEnc}`, {
        cache: 'no-store',
      });
      if (metaRes.status === 404) return null;
      if (!metaRes.ok) {
        throw new Error(`Host PC loadState meta failed (${metaRes.status})`);
      }
      const meta = (await metaRes.json()) as RemoteSaveMeta;

      const stateRes = await fetch(
        `/api/vault/saves/${romEnc}/${cardEnc}/state`,
        { cache: 'no-store' },
      );
      if (!stateRes.ok) return null;
      const stateBlob = await stateRes.blob();

      let sramBlob: Blob | undefined;
      if (meta.hasSram) {
        try {
          const sramRes = await fetch(
            `/api/vault/saves/${romEnc}/${cardEnc}/sram`,
            { cache: 'no-store' },
          );
          if (sramRes.ok) {
            sramBlob = await sramRes.blob();
          }
        } catch {
          // SRAM is optional
        }
      }

      return {
        id: meta.id,
        romId: meta.romId,
        memoryCardId: meta.memoryCardId,
        stateBlob,
        sramBlob,
        updatedAt: meta.updatedAt,
      };
    }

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
