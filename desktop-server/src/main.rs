#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod vault;
mod xbox_bridge;

use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, UdpSocket};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{ConnectInfo, State};
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use axum_server::tls_rustls::RustlsConfig;
use qrcode::render::unicode;
use qrcode::QrCode;
use rcgen::{generate_simple_self_signed, CertifiedKey};
use rust_embed::RustEmbed;
use serde::Serialize;

use crate::vault::{vault_router, VaultStore};
use crate::xbox_bridge::XboxBridgeHandle;

#[derive(RustEmbed)]
#[folder = "web-dist/"]
struct WebAssets;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LanInfo {
    portable_server: bool,
    vault_enabled: bool,
    webview_mode: bool,
    version: String,
    lan_ip: String,
    http_port: u16,
    https_port: u16,
    quest_https_url: String,
    pc_host_url: String,
    xbox_bridge_ws: String,
    xbox_driver_ready: bool,
    xbox_status: String,
    data_dir: String,
    rom_count: usize,
}

#[derive(Clone)]
struct AppState {
    lan_info: Arc<LanInfo>,
    vault: Arc<VaultStore>,
}

fn resolve_portable_data_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("RETRODOCK_DATA_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    // Portable mode: keep RetroDock_Data right next to RetroDock_XR_Portable.exe
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            let candidate = parent.join("RetroDock_Data");
            if std::fs::create_dir_all(&candidate).is_ok() {
                return candidate;
            }
        }
    }

    // Fallback to current working directory
    let fallback = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("RetroDock_Data");
    let _ = std::fs::create_dir_all(&fallback);
    fallback
}

fn detect_lan_ipv4() -> Ipv4Addr {
    for probe in ["8.8.8.8:80", "1.1.1.1:80", "192.168.1.1:80"] {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(probe).is_ok() {
                if let Ok(addr) = sock.local_addr() {
                    if let IpAddr::V4(ip) = addr.ip() {
                        if !ip.is_loopback() && !ip.is_unspecified() {
                            return ip;
                        }
                    }
                }
            }
        }
    }
    Ipv4Addr::LOCALHOST
}

fn pick_available_port(preferred: u16) -> u16 {
    for offset in 0..20u16 {
        let candidate = preferred.saturating_add(offset);
        if TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], candidate))).is_ok() {
            return candidate;
        }
    }
    preferred
}

fn env_port(name: &str, fallback: u16) -> u16 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(fallback)
}

async fn build_self_signed_tls(lan_ip: Ipv4Addr) -> RustlsConfig {
    let mut sans = vec![
        "localhost".to_string(),
        "127.0.0.1".to_string(),
        lan_ip.to_string(),
    ];
    if let Ok(host) = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")) {
        let trimmed = host.trim();
        if !trimmed.is_empty() && !sans.iter().any(|s| s.eq_ignore_ascii_case(trimmed)) {
            sans.push(trimmed.to_string());
        }
    }

    let CertifiedKey { cert, key_pair } =
        generate_simple_self_signed(sans).expect("Falha ao gerar certificado TLS local");

    RustlsConfig::from_pem(
        cert.pem().into_bytes(),
        key_pair.serialize_pem().into_bytes(),
    )
    .await
    .expect("Falha ao carregar configuracao rustls")
}

async fn api_lan_info(State(state): State<AppState>) -> Json<LanInfo> {
    let mut info = (*state.lan_info).clone();
    info.rom_count = state.vault.rom_count();
    Json(info)
}

async fn api_open_data_dir(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> StatusCode {
    let has_client_header = headers
        .get("x-retrodock-client")
        .and_then(|v| v.to_str().ok())
        == Some("1");
    if !addr.ip().is_loopback() || !has_client_header {
        return StatusCode::FORBIDDEN;
    }
    match open::that(state.vault.root_dir()) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

async fn api_open_external_browser(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> StatusCode {
    let has_client_header = headers
        .get("x-retrodock-client")
        .and_then(|v| v.to_str().ok())
        == Some("1");
    if !addr.ip().is_loopback() || !has_client_header {
        return StatusCode::FORBIDDEN;
    }
    match open::that(&state.lan_info.pc_host_url) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

async fn serve_embedded_asset(uri: Uri) -> Response {
    let raw_path = uri.path().trim_start_matches('/');
    let path = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };

    if let Some(asset) = WebAssets::get(path) {
        return build_asset_response(path, asset.data.into_owned());
    }

    // SPA fallback to index.html for routes without a file extension
    if !path.contains('.') {
        if let Some(index) = WebAssets::get("index.html") {
            return build_asset_response("index.html", index.data.into_owned());
        }
    }

    (StatusCode::NOT_FOUND, "404 Not Found").into_response()
}

fn build_asset_response(path: &str, body: Vec<u8>) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache_control = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };

    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, mime.as_ref().to_string()),
            (header::CACHE_CONTROL, cache_control.to_string()),
        ],
        body,
    )
        .into_response()
}

