use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path as AxumPath, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

const MAX_ROM_BYTES: usize = 64 * 1024 * 1024; // 64 MB
const MAX_STATE_BYTES: usize = 32 * 1024 * 1024; // 32 MB
const MAX_COVER_BYTES: usize = 4 * 1024 * 1024; // 4 MB
const MAX_SRAM_BYTES: usize = 4 * 1024 * 1024; // 4 MB

const ALLOWED_EXTENSIONS: &[&str] = &[
    ".sfc", ".smc", ".gba", ".gb", ".gbc", ".md", ".gen", ".sms", ".nes", ".zip",
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RomMetadata {
    pub id: String,
    pub title: String,
    pub console_type: String,
    pub core: String,
    pub extension: String,
    pub shell_color: u32,
    pub created_at: u64,
    #[serde(default)]
    pub filename: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RomListItem {
    pub id: String,
    pub title: String,
    pub console_type: String,
    pub core: String,
    pub extension: String,
    pub shell_color: u32,
    pub created_at: u64,
    pub has_cover: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryCardRecord {
    pub id: String,
    pub label: String,
    pub color_hex: String,
    pub created_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMetaRecord {
    pub id: String,
    pub rom_id: String,
    pub memory_card_id: String,
    pub updated_at: u64,
    pub has_sram: bool,
}

pub struct VaultStore {
    root_dir: PathBuf,
    roms_dir: PathBuf,
    covers_dir: PathBuf,
    saves_dir: PathBuf,
    lock: Mutex<()>,
}

impl VaultStore {
    pub fn init(root_dir: PathBuf) -> std::io::Result<Arc<Self>> {
        let roms_dir = root_dir.join("roms");
        let covers_dir = root_dir.join("covers");
        let saves_dir = root_dir.join("saves");

        fs::create_dir_all(&roms_dir)?;
        fs::create_dir_all(&covers_dir)?;
        fs::create_dir_all(&saves_dir)?;

        let canonical_root = fs::canonicalize(&root_dir).unwrap_or(root_dir);
        let store = Arc::new(Self {
            roms_dir: canonical_root.join("roms"),
            covers_dir: canonical_root.join("covers"),
            saves_dir: canonical_root.join("saves"),
            root_dir: canonical_root,
            lock: Mutex::new(()),
        });

        // Ensure default memory cards exist on first boot
        let _ = store.ensure_memory_cards();
        Ok(store)
    }

    pub fn root_dir(&self) -> &Path {
        &self.root_dir
    }

    pub fn rom_count(&self) -> usize {
        self.list_roms().map(|v| v.len()).unwrap_or(0)
    }

    fn roms_index_path(&self) -> PathBuf {
        self.root_dir.join("roms_index.json")
    }

    fn memory_cards_path(&self) -> PathBuf {
        self.root_dir.join("memory_cards.json")
    }

    fn saves_index_path(&self) -> PathBuf {
        self.saves_dir.join("saves_index.json")
    }

    fn read_json_vec<T: for<'de> Deserialize<'de>>(&self, path: &Path) -> Vec<T> {
        fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn read_json_map<T: for<'de> Deserialize<'de>>(&self, path: &Path) -> HashMap<String, T> {
        fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn write_atomic(&self, target: &Path, data: &[u8]) -> std::io::Result<()> {
        let file_name = target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("vault_file");
        let tmp_path = target.with_file_name(format!(".{file_name}.{}.tmp", now_millis()));
        fs::write(&tmp_path, data)?;
        if let Err(err) = fs::rename(&tmp_path, target) {
            // On Windows, rename over an existing file can occasionally fail if briefly locked;
            // fall back to remove + rename while still preserving clean error reporting.
            if target.exists() {
                let _ = fs::remove_file(target);
                fs::rename(&tmp_path, target).map_err(|_| err)?;
            } else {
                let _ = fs::remove_file(&tmp_path);
                return Err(err);
            }
        }
        Ok(())
    }

    fn write_json_atomic<T: Serialize>(&self, target: &Path, value: &T) -> std::io::Result<()> {
        let bytes = serde_json::to_vec_pretty(value)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        self.write_atomic(target, &bytes)
    }

    fn safe_child_path(&self, base_dir: &Path, file_name: &str) -> Result<PathBuf, StatusCode> {
        if file_name.is_empty()
            || file_name.contains('/')
            || file_name.contains('\\')
            || file_name.contains("..")
            || file_name.contains('\0')
        {
            return Err(StatusCode::BAD_REQUEST);
        }
        let candidate = base_dir.join(file_name);
        if !candidate.starts_with(base_dir) {
            return Err(StatusCode::BAD_REQUEST);
        }
        Ok(candidate)
    }

    fn list_roms(&self) -> std::io::Result<Vec<RomListItem>> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut records: Vec<RomMetadata> = self.read_json_vec(&self.roms_index_path());
        let mut dirty = false;

        // Prune records whose backing file was manually removed by the user in Explorer
        let before_len = records.len();
        records.retain(|rec| {
            let fname = resolve_rom_filename(rec);
            self.roms_dir.join(fname).is_file()
        });
        if records.len() != before_len {
            dirty = true;
        }

        // Auto-discover ROM files dropped directly by the user into RetroDock_Data/roms/
        let known_files: HashSet<String> = records
            .iter()
            .map(|r| resolve_rom_filename(r).to_ascii_lowercase())
            .collect();

        if let Ok(entries) = fs::read_dir(&self.roms_dir) {
            let mut discovered: Vec<RomMetadata> = Vec::new();
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if file_name.starts_with('.') {
                    continue;
                }
                if known_files.contains(&file_name.to_ascii_lowercase()) {
                    continue;
                }
                if let Some(meta) = build_discovered_rom_meta(file_name) {
                    discovered.push(meta);
                }
            }
            if !discovered.is_empty() {
                discovered.sort_by(|a, b| a.title.cmp(&b.title));
                records.extend(discovered);
                dirty = true;
            }
        }

        records.sort_by_key(|r| r.created_at);
        if dirty {
            let _ = self.write_json_atomic(&self.roms_index_path(), &records);
        }

        let items = records
            .into_iter()
            .map(|r| {
                let has_cover = self.covers_dir.join(format!("{}.png", r.id)).is_file();
                RomListItem {
                    id: r.id,
                    title: r.title,
                    console_type: r.console_type,
                    core: r.core,
                    extension: r.extension,
                    shell_color: r.shell_color,
                    created_at: r.created_at,
                    has_cover,
                }
            })
            .collect();

        Ok(items)
    }

    fn get_rom_binary(&self, id: &str) -> Result<Vec<u8>, StatusCode> {
        validate_id(id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let records: Vec<RomMetadata> = self.read_json_vec(&self.roms_index_path());
        let record = records
            .iter()
            .find(|r| r.id == id)
            .ok_or(StatusCode::NOT_FOUND)?;
        let file_name = resolve_rom_filename(record);
        let path = self.safe_child_path(&self.roms_dir, &file_name)?;
        fs::read(&path).map_err(|_| StatusCode::NOT_FOUND)
    }

    fn save_rom_binary(&self, id: &str, bytes: &[u8]) -> Result<(), StatusCode> {
        validate_id(id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut records: Vec<RomMetadata> = self.read_json_vec(&self.roms_index_path());
        let ext = records
            .iter()
            .find(|r| r.id == id)
            .map(|r| sanitize_extension(&r.extension))
            .unwrap_or_else(|| ".bin".to_string());
        let file_name = format!("{id}{ext}");
        let path = self.safe_child_path(&self.roms_dir, &file_name)?;
        self.write_atomic(&path, bytes)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

        if let Some(rec) = records.iter_mut().find(|r| r.id == id) {
            rec.filename = file_name;
            let _ = self.write_json_atomic(&self.roms_index_path(), &records);
        }
        Ok(())
    }

    fn save_rom_meta(&self, id: &str, mut meta: RomMetadata) -> Result<(), StatusCode> {
        validate_id(id)?;
        let ext = validate_extension(&meta.extension)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut records: Vec<RomMetadata> = self.read_json_vec(&self.roms_index_path());

        let final_filename = format!("{id}{ext}");
        let final_path = self.safe_child_path(&self.roms_dir, &final_filename)?;

        // If binary was uploaded before metadata arrived (with temporary .bin suffix), rename it cleanly
        let temp_bin_path = self.safe_child_path(&self.roms_dir, &format!("{id}.bin"))?;
        if temp_bin_path.is_file() && temp_bin_path != final_path {
            if final_path.is_file() {
                let _ = fs::remove_file(&final_path);
            }
            let _ = fs::rename(&temp_bin_path, &final_path);
        }

        meta.id = id.to_string();
        meta.extension = ext;
        meta.title = meta.title.trim().chars().take(64).collect();
        if meta.title.is_empty() {
            meta.title = "UNTITLED ROM".to_string();
        }
        meta.filename = final_filename;
        if meta.created_at == 0 {
            meta.created_at = now_millis();
        }

        if let Some(existing) = records.iter_mut().find(|r| r.id == id) {
            *existing = meta;
        } else {
            records.push(meta);
        }

        self.write_json_atomic(&self.roms_index_path(), &records)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
    }

    fn get_rom_cover(&self, id: &str) -> Result<Vec<u8>, StatusCode> {
        validate_id(id)?;
        let path = self.safe_child_path(&self.covers_dir, &format!("{id}.png"))?;
        fs::read(&path).map_err(|_| StatusCode::NOT_FOUND)
    }

    fn save_rom_cover(&self, id: &str, bytes: &[u8]) -> Result<(), StatusCode> {
        validate_id(id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let path = self.safe_child_path(&self.covers_dir, &format!("{id}.png"))?;
        self.write_atomic(&path, bytes)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
    }

    fn delete_rom(&self, id: &str) -> Result<(), StatusCode> {
        validate_id(id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut records: Vec<RomMetadata> = self.read_json_vec(&self.roms_index_path());

        if let Some(pos) = records.iter().position(|r| r.id == id) {
            let removed = records.remove(pos);
            let file_name = resolve_rom_filename(&removed);
            if let Ok(path) = self.safe_child_path(&self.roms_dir, &file_name) {
                let _ = fs::remove_file(path);
            }
            let _ = self.write_json_atomic(&self.roms_index_path(), &records);
        }

        if let Ok(cover_path) = self.safe_child_path(&self.covers_dir, &format!("{id}.png")) {
            let _ = fs::remove_file(cover_path);
        }

        // Remove all associated save states & SRAM for this ROM
        let mut saves: HashMap<String, SaveMetaRecord> =
            self.read_json_map(&self.saves_index_path());
        let to_remove: Vec<String> = saves
            .iter()
            .filter(|(_, s)| s.rom_id == id)
            .map(|(k, _)| k.clone())
            .collect();
        for key in to_remove {
            if let Some(meta) = saves.remove(&key) {
                let stem = format!("{}__{}", meta.rom_id, meta.memory_card_id);
                if let Ok(p) = self.safe_child_path(&self.saves_dir, &format!("{stem}.state")) {
                    let _ = fs::remove_file(p);
                }
                if let Ok(p) = self.safe_child_path(&self.saves_dir, &format!("{stem}.sram")) {
                    let _ = fs::remove_file(p);
                }
            }
        }
        let _ = self.write_json_atomic(&self.saves_index_path(), &saves);

        Ok(())
    }

    fn ensure_memory_cards(&self) -> Result<Vec<MemoryCardRecord>, StatusCode> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut cards: Vec<MemoryCardRecord> = self.read_json_vec(&self.memory_cards_path());
        if cards.is_empty() {
            let now = now_millis();
            cards = vec![
                MemoryCardRecord {
                    id: "memcard_main".to_string(),
                    label: "MAIN SAVE".to_string(),
                    color_hex: "#2563eb".to_string(),
                    created_at: now,
                },
                MemoryCardRecord {
                    id: "memcard_rpg".to_string(),
                    label: "RPG SLOTS".to_string(),
                    color_hex: "#dc2626".to_string(),
                    created_at: now + 1,
                },
                MemoryCardRecord {
                    id: "memcard_arcade".to_string(),
                    label: "ARCADE".to_string(),
                    color_hex: "#10b981".to_string(),
                    created_at: now + 2,
                },
                MemoryCardRecord {
                    id: "memcard_backup".to_string(),
                    label: "BACKUP".to_string(),
                    color_hex: "#d97706".to_string(),
                    created_at: now + 3,
                },
            ];
            self.write_json_atomic(&self.memory_cards_path(), &cards)
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        }
        cards.sort_by_key(|c| c.created_at);
        Ok(cards)
    }

    fn save_memory_card(&self, id: &str, mut card: MemoryCardRecord) -> Result<(), StatusCode> {
        validate_id(id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut cards: Vec<MemoryCardRecord> = self.read_json_vec(&self.memory_cards_path());
        card.id = id.to_string();
        card.label = card.label.trim().chars().take(32).collect();
        if card.label.is_empty() {
            card.label = "MEMORY CARD".to_string();
        }
        if !is_valid_hex_color(&card.color_hex) {
            card.color_hex = "#2563eb".to_string();
        }
        if card.created_at == 0 {
            card.created_at = now_millis();
        }

        if let Some(existing) = cards.iter_mut().find(|c| c.id == id) {
            *existing = card;
        } else {
            cards.push(card);
        }

        self.write_json_atomic(&self.memory_cards_path(), &cards)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
    }

    fn count_saves_by_card(&self) -> HashMap<String, usize> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let saves: HashMap<String, SaveMetaRecord> = self.read_json_map(&self.saves_index_path());
        let mut counts: HashMap<String, usize> = HashMap::new();
        for rec in saves.values() {
            *counts.entry(rec.memory_card_id.clone()).or_insert(0) += 1;
        }
        counts
    }

    fn get_save_meta(&self, rom_id: &str, card_id: &str) -> Result<SaveMetaRecord, StatusCode> {
        validate_id(rom_id)?;
        validate_id(card_id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let key = format!("{rom_id}_{card_id}");
        let saves: HashMap<String, SaveMetaRecord> = self.read_json_map(&self.saves_index_path());
        let meta = saves.get(&key).cloned().ok_or(StatusCode::NOT_FOUND)?;
        let state_path = self.safe_child_path(&self.saves_dir, &format!("{rom_id}__{card_id}.state"))?;
        if !state_path.is_file() {
            return Err(StatusCode::NOT_FOUND);
        }
        Ok(meta)
    }

    fn get_save_state(&self, rom_id: &str, card_id: &str) -> Result<Vec<u8>, StatusCode> {
        validate_id(rom_id)?;
        validate_id(card_id)?;
        let path = self.safe_child_path(&self.saves_dir, &format!("{rom_id}__{card_id}.state"))?;
        fs::read(&path).map_err(|_| StatusCode::NOT_FOUND)
    }

    fn get_save_sram(&self, rom_id: &str, card_id: &str) -> Result<Vec<u8>, StatusCode> {
        validate_id(rom_id)?;
        validate_id(card_id)?;
        let path = self.safe_child_path(&self.saves_dir, &format!("{rom_id}__{card_id}.sram"))?;
        fs::read(&path).map_err(|_| StatusCode::NOT_FOUND)
    }

    fn save_state_binary(&self, rom_id: &str, card_id: &str, bytes: &[u8]) -> Result<(), StatusCode> {
        validate_id(rom_id)?;
        validate_id(card_id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let state_path =
            self.safe_child_path(&self.saves_dir, &format!("{rom_id}__{card_id}.state"))?;
        self.write_atomic(&state_path, bytes)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

        let sram_exists = self
            .safe_child_path(&self.saves_dir, &format!("{rom_id}__{card_id}.sram"))
            .map(|p| p.is_file())
            .unwrap_or(false);

        let key = format!("{rom_id}_{card_id}");
        let mut saves: HashMap<String, SaveMetaRecord> =
            self.read_json_map(&self.saves_index_path());
        saves.insert(
            key.clone(),
            SaveMetaRecord {
                id: key,
                rom_id: rom_id.to_string(),
                memory_card_id: card_id.to_string(),
                updated_at: now_millis(),
                has_sram: sram_exists,
            },
        );
        self.write_json_atomic(&self.saves_index_path(), &saves)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
    }

    fn save_sram_binary(&self, rom_id: &str, card_id: &str, bytes: &[u8]) -> Result<(), StatusCode> {
        validate_id(rom_id)?;
        validate_id(card_id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let sram_path =
            self.safe_child_path(&self.saves_dir, &format!("{rom_id}__{card_id}.sram"))?;
        self.write_atomic(&sram_path, bytes)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

        let key = format!("{rom_id}_{card_id}");
        let mut saves: HashMap<String, SaveMetaRecord> =
            self.read_json_map(&self.saves_index_path());
        if let Some(entry) = saves.get_mut(&key) {
            entry.has_sram = true;
            entry.updated_at = now_millis();
            let _ = self.write_json_atomic(&self.saves_index_path(), &saves);
        }
        Ok(())
    }
}

pub fn vault_router(store: Arc<VaultStore>) -> Router {
    Router::new()
        .route("/roms", get(handle_list_roms))
        .route("/roms/:id", delete(handle_delete_rom))
        .route("/roms/:id/meta", put(handle_put_rom_meta))
        .route(
            "/roms/:id/binary",
            get(handle_get_rom_binary)
                .put(handle_put_rom_binary)
                .layer(DefaultBodyLimit::max(MAX_ROM_BYTES)),
        )
        .route(
            "/roms/:id/cover",
            get(handle_get_rom_cover)
                .put(handle_put_rom_cover)
                .layer(DefaultBodyLimit::max(MAX_COVER_BYTES)),
        )
        .route("/memory-cards", get(handle_list_memory_cards))
        .route("/memory-cards/:id", put(handle_put_memory_card))
        .route("/saves/counts", get(handle_save_counts))
        .route("/saves/:rom_id/:card_id", get(handle_get_save_meta))
        .route(
            "/saves/:rom_id/:card_id/state",
            get(handle_get_save_state)
                .put(handle_put_save_state)
                .layer(DefaultBodyLimit::max(MAX_STATE_BYTES)),
        )
        .route(
            "/saves/:rom_id/:card_id/sram",
            get(handle_get_save_sram)
                .put(handle_put_save_sram)
                .layer(DefaultBodyLimit::max(MAX_SRAM_BYTES)),
        )
        .with_state(store)
}

async fn handle_list_roms(State(store): State<Arc<VaultStore>>) -> Result<Json<Vec<RomListItem>>, StatusCode> {
    store
        .list_roms()
        .map(Json)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

async fn handle_get_rom_binary(
    State(store): State<Arc<VaultStore>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Response, StatusCode> {
    let data = store.get_rom_binary(&id)?;
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/octet-stream")],
        data,
    )
        .into_response())
}

async fn handle_put_rom_binary(
    State(store): State<Arc<VaultStore>>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> StatusCode {
    match store.save_rom_binary(&id, &body) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(code) => code,
    }
}

async fn handle_put_rom_meta(
    State(store): State<Arc<VaultStore>>,
    AxumPath(id): AxumPath<String>,
    Json(meta): Json<RomMetadata>,
) -> StatusCode {
    match store.save_rom_meta(&id, meta) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(code) => code,
    }
}

async fn handle_get_rom_cover(
    State(store): State<Arc<VaultStore>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Response, StatusCode> {
    let data = store.get_rom_cover(&id)?;
    Ok((StatusCode::OK, [(header::CONTENT_TYPE, "image/png")], data).into_response())
}

async fn handle_put_rom_cover(
    State(store): State<Arc<VaultStore>>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> StatusCode {
    match store.save_rom_cover(&id, &body) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(code) => code,
    }
}

async fn handle_delete_rom(
    State(store): State<Arc<VaultStore>>,
    AxumPath(id): AxumPath<String>,
) -> StatusCode {
    match store.delete_rom(&id) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(code) => code,
    }
}

async fn handle_list_memory_cards(
    State(store): State<Arc<VaultStore>>,
) -> Result<Json<Vec<MemoryCardRecord>>, StatusCode> {
    store.ensure_memory_cards().map(Json)
}

async fn handle_put_memory_card(
    State(store): State<Arc<VaultStore>>,
    AxumPath(id): AxumPath<String>,
    Json(card): Json<MemoryCardRecord>,
) -> StatusCode {
    match store.save_memory_card(&id, card) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(code) => code,
    }
}

async fn handle_save_counts(
    State(store): State<Arc<VaultStore>>,
) -> Json<HashMap<String, usize>> {
    Json(store.count_saves_by_card())
}

async fn handle_get_save_meta(
    State(store): State<Arc<VaultStore>>,
    AxumPath((rom_id, card_id)): AxumPath<(String, String)>,
) -> Result<Json<SaveMetaRecord>, StatusCode> {
    store.get_save_meta(&rom_id, &card_id).map(Json)
}

async fn handle_get_save_state(
    State(store): State<Arc<VaultStore>>,
    AxumPath((rom_id, card_id)): AxumPath<(String, String)>,
) -> Result<Response, StatusCode> {
    let data = store.get_save_state(&rom_id, &card_id)?;
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/octet-stream")],
        data,
    )
        .into_response())
}

async fn handle_put_save_state(
    State(store): State<Arc<VaultStore>>,
    AxumPath((rom_id, card_id)): AxumPath<(String, String)>,
    body: Bytes,
) -> StatusCode {
    match store.save_state_binary(&rom_id, &card_id, &body) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(code) => code,
    }
}

async fn handle_get_save_sram(
    State(store): State<Arc<VaultStore>>,
    AxumPath((rom_id, card_id)): AxumPath<(String, String)>,
) -> Result<Response, StatusCode> {
    let data = store.get_save_sram(&rom_id, &card_id)?;
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/octet-stream")],
        data,
    )
        .into_response())
}

async fn handle_put_save_sram(
    State(store): State<Arc<VaultStore>>,
    AxumPath((rom_id, card_id)): AxumPath<(String, String)>,
    body: Bytes,
) -> StatusCode {
    match store.save_sram_binary(&rom_id, &card_id, &body) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(code) => code,
    }
}

fn validate_id(id: &str) -> Result<(), StatusCode> {
    if id.is_empty() || id.len() > 96 {
        return Err(StatusCode::BAD_REQUEST);
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(())
}

fn validate_extension(ext: &str) -> Result<String, StatusCode> {
    let lower = ext.trim().to_ascii_lowercase();
    if ALLOWED_EXTENSIONS.contains(&lower.as_str()) {
        Ok(lower)
    } else {
        Err(StatusCode::BAD_REQUEST)
    }
}

fn sanitize_extension(ext: &str) -> String {
    validate_extension(ext).unwrap_or_else(|_| ".sfc".to_string())
}

fn is_valid_hex_color(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7
        && bytes[0] == b'#'
        && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

fn resolve_rom_filename(record: &RomMetadata) -> String {
    if !record.filename.is_empty() {
        record.filename.clone()
    } else {
        format!("{}{}", record.id, sanitize_extension(&record.extension))
    }
}

fn build_discovered_rom_meta(file_name: &str) -> Option<RomMetadata> {
    let dot_pos = file_name.rfind('.')?;
    let ext = file_name[dot_pos..].to_ascii_lowercase();

    // Only auto-register uncompressed ROM extensions dropped manually into RetroDock_Data/roms/
    let (console_type, core, shell_color): (&str, &str, u32) = match ext.as_str() {
        ".sfc" | ".smc" => ("snes", "snes9x", 0xb7bcc5),
        ".gba" => ("gba", "mgba", 0x3c4092),
        ".gb" | ".gbc" => ("gbc", "gambatte", 0x7e4bc4),
        ".md" | ".gen" | ".sms" => ("megadrive", "genesis_plus_gx", 0x1d2027),
        ".nes" => ("nes", "fceumm", 0xc7ced6),
        _ => return None,
    };

    let stem = &file_name[..dot_pos];
    let title = clean_display_title(stem);
    let id = format!("fs_{:016x}", fnv1a_64(file_name.as_bytes()));

    Some(RomMetadata {
        id,
        title,
        console_type: console_type.to_string(),
        core: core.to_string(),
        extension: ext,
        shell_color,
        created_at: now_millis(),
        filename: file_name.to_string(),
    })
}

fn clean_display_title(stem: &str) -> String {
    let mut out = String::with_capacity(stem.len());
    let mut paren_depth: u32 = 0;
    let mut bracket_depth: u32 = 0;
    for ch in stem.chars() {
        match ch {
            '(' => paren_depth += 1,
            ')' => paren_depth = paren_depth.saturating_sub(1),
            '[' => bracket_depth += 1,
            ']' => bracket_depth = bracket_depth.saturating_sub(1),
            _ if paren_depth == 0 && bracket_depth == 0 => {
                if ch == '_' || ch == '-' {
                    out.push(' ');
                } else {
                    out.push(ch);
                }
            }
            _ => {}
        }
    }
    let collapsed: String = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let upper = collapsed.to_uppercase();
    if upper.is_empty() {
        "UNTITLED ROM".to_string()
    } else {
        upper.chars().take(32).collect()
    }
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
