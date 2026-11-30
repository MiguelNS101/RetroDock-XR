use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
struct PcPadPacket {
    #[serde(default)]
    axes: Vec<f32>,
    #[serde(default)]
    triggers: Vec<f32>,
    #[serde(default)]
    buttons: HashMap<String, bool>,
}

#[cfg(windows)]
enum BridgeCommand {
    Apply(PcPadPacket),
    Reset,
}

/// Standard XInput 16-bit button bitmasks (immutable Windows ABI constants).
#[cfg(windows)]
mod xinput_bits {
    pub const DPAD_UP: u16 = 0x0001;
    pub const DPAD_DOWN: u16 = 0x0002;
    pub const DPAD_LEFT: u16 = 0x0004;
    pub const DPAD_RIGHT: u16 = 0x0008;
    pub const START: u16 = 0x0010;
    pub const BACK: u16 = 0x0020;
    pub const LEFT_THUMB: u16 = 0x0040;
    pub const RIGHT_THUMB: u16 = 0x0080;
    pub const LEFT_SHOULDER: u16 = 0x0100;
    pub const RIGHT_SHOULDER: u16 = 0x0200;
    pub const A: u16 = 0x1000;
    pub const B: u16 = 0x2000;
    pub const X: u16 = 0x4000;
    pub const Y: u16 = 0x8000;
}

pub struct XboxBridgeHandle {
    pub driver_ready: bool,
    pub status_message: String,
    #[cfg(windows)]
    tx: Option<tokio::sync::mpsc::UnboundedSender<BridgeCommand>>,
}

impl XboxBridgeHandle {
    pub fn init() -> Arc<Self> {
        #[cfg(windows)]
        {
            let (cmd_tx, mut cmd_rx) = tokio::sync::mpsc::unbounded_channel::<BridgeCommand>();
            let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);

            std::thread::spawn(move || {
                let client = match vigem_client::Client::connect() {
                    Ok(c) => c,
                    Err(_) => {
                        let _ = ready_tx.send(Err(
                            "Driver ViGEmBus nao detectado (modo Video-Only; instale ViGEmBus para controle Xbox)".to_string(),
                        ));
                        return;
                    }
                };

                let mut target = vigem_client::Xbox360Wired::new(
                    client,
                    vigem_client::TargetId::XBOX360_WIRED,
                );
                if let Err(err) = target.plugin() {
                    let _ = ready_tx.send(Err(format!(
                        "Falha ao plugar controle Xbox 360 virtual ({err})"
                    )));
                    return;
                }
                if let Err(err) = target.wait_ready() {
                    let _ = ready_tx.send(Err(format!(
                        "ViGEmBus nao ficou pronto ({err})"
                    )));
                    return;
                }

                let _ = ready_tx.send(Ok(()));

                while let Some(cmd) = cmd_rx.blocking_recv() {
                    match cmd {
                        BridgeCommand::Apply(packet) => {
                            let gamepad = packet_to_xgamepad(&packet);
                            let _ = target.update(&gamepad);
                        }
                        BridgeCommand::Reset => {
                            let _ = target.update(&vigem_client::XGamepad::default());
                        }
                    }
                }
            });

            match ready_rx.recv() {
                Ok(Ok(())) => Arc::new(Self {
                    driver_ready: true,
                    status_message: "Controle Virtual Xbox 360 (ViGEmBus) ATIVO".to_string(),
                    tx: Some(cmd_tx),
                }),
                Ok(Err(msg)) => Arc::new(Self {
                    driver_ready: false,
                    status_message: msg,
                    tx: None,
                }),
                Err(_) => Arc::new(Self {
                    driver_ready: false,
                    status_message: "Falha ao inicializar thread do controle virtual Xbox 360"
                        .to_string(),
                    tx: None,
                }),
            }
        }

        #[cfg(not(windows))]
        {
            Arc::new(Self {
                driver_ready: false,
                status_message: "ViGEmBus disponivel apenas no Windows (modo Video-Only)".to_string(),
            })
        }
    }

    fn apply_packet(&self, packet: PcPadPacket) {
        #[cfg(windows)]
        {
            if let Some(tx) = &self.tx {
                let _ = tx.send(BridgeCommand::Apply(packet));
            }
        }

        #[cfg(not(windows))]
        {
            let _ = packet;
        }
    }

    fn reset_neutral(&self) {
        #[cfg(windows)]
        {
            if let Some(tx) = &self.tx {
                let _ = tx.send(BridgeCommand::Reset);
            }
        }
    }
}