async fn http_fallback_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
) -> Response {
    let host_header = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let host_only = host_header.split(':').next().unwrap_or("").to_ascii_lowercase();

    let is_local = host_only.is_empty()
        || host_only == "localhost"
        || host_only == "127.0.0.1"
        || host_only == "[::1]";

    // WebXR on Quest 3 requires HTTPS on LAN IPs: redirect non-localhost HTTP traffic to HTTPS automatically
    if !is_local {
        let target_host = if host_only.is_empty() {
            state.lan_info.lan_ip.as_str()
        } else {
            host_only.as_str()
        };
        let path_and_query = uri
            .path_and_query()
            .map(|pq| pq.as_str())
            .unwrap_or("/");
        let redirect_url = format!(
            "https://{}:{}{}",
            target_host, state.lan_info.https_port, path_and_query
        );
        return Redirect::temporary(&redirect_url).into_response();
    }

    serve_embedded_asset(uri).await
}

fn print_banner(info: &LanInfo) {
    println!();
    println!("==================================================================");
    println!("   RETRODOCK XR // APP PORTATIL LAN + HOST VAULT v{}", info.version);
    println!("==================================================================");
    println!();
    println!("  [PC WINDOWS - APP / STREAMER]");
    println!("    -> {}", info.pc_host_url);
    println!();
    println!("  [META QUEST 3 / HEADSETS XR NA MESMA REDE WI-FI]");
    println!("    -> {}", info.quest_https_url);
    println!("       (Na 1a vez no navegador do Quest, clique em Avancado -> Prosseguir)");
    println!();
    println!("  [PASTA LOCAL DE ROMS, CAPAS, MEMORY CARDS E SAVES]");
    println!("    -> {}", info.data_dir);
    println!();
    println!("  [CONTROLE VIRTUAL XBOX 360 (WEBSOCKET BRIDGE)]");
    println!("    -> {}  [{}]", info.xbox_bridge_ws, info.xbox_status);
    println!();

    if let Ok(code) = QrCode::new(info.quest_https_url.as_bytes()) {
        let qr = code
            .render::<unicode::Dense1x2>()
            .dark_color(unicode::Dense1x2::Light)
            .light_color(unicode::Dense1x2::Dark)
            .quiet_zone(true)
            .build();
        for line in qr.lines() {
            println!("    {line}");
        }
        println!();
    }

    println!("==================================================================");
    println!();
}

#[cfg(windows)]
fn launch_native_webview_window(
    url: &str,
    webview_data_dir: PathBuf,
    version: &str,
) -> Result<(), String> {
    use tao::dpi::LogicalSize;
    use tao::event::{Event, WindowEvent};
    use tao::event_loop::{ControlFlow, EventLoop};
    use tao::window::WindowBuilder;
    use wry::{WebContext, WebViewBuilder};

    let _ = std::fs::create_dir_all(&webview_data_dir);

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title(format!("RetroDock XR v{version} — PC Host & Servidor LAN"))
        .with_inner_size(LogicalSize::new(1240.0, 820.0))
        .with_min_inner_size(LogicalSize::new(900.0, 620.0))
        .build(&event_loop)
        .map_err(|e| format!("Falha ao criar janela nativa: {e}"))?;

    let mut web_context = WebContext::new(Some(webview_data_dir));
    let _webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_background_color((13, 13, 18, 255))
        .with_autoplay(true)
        .with_url(url)
        .build(&window)
        .map_err(|e| format!("Falha ao iniciar WebView2: {e}"))?;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;

        if let Event::WindowEvent {
            event: WindowEvent::CloseRequested,
            ..
        } = event
        {
            *control_flow = ControlFlow::Exit;
        }
    });
}