#[cfg(windows)]
fn packet_to_xgamepad(packet: &PcPadPacket) -> vigem_client::XGamepad {
    let lx = packet.axes.first().copied().unwrap_or(0.0).clamp(-1.0, 1.0);
    let ly = packet.axes.get(1).copied().unwrap_or(0.0).clamp(-1.0, 1.0);
    let rx = packet.axes.get(2).copied().unwrap_or(0.0).clamp(-1.0, 1.0);
    let ry = packet.axes.get(3).copied().unwrap_or(0.0).clamp(-1.0, 1.0);

    let lt = packet.triggers.first().copied().unwrap_or(0.0).clamp(0.0, 1.0);
    let rt = packet.triggers.get(1).copied().unwrap_or(0.0).clamp(0.0, 1.0);

    let mut mask: u16 = 0;
    let pressed = |name: &str| packet.buttons.get(name).copied().unwrap_or(false);

    if pressed("up") {
        mask |= xinput_bits::DPAD_UP;
    }
    if pressed("down") {
        mask |= xinput_bits::DPAD_DOWN;
    }
    if pressed("left") {
        mask |= xinput_bits::DPAD_LEFT;
    }
    if pressed("right") {
        mask |= xinput_bits::DPAD_RIGHT;
    }
    if pressed("start") {
        mask |= xinput_bits::START;
    }
    if pressed("back") {
        mask |= xinput_bits::BACK;
    }
    if pressed("l3") {
        mask |= xinput_bits::LEFT_THUMB;
    }
    if pressed("r3") {
        mask |= xinput_bits::RIGHT_THUMB;
    }
    if pressed("lb") {
        mask |= xinput_bits::LEFT_SHOULDER;
    }
    if pressed("rb") {
        mask |= xinput_bits::RIGHT_SHOULDER;
    }
    if pressed("a") {
        mask |= xinput_bits::A;
    }
    if pressed("b") {
        mask |= xinput_bits::B;
    }
    if pressed("x") {
        mask |= xinput_bits::X;
    }
    if pressed("y") {
        mask |= xinput_bits::Y;
    }

    // Invert Y-axes so browser Gamepad API (-1 = up) matches XInput (+1 = up)
    vigem_client::XGamepad {
        buttons: vigem_client::XButtons::from(mask),
        left_trigger: (lt * 255.0).round() as u8,
        right_trigger: (rt * 255.0).round() as u8,
        thumb_lx: float_to_i16(lx),
        thumb_ly: float_to_i16(-ly),
        thumb_rx: float_to_i16(rx),
        thumb_ry: float_to_i16(-ry),
    }
}

#[cfg(windows)]
fn float_to_i16(v: f32) -> i16 {
    let clamped = v.clamp(-1.0, 1.0);
    if clamped >= 0.0 {
        (clamped * 32767.0).round() as i16
    } else {
        (clamped * 32768.0).round() as i16
    }
}

pub async fn run_ws_server(port: u16, handle: Arc<XboxBridgeHandle>) {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let app = Router::new()
        .route("/", get(ws_upgrade_handler))
        .with_state(handle);

    match tokio::net::TcpListener::bind(addr).await {
        Ok(listener) => {
            if let Err(err) = axum::serve(listener, app).await {
                eprintln!("[XboxBridge] Erro no servidor WebSocket: {err}");
            }
        }
        Err(err) => {
            eprintln!(
                "[XboxBridge] Porta ws://127.0.0.1:{port} ja esta em uso ({err}). Mantendo bridge externo."
            );
        }
    }
}

async fn ws_upgrade_handler(
    ws: WebSocketUpgrade,
    State(handle): State<Arc<XboxBridgeHandle>>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws_connection(socket, handle))
}

async fn handle_ws_connection(mut socket: WebSocket, handle: Arc<XboxBridgeHandle>) {
    println!("[XboxBridge] Pagina PC Host conectada em ws://127.0.0.1:8765");
    while let Some(Ok(msg)) = socket.recv().await {
        match msg {
            Message::Text(text) => {
                if let Ok(packet) = serde_json::from_str::<PcPadPacket>(&text) {
                    handle.apply_packet(packet);
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    handle.reset_neutral();
    println!("[XboxBridge] Conexao PC Host encerrada (controle resetado para neutro).");
}