fn main() {
    // Explicitly install pure-Rust `ring` CryptoProvider for rustls 0.23
    let _ = rustls::crypto::ring::default_provider().install_default();

    let args: Vec<String> = std::env::args().collect();
    let headless = args.iter().any(|a| a == "--headless" || a == "--no-window");
    let force_browser = args.iter().any(|a| a == "--browser");

    let data_dir = resolve_portable_data_dir();
    let webview_data_dir = data_dir.join("webview-cache");
    let vault = VaultStore::init(data_dir).expect("Falha ao inicializar pasta RetroDock_Data");

    let lan_ip = detect_lan_ipv4();
    let http_port = pick_available_port(env_port("RETRODOCK_HTTP_PORT", 8080));
    let https_port = pick_available_port(env_port("RETRODOCK_HTTPS_PORT", 8443));
    let ws_port = env_port("RETRODOCK_WS_PORT", 8765);

    let xbox_bridge = XboxBridgeHandle::init();
    let use_webview = cfg!(windows) && !headless && !force_browser;

    let lan_info = Arc::new(LanInfo {
        portable_server: true,
        vault_enabled: true,
        webview_mode: use_webview,
        version: env!("CARGO_PKG_VERSION").to_string(),
        lan_ip: lan_ip.to_string(),
        http_port,
        https_port,
        quest_https_url: format!("https://{lan_ip}:{https_port}"),
        pc_host_url: format!("http://127.0.0.1:{http_port}/?mode=pchost"),
        xbox_bridge_ws: format!("ws://127.0.0.1:{ws_port}"),
        xbox_driver_ready: xbox_bridge.driver_ready,
        xbox_status: xbox_bridge.status_message.clone(),
        data_dir: vault.root_dir().display().to_string(),
        rom_count: vault.rom_count(),
    });

    print_banner(&lan_info);

    let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<()>(1);
    let server_lan_info = Arc::clone(&lan_info);
    let server_vault = Arc::clone(&vault);

    // Run HTTPS LAN server, HTTP local server, Vault REST API, and Xbox 360 WS bridge on background Tokio runtime
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("Falha ao criar runtime Tokio");

        rt.block_on(async move {
            let tls_config = build_self_signed_tls(lan_ip).await;
            let state = AppState {
                lan_info: Arc::clone(&server_lan_info),
                vault: Arc::clone(&server_vault),
            };

            let https_router = Router::new()
                .route("/api/lan-info", get(api_lan_info))
                .nest("/api/vault", vault_router(Arc::clone(&server_vault)))
                .fallback(serve_embedded_asset)
                .with_state(state.clone());

            let https_addr = SocketAddr::from(([0, 0, 0, 0], https_port));
            tokio::spawn(async move {
                if let Err(err) = axum_server::bind_rustls(https_addr, tls_config)
                    .serve(https_router.into_make_service())
                    .await
                {
                    eprintln!("[HTTPS] Erro ao iniciar servidor em {https_addr}: {err}");
                }
            });

            let http_router = Router::new()
                .route("/api/lan-info", get(api_lan_info))
                .route("/api/open-data-dir", post(api_open_data_dir))
                .route("/api/open-external", post(api_open_external_browser))
                .nest("/api/vault", vault_router(Arc::clone(&server_vault)))
                .fallback(http_fallback_handler)
                .with_state(state);

            let http_addr = SocketAddr::from(([0, 0, 0, 0], http_port));
            match tokio::net::TcpListener::bind(http_addr).await {
                Ok(listener) => {
                    let _ = ready_tx.send(());
                    tokio::spawn(async move {
                        if let Err(err) = axum::serve(
                            listener,
                            http_router.into_make_service_with_connect_info::<SocketAddr>(),
                        )
                        .await
                        {
                            eprintln!("[HTTP] Erro no servidor local: {err}");
                        }
                    });
                }
                Err(err) => {
                    eprintln!("[HTTP] Nao foi possivel abrir {http_addr}: {err}");
                    let _ = ready_tx.send(());
                }
            }

            tokio::spawn(xbox_bridge::run_ws_server(ws_port, xbox_bridge));

            // Keep background runtime alive until process exits
            std::future::pending::<()>().await;
        });
    });

    // Wait briefly for the local HTTP server to bind before opening the WebView window
    let _ = ready_rx.recv_timeout(Duration::from_secs(3));

    #[cfg(windows)]
    if use_webview {
        if let Err(err) = launch_native_webview_window(
            &lan_info.pc_host_url,
            webview_data_dir,
            &lan_info.version,
        ) {
            eprintln!("[WebView] {err} — abrindo no navegador padrao como fallback.");
            let _ = open::that(&lan_info.pc_host_url);
            loop {
                std::thread::sleep(Duration::from_secs(60));
            }
        }
        return;
    }

    #[cfg(not(windows))]
    let _ = webview_data_dir;

    if !headless {
        let _ = open::that(&lan_info.pc_host_url);
    }

    // Keep process alive when running in --headless or --browser mode
    loop {
        std::thread::sleep(Duration::from_secs(60));
    }
}
