const JSZIP_CDN_URL = 'https://esm.sh/jszip';

interface JsZipInstance {
  file(name: string, data: string): JsZipInstance;
  generateAsync(options: { type: 'blob'; compression?: 'DEFLATE' }): Promise<Blob>;
}

interface JsZipCtor {
  new (): JsZipInstance;
}

let cachedJsZipCtor: Promise<JsZipCtor> | null = null;

async function loadJsZipCtor(): Promise<JsZipCtor> {
  if (!cachedJsZipCtor) {
    cachedJsZipCtor = (async () => {
      const mod = (await import(
        /* @vite-ignore */ JSZIP_CDN_URL
      )) as unknown as { default?: JsZipCtor } & Partial<JsZipCtor>;
      const ctor = (mod.default ?? mod) as JsZipCtor;
      if (typeof ctor !== 'function') {
        throw new Error('Failed to load JSZip constructor from CDN.');
      }
      return ctor;
    })().catch((err) => {
      cachedJsZipCtor = null;
      throw err;
    });
  }
  return cachedJsZipCtor;
}

function buildPythonHostGuiSource(): string {
  return `"""
QUEST 3 // PC LINK HOST — Standalone Windows Desktop GUI & WebRTC Bridge
========================================================================
Combines:
  1. Dark-mode Desktop GUI (460x540, customtkinter with automatic tkinter fallback)
  2. Local HTTP capture server (http://127.0.0.1:8000) for hardware NVENC/AMF
     60fps screen + system audio WebRTC streaming over Trystero (quest-pclink-PIN)
  3. Local WebSocket Xbox 360 vgamepad bridge (ws://127.0.0.1:8765) with XInput
     Y-axis inversion and live visual controller monitor inside the GUI
  4. Built-in "Gerar .EXE Portátil" PyInstaller compiler button
"""

import asyncio
import http.server
import json
import os
import random
import shutil
import socketserver
import subprocess
import sys
import threading
import time
import tkinter as tk
import webbrowser
from typing import Dict, Optional, Set

try:
    import customtkinter as ctk
    HAS_CTK = True
except Exception:
    ctk = None
    HAS_CTK = False

try:
    import websockets
except ImportError:
    websockets = None

try:
    import vgamepad as vg
except Exception:
    vg = None


HTTP_HOST = "127.0.0.1"
HTTP_PORT = 8000
WS_HOST = "127.0.0.1"
WS_PORT = 8765

BG_DARK = "#0d0d12"
BG_PANEL = "#151520"
BG_CARD = "#1b1b29"
BORDER_HEX = "#2b2b40"
PURPLE = "#7c3aed"
PURPLE_HOVER = "#6d28d9"
ORANGE = "#fb923c"
ORANGE_HOVER = "#f97316"
GREEN = "#22c55e"
RED = "#ef4444"
TEXT_MAIN = "#f8fafc"
TEXT_MUTED = "#94a3b8"


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(v)))


def build_capture_bridge_html(pin: str) -> str:
    return f"""<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Quest 3 // PC Link Capture Bridge (PIN {pin})</title>
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #0d0d12;
      color: #f8fafc;
      font-family: "Segoe UI", system-ui, sans-serif;
      padding: 24px;
    }}
    .card {{
      width: min(520px, 100%);
      background: #151520;
      border: 1px solid #2b2b40;
      border-radius: 16px;
      padding: 28px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
    }}
    h1 {{
      margin: 0 0 6px;
      font-size: 20px;
      letter-spacing: 0.04em;
    }}
    .sub {{
      margin: 0 0 20px;
      color: #94a3b8;
      font-size: 13px;
    }}
    .pin-box {{
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #0d0d12;
      border: 1px solid #2b2b40;
      border-radius: 12px;
      padding: 14px 18px;
      margin-bottom: 18px;
    }}
    .pin-val {{
      font-family: Consolas, monospace;
      font-size: 32px;
      font-weight: 700;
      letter-spacing: 0.25em;
      color: #fb923c;
    }}
    .pill {{
      font-size: 12px;
      font-weight: 700;
      padding: 6px 12px;
      border-radius: 999px;
      background: rgba(124, 58, 237, 0.2);
      color: #c4b5fd;
    }}
    .pill.live {{ background: rgba(251, 146, 60, 0.2); color: #fb923c; }}
    .pill.ok {{ background: rgba(34, 197, 94, 0.2); color: #4ade80; }}
    button {{
      width: 100%;
      padding: 15px 18px;
      border: 0;
      border-radius: 10px;
      background: #7c3aed;
      color: #ffffff;
      font-size: 14px;
      font-weight: 700;
      letter-spacing: 0.03em;
      cursor: pointer;
    }}
    button:hover {{ background: #6d28d9; }}
    button.stop {{ background: #dc2626; }}
    video {{
      width: 100%;
      margin-top: 16px;
      border-radius: 10px;
      background: #09090d;
      border: 1px solid #2b2b40;
      display: none;
    }}
    .meta {{
      margin-top: 12px;
      font-size: 12px;
      color: #94a3b8;
      display: flex;
      justify-content: space-between;
    }}
  </style>
</head>
<body>
  <div class="card">
    <h1>QUEST 3 // PC LINK CAPTURE BRIDGE</h1>
    <p class="sub">Hardware-accelerated 60fps WebRTC streamer + local Xbox 360 XInput bridge</p>
    <div class="pin-box">
      <div class="pin-val">{pin}</div>
      <div id="statusPill" class="pill">AGUARDANDO CAPTURA</div>
    </div>
    <button id="toggleBtn">INICIAR CAPTURA 60FPS + ÁUDIO DO SISTEMA</button>
    <video id="preview" autoplay playsinline muted></video>
    <div class="meta">
      <span id="wsState">Xbox Bridge: conectando...</span>
      <span id="peerState">Quest 3: aguardando</span>
    </div>
  </div>
  <script type="module">
    import {{ joinRoom }} from "https://esm.sh/trystero/nostr";

    const PIN = "{pin}";
    const ROOM_ID = "quest-pclink-" + PIN;
    const APP_ID = "quest-pclink-stream-v1";

    const toggleBtn = document.getElementById("toggleBtn");
    const statusPill = document.getElementById("statusPill");
    const preview = document.getElementById("preview");
    const wsState = document.getElementById("wsState");
    const peerState = document.getElementById("peerState");

    let ws = null;
    let room = null;
    let stream = null;
    let peers = new Set();

    function sendBridgeStatus(state) {{
      if (ws && ws.readyState === WebSocket.OPEN) {{
        ws.send(JSON.stringify({{ type: "status", state }}));
      }}
    }}

    function connectBridge() {{
      ws = new WebSocket("ws://127.0.0.1:{WS_PORT}");
      ws.onopen = () => {{
        wsState.textContent = "Xbox Bridge: ATIVO (127.0.0.1:{WS_PORT})";
        wsState.style.color = "#4ade80";
        if (stream) sendBridgeStatus(peers.size > 0 ? "connected" : "streaming");
      }};
      ws.onclose = () => {{
        wsState.textContent = "Xbox Bridge: reconectando...";
        wsState.style.color = "#fb923c";
        setTimeout(connectBridge, 1500);
      }};
    }}
    connectBridge();

    function updateUi() {{
      if (!stream) {{
        statusPill.textContent = "AGUARDANDO CAPTURA";
        statusPill.className = "pill";
        toggleBtn.textContent = "INICIAR CAPTURA 60FPS + ÁUDIO DO SISTEMA";
        toggleBtn.className = "";
        preview.style.display = "none";
        peerState.textContent = "Quest 3: aguardando";
        sendBridgeStatus("idle");
        return;
      }}
      toggleBtn.textContent = "PARAR TRANSMISSÃO";
      toggleBtn.className = "stop";
      preview.style.display = "block";
      if (peers.size > 0) {{
        statusPill.textContent = "QUEST 3 CONECTADO";
        statusPill.className = "pill ok";
        peerState.textContent = "Quest 3: conectado (" + peers.size + ")";
        sendBridgeStatus("connected");
      }} else {{
        statusPill.textContent = "TRANSMITINDO 60FPS";
        statusPill.className = "pill live";
        peerState.textContent = "Quest 3: digite o PIN " + PIN;
        sendBridgeStatus("streaming");
      }}
    }}

    function stopStream() {{
      if (stream) {{
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }}
      if (room) {{
        try {{ room.leave(); }} catch (_) {{}}
        room = null;
      }}
      peers.clear();
      preview.srcObject = null;
      updateUi();
    }}

    async function startStream() {{
      try {{
        stream = await navigator.mediaDevices.getDisplayMedia({{
          video: {{ frameRate: {{ ideal: 60, max: 60 }} }},
          audio: true,
        }});
        preview.srcObject = stream;
        stream.getVideoTracks().forEach((track) => {{
          track.onended = () => stopStream();
        }});

        room = joinRoom({{ appId: APP_ID }}, ROOM_ID);
        room.addStream(stream);

        room.onPeerJoin((peerId) => {{
          peers.add(peerId);
          if (stream) room.addStream(stream, peerId);
          updateUi();
        }});

        room.onPeerLeave((peerId) => {{
          peers.delete(peerId);
          updateUi();
        }});

        const [, onPcPad] = room.makeAction("pcPad");
        onPcPad((packet) => {{
          if (ws && ws.readyState === WebSocket.OPEN) {{
            ws.send(JSON.stringify({{ type: "pcPad", payload: packet }}));
          }}
        }});

        updateUi();
      }} catch (err) {{
        console.error(err);
        stopStream();
      }}
    }}

    toggleBtn.addEventListener("click", () => {{
      if (stream) stopStream();
      else startStream();
    }});
  </script>
</body>
</html>
"""


class VirtualXboxController:
    def __init__(self) -> None:
        self.gamepad = None
        self.ready = False
        self.error = ""
        self.button_map = {}

        if vg is None:
            self.error = "vgamepad não instalado"
            return
        try:
            self.gamepad = vg.VX360Gamepad()
            self.ready = True
            self.button_map = {
                "a": vg.XUSB_BUTTON.XUSB_GAMEPAD_A,
                "b": vg.XUSB_BUTTON.XUSB_GAMEPAD_B,
                "x": vg.XUSB_BUTTON.XUSB_GAMEPAD_X,
                "y": vg.XUSB_BUTTON.XUSB_GAMEPAD_Y,
                "lb": vg.XUSB_BUTTON.XUSB_GAMEPAD_LEFT_SHOULDER,
                "rb": vg.XUSB_BUTTON.XUSB_GAMEPAD_RIGHT_SHOULDER,
                "back": vg.XUSB_BUTTON.XUSB_GAMEPAD_BACK,
                "start": vg.XUSB_BUTTON.XUSB_GAMEPAD_START,
                "l3": vg.XUSB_BUTTON.XUSB_GAMEPAD_LEFT_THUMB,
                "r3": vg.XUSB_BUTTON.XUSB_GAMEPAD_RIGHT_THUMB,
                "up": vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_UP,
                "down": vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_DOWN,
                "left": vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_LEFT,
                "right": vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_RIGHT,
            }
        except Exception as exc:
            self.error = f"Driver ViGEmBus ausente ({exc.__class__.__name__})"

    def apply(self, packet: Dict) -> Set[str]:
        active: Set[str] = set()
        axes = packet.get("axes") or [0.0, 0.0, 0.0, 0.0]
        triggers = packet.get("triggers") or [0.0, 0.0]
        buttons = packet.get("buttons") or {}

        lx = clamp(axes[0] if len(axes) > 0 else 0.0, -1.0, 1.0)
        ly = clamp(axes[1] if len(axes) > 1 else 0.0, -1.0, 1.0)
        rx = clamp(axes[2] if len(axes) > 2 else 0.0, -1.0, 1.0)
        ry = clamp(axes[3] if len(axes) > 3 else 0.0, -1.0, 1.0)
        lt = clamp(triggers[0] if len(triggers) > 0 else 0.0, 0.0, 1.0)
        rt = clamp(triggers[1] if len(triggers) > 1 else 0.0, 0.0, 1.0)

        if abs(lx) > 0.14 or abs(ly) > 0.14:
            active.add("LS")
        if abs(rx) > 0.14 or abs(ry) > 0.14:
            active.add("RS")
        if lt > 0.12:
            active.add("LT")
        if rt > 0.12:
            active.add("RT")
        for k in ("a", "b", "x", "y", "lb", "rb", "start", "back"):
            if buttons.get(k):
                active.add(k.upper())

        if not self.gamepad:
            return active

        # Invert Y-axis for XInput compatibility
        self.gamepad.left_joystick_float(x_value_float=lx, y_value_float=-ly)
        self.gamepad.right_joystick_float(x_value_float=rx, y_value_float=-ry)
        self.gamepad.left_trigger_float(value_float=lt)
        self.gamepad.right_trigger_float(value_float=rt)

        for key, xusb_btn in self.button_map.items():
            if buttons.get(key):
                self.gamepad.press_button(button=xusb_btn)
            else:
                self.gamepad.release_button(button=xusb_btn)

        self.gamepad.update()
        return active

    def reset(self) -> None:
        if not self.gamepad:
            return
        try:
            self.gamepad.reset()
            self.gamepad.update()
        except Exception:
            pass


class HostSharedState:
    def __init__(self, pin: str) -> None:
        self.lock = threading.Lock()
        self.pin = pin
        self.stream_state = "idle"  # idle | streaming | connected
        self.active_controls: Set[str] = set()
        self.last_input_ts = 0.0
        self.ws_clients = 0


class ReusableTCPServer(socketserver.TCPServer):
    allow_reuse_address = True


class Quest3PcLinkHostApp:
    def __init__(self) -> None:
        self.pin = f"{random.randint(1000, 9999)}"
        self.shared = HostSharedState(self.pin)
        self.xbox = VirtualXboxController()
        self.stop_event = threading.Event()
        self.http_server: Optional[ReusableTCPServer] = None
        self.indicator_widgets: Dict[str, object] = {}

        if HAS_CTK:
            ctk.set_appearance_mode("dark")
            ctk.set_default_color_theme("dark-blue")
            self.root = ctk.CTk()
            self.root.configure(fg_color=BG_DARK)
        else:
            self.root = tk.Tk()
            self.root.configure(bg=BG_DARK)

        self.root.title("QUEST 3 // PC LINK HOST")
        self.root.geometry("460x540")
        self.root.resizable(False, False)
        self.root.protocol("WM_DELETE_WINDOW", self.on_close)

        self._build_ui()
        self._start_background_services()
        self._refresh_ui()

    def _build_ui(self) -> None:
        if HAS_CTK:
            self._build_ctk_ui()
        else:
            self._build_tk_ui()

    def _build_ctk_ui(self) -> None:
        container = ctk.CTkFrame(self.root, fg_color=BG_DARK)
        container.pack(fill="both", expand=True, padx=22, pady=20)

        # Header + Status Pill
        header = ctk.CTkFrame(container, fg_color="transparent")
        header.pack(fill="x", pady=(0, 14))

        ctk.CTkLabel(
            header,
            text="QUEST 3 // PC LINK HOST",
            font=("Segoe UI", 17, "bold"),
            text_color=TEXT_MAIN,
        ).pack(anchor="w")

        self.status_pill = ctk.CTkLabel(
            header,
            text="AGUARDANDO CAPTURA",
            font=("Consolas", 11, "bold"),
            fg_color="#231c38",
            text_color="#c4b5fd",
            corner_radius=999,
            padx=12,
            pady=4,
        )
        self.status_pill.pack(anchor="w", pady=(8, 0))

        # Large 4-Digit PIN Card
        pin_card = ctk.CTkFrame(
            container,
            fg_color=BG_PANEL,
            border_width=1,
            border_color=BORDER_HEX,
            corner_radius=14,
        )
        pin_card.pack(fill="x", pady=(0, 16))

        ctk.CTkLabel(
            pin_card,
            text="PIN DE CONEXÃO (DIGITE NO QUEST 3)",
            font=("Consolas", 10, "bold"),
            text_color=TEXT_MUTED,
        ).pack(pady=(12, 2))

        pin_row = ctk.CTkFrame(pin_card, fg_color="transparent")
        pin_row.pack(fill="x", padx=18, pady=(0, 14))

        ctk.CTkLabel(
            pin_row,
            text=" ".join(self.pin),
            font=("Consolas", 36, "bold"),
            text_color=ORANGE,
        ).pack(side="left")

        self.copy_btn = ctk.CTkButton(
            pin_row,
            text="Copiar PIN",
            width=110,
            height=36,
            fg_color=BG_CARD,
            hover_color=PURPLE,
            border_width=1,
            border_color=BORDER_HEX,
            font=("Segoe UI", 12, "bold"),
            command=self._copy_pin,
        )
        self.copy_btn.pack(side="right")

        # Primary Action Button
        ctk.CTkButton(
            container,
            text="1. SELECIONAR TELA / JOGO E INICIAR STREAM",
            height=48,
            fg_color=PURPLE,
            hover_color=PURPLE_HOVER,
            font=("Segoe UI", 12, "bold"),
            corner_radius=10,
            command=self._open_capture_bridge,
        ).pack(fill="x", pady=(0, 16))

        # Live Virtual Xbox 360 Controller Monitor
        pad_card = ctk.CTkFrame(
            container,
            fg_color=BG_PANEL,
            border_width=1,
            border_color=BORDER_HEX,
            corner_radius=14,
        )
        pad_card.pack(fill="x", pady=(0, 16))

        pad_head = ctk.CTkFrame(pad_card, fg_color="transparent")
        pad_head.pack(fill="x", padx=14, pady=(12, 6))

        ctk.CTkLabel(
            pad_head,
            text="CONTROLE XBOX 360 VIRTUAL (ViGEmBus)",
            font=("Segoe UI", 11, "bold"),
            text_color=TEXT_MAIN,
        ).pack(side="left")

        self.vigem_label = ctk.CTkLabel(
            pad_head,
            text="ATIVO" if self.xbox.ready else "AUSENTE",
            font=("Consolas", 10, "bold"),
            text_color=GREEN if self.xbox.ready else RED,
        )
        self.vigem_label.pack(side="right")

        grid = ctk.CTkFrame(pad_card, fg_color="transparent")
        grid.pack(fill="x", padx=14, pady=(4, 14))

        for idx, label in enumerate(["LS", "RS", "LT", "RT", "A", "B", "X", "Y"]):
            lbl = ctk.CTkLabel(
                grid,
                text=label,
                width=42,
                height=34,
                fg_color=BG_CARD,
                text_color=TEXT_MUTED,
                font=("Consolas", 11, "bold"),
                corner_radius=8,
            )
            lbl.grid(row=idx // 4, column=idx % 4, padx=4, pady=4, sticky="ew")
            grid.grid_columnconfigure(idx % 4, weight=1)
            self.indicator_widgets[label] = lbl

        # Utility Footer: Compile Portable .EXE
        footer = ctk.CTkFrame(container, fg_color="transparent")
        footer.pack(fill="x", side="bottom")

        self.compile_status = ctk.CTkLabel(
            footer,
            text="Pronto • HTTP :8000 | WS :8765",
            font=("Consolas", 10),
            text_color=TEXT_MUTED,
        )
        self.compile_status.pack(side="left")

        if not getattr(sys, "frozen", False):
            self.compile_btn = ctk.CTkButton(
                footer,
                text="Gerar .EXE Portátil",
                width=148,
                height=32,
                fg_color=BG_CARD,
                hover_color=ORANGE_HOVER,
                border_width=1,
                border_color=ORANGE,
                text_color=ORANGE,
                font=("Segoe UI", 11, "bold"),
                command=self._compile_exe_async,
            )
            self.compile_btn.pack(side="right")

    def _build_tk_ui(self) -> None:
        container = tk.Frame(self.root, bg=BG_DARK, padx=22, pady=20)
        container.pack(fill="both", expand=True)

        tk.Label(
            container,
            text="QUEST 3 // PC LINK HOST",
            bg=BG_DARK,
            fg=TEXT_MAIN,
            font=("Segoe UI", 15, "bold"),
            anchor="w",
        ).pack(fill="x")

        self.status_pill = tk.Label(
            container,
            text="AGUARDANDO CAPTURA",
            bg="#231c38",
            fg="#c4b5fd",
            font=("Consolas", 10, "bold"),
            padx=10,
            pady=4,
        )
        self.status_pill.pack(anchor="w", pady=(8, 14))

        pin_card = tk.Frame(
            container,
            bg=BG_PANEL,
            highlightbackground=BORDER_HEX,
            highlightthickness=1,
            padx=16,
            pady=12,
        )
        pin_card.pack(fill="x", pady=(0, 14))

        tk.Label(
            pin_card,
            text="PIN DE CONEXÃO (DIGITE NO QUEST 3)",
            bg=BG_PANEL,
            fg=TEXT_MUTED,
            font=("Consolas", 9, "bold"),
        ).pack(anchor="w")

        pin_row = tk.Frame(pin_card, bg=BG_PANEL)
        pin_row.pack(fill="x", pady=(4, 0))

        tk.Label(
            pin_row,
            text=" ".join(self.pin),
            bg=BG_PANEL,
            fg=ORANGE,
            font=("Consolas", 30, "bold"),
        ).pack(side="left")

        self.copy_btn = tk.Button(
            pin_row,
            text="Copiar PIN",
            bg=BG_CARD,
            fg=TEXT_MAIN,
            activebackground=PURPLE,
            activeforeground=TEXT_MAIN,
            relief="flat",
            padx=12,
            pady=6,
            font=("Segoe UI", 10, "bold"),
            command=self._copy_pin,
        )
        self.copy_btn.pack(side="right")

        tk.Button(
            container,
            text="1. SELECIONAR TELA / JOGO E INICIAR STREAM",
            bg=PURPLE,
            fg=TEXT_MAIN,
            activebackground=PURPLE_HOVER,
            activeforeground=TEXT_MAIN,
            relief="flat",
            pady=13,
            font=("Segoe UI", 10, "bold"),
            command=self._open_capture_bridge,
        ).pack(fill="x", pady=(0, 14))

        pad_card = tk.Frame(
            container,
            bg=BG_PANEL,
            highlightbackground=BORDER_HEX,
            highlightthickness=1,
            padx=14,
            pady=12,
        )
        pad_card.pack(fill="x", pady=(0, 14))

        pad_head = tk.Frame(pad_card, bg=BG_PANEL)
        pad_head.pack(fill="x", pady=(0, 8))

        tk.Label(
            pad_head,
            text="CONTROLE XBOX 360 VIRTUAL",
            bg=BG_PANEL,
            fg=TEXT_MAIN,
            font=("Segoe UI", 10, "bold"),
        ).pack(side="left")

        self.vigem_label = tk.Label(
            pad_head,
            text="ATIVO" if self.xbox.ready else "AUSENTE",
            bg=BG_PANEL,
            fg=GREEN if self.xbox.ready else RED,
            font=("Consolas", 9, "bold"),
        )
        self.vigem_label.pack(side="right")

        grid = tk.Frame(pad_card, bg=BG_PANEL)
        grid.pack(fill="x")
        for idx, label in enumerate(["LS", "RS", "LT", "RT", "A", "B", "X", "Y"]):
            lbl = tk.Label(
                grid,
                text=label,
                bg=BG_CARD,
                fg=TEXT_MUTED,
                font=("Consolas", 10, "bold"),
                pady=6,
            )
            lbl.grid(row=idx // 4, column=idx % 4, padx=4, pady=4, sticky="ew")
            grid.grid_columnconfigure(idx % 4, weight=1)
            self.indicator_widgets[label] = lbl

        footer = tk.Frame(container, bg=BG_DARK)
        footer.pack(fill="x", side="bottom")

        self.compile_status = tk.Label(
            footer,
            text="Pronto • HTTP :8000 | WS :8765",
            bg=BG_DARK,
            fg=TEXT_MUTED,
            font=("Consolas", 9),
        )
        self.compile_status.pack(side="left")

        if not getattr(sys, "frozen", False):
            self.compile_btn = tk.Button(
                footer,
                text="Gerar .EXE Portátil",
                bg=BG_CARD,
                fg=ORANGE,
                relief="flat",
                padx=10,
                pady=5,
                font=("Segoe UI", 9, "bold"),
                command=self._compile_exe_async,
            )
            self.compile_btn.pack(side="right")

    def _copy_pin(self) -> None:
        self.root.clipboard_clear()
        self.root.clipboard_append(self.pin)
        if HAS_CTK:
            self.copy_btn.configure(text="Copiado!")
            self.root.after(1500, lambda: self.copy_btn.configure(text="Copiar PIN"))
        else:
            self.copy_btn.config(text="Copiado!")
            self.root.after(1500, lambda: self.copy_btn.config(text="Copiar PIN"))

    def _open_capture_bridge(self) -> None:
        webbrowser.open(f"http://{HTTP_HOST}:{HTTP_PORT}")

    def _compile_exe_async(self) -> None:
        if getattr(sys, "frozen", False):
            return
        self._set_compile_status("Compilando .EXE...")
        threading.Thread(target=self._run_pyinstaller, daemon=True).start()

    def _run_pyinstaller(self) -> None:
        script_path = os.path.abspath(__file__)
        work_dir = os.path.dirname(script_path)
        cmd = [
            sys.executable,
            "-m",
            "PyInstaller",
            "--noconfirm",
            "--onefile",
            "--windowed",
            "--name",
            "Quest3_PCLink_Host",
            "--collect-all",
            "vgamepad",
            "--collect-all",
            "customtkinter",
            script_path,
        ]
        try:
            proc = subprocess.run(
                cmd,
                cwd=work_dir,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            if proc.returncode == 0:
                dist_exe = os.path.join(work_dir, "dist", "Quest3_PCLink_Host.exe")
                target_exe = os.path.join(work_dir, "Quest3_PCLink_Host.exe")
                if os.path.exists(dist_exe):
                    shutil.copy2(dist_exe, target_exe)
                self._set_compile_status("Quest3_PCLink_Host.exe gerado!")
            else:
                self._set_compile_status("Erro no PyInstaller (rode COMPILAR_EXE.bat)")
        except Exception:
            self._set_compile_status("PyInstaller não encontrado")

    def _set_compile_status(self, text: str) -> None:
        def update() -> None:
            if HAS_CTK:
                self.compile_status.configure(text=text)
            else:
                self.compile_status.config(text=text)

        self.root.after(0, update)

    def _start_background_services(self) -> None:
        threading.Thread(target=self._run_http_server, daemon=True).start()
        if websockets is not None:
            threading.Thread(target=self._run_ws_server, daemon=True).start()

    def _run_http_server(self) -> None:
        html_bytes = build_capture_bridge_html(self.pin).encode("utf-8")

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(html_bytes)))
                self.end_headers()
                self.wfile.write(html_bytes)

            def log_message(self, format: str, *args) -> None:
                return

        try:
            self.http_server = ReusableTCPServer((HTTP_HOST, HTTP_PORT), Handler)
            self.http_server.serve_forever()
        except Exception:
            pass

    def _run_ws_server(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)

        async def serve() -> None:
            async def handler(ws) -> None:
                with self.shared.lock:
                    self.shared.ws_clients += 1
                try:
                    async for raw in ws:
                        try:
                            msg = json.loads(raw)
                        except json.JSONDecodeError:
                            continue
                        if not isinstance(msg, dict):
                            continue
                        if msg.get("type") == "status":
                            with self.shared.lock:
                                self.shared.stream_state = str(
                                    msg.get("state", "idle")
                                )
                            continue
                        packet = (
                            msg.get("payload", msg)
                            if msg.get("type") == "pcPad"
                            else msg
                        )
                        if (
                            "axes" in packet
                            or "buttons" in packet
                            or "triggers" in packet
                        ):
                            active = self.xbox.apply(packet)
                            with self.shared.lock:
                                self.shared.active_controls = active
                                self.shared.last_input_ts = time.monotonic()
                                self.shared.stream_state = "connected"
                except Exception:
                    pass
                finally:
                    with self.shared.lock:
                        self.shared.ws_clients = max(0, self.shared.ws_clients - 1)
                        if self.shared.ws_clients == 0:
                            self.shared.active_controls = set()
                            self.shared.stream_state = "idle"
                    self.xbox.reset()

            async with websockets.serve(handler, WS_HOST, WS_PORT):
                while not self.stop_event.is_set():
                    await asyncio.sleep(0.1)

        try:
            loop.run_until_complete(serve())
        except Exception:
            pass
        finally:
            self.xbox.reset()
            loop.close()

    def _refresh_ui(self) -> None:
        if self.stop_event.is_set():
            return

        with self.shared.lock:
            stream_state = self.shared.stream_state
            active = set(self.shared.active_controls)
            fresh = (time.monotonic() - self.shared.last_input_ts) < 0.3

        if stream_state == "connected":
            pill_text, pill_bg, pill_fg = "QUEST 3 CONECTADO", "#122b1e", "#4ade80"
        elif stream_state == "streaming":
            pill_text, pill_bg, pill_fg = "TRANSMITINDO 60FPS", "#331f12", ORANGE
        else:
            pill_text, pill_bg, pill_fg = "AGUARDANDO CAPTURA", "#231c38", "#c4b5fd"

        if HAS_CTK:
            self.status_pill.configure(
                text=pill_text, fg_color=pill_bg, text_color=pill_fg
            )
        else:
            self.status_pill.config(text=pill_text, bg=pill_bg, fg=pill_fg)

        for label, widget in self.indicator_widgets.items():
            lit = fresh and (label in active)
            bg = ORANGE if lit else BG_CARD
            fg = "#0d0d12" if lit else TEXT_MUTED
            if HAS_CTK:
                widget.configure(fg_color=bg, text_color=fg)
            else:
                widget.config(bg=bg, fg=fg)

        self.root.after(55, self._refresh_ui)

    def on_close(self) -> None:
        self.stop_event.set()
        self.xbox.reset()
        if self.http_server is not None:
            try:
                self.http_server.shutdown()
                self.http_server.server_close()
            except Exception:
                pass
        self.root.destroy()

    def run(self) -> None:
        self.root.mainloop()


if __name__ == "__main__":
    Quest3PcLinkHostApp().run()
`;
}

function buildCompileBatSource(): string {
  return `@echo off
chcp 65001 >nul
title Compilador Portátil - Quest 3 PC Link Host (.EXE)

echo ==============================================================
echo   QUEST 3 // PC LINK HOST - GERADOR DE EXECUTAVEL (.EXE)
echo ==============================================================
echo.

where python >nul 2>&1
if %errorlevel% neq 0 (
    echo [ERRO] Python nao encontrado no PATH do Windows.
    echo Instale o Python 3.10+ em https://www.python.org/downloads/
    echo (Marque a opcao "Add Python to PATH" durante a instalacao).
    pause
    exit /b 1
)

echo [1/3] Instalando dependencias (pyinstaller, websockets, vgamepad, customtkinter)...
python -m pip install --upgrade pip
pip install --upgrade pyinstaller websockets vgamepad customtkinter
if %errorlevel% neq 0 (
    echo [ERRO] Falha ao instalar pacotes via pip. Verifique sua conexao.
    pause
    exit /b 1
)

echo.
echo [2/3] Compilando Quest3_PCLink_Host.exe (sem janela de terminal)...
pyinstaller --noconfirm --onefile --windowed --name "Quest3_PCLink_Host" --collect-all vgamepad --collect-all customtkinter Quest3_PCLink_Host.py
if %errorlevel% neq 0 (
    echo [ERRO] Falha na compilacao do PyInstaller.
    pause
    exit /b 1
)

echo.
echo [3/3] Copiando executavel e limpando arquivos temporarios...
copy /Y "dist\\Quest3_PCLink_Host.exe" "Quest3_PCLink_Host.exe" >nul
rmdir /S /Q build 2>nul
rmdir /S /Q dist 2>nul
del /Q "Quest3_PCLink_Host.spec" 2>nul

echo.
echo ==============================================================
echo   SUCESSO! Arquivo gerado: Quest3_PCLink_Host.exe
echo ==============================================================
echo.
echo IMPORTANTE: Para que o controle virtual Xbox 360 funcione nos jogos
echo de PC, certifique-se de instalar o driver gratuito ViGEmBus:
echo   https://github.com/nefarius/ViGEmBus/releases
echo.
pause
`;
}

function buildReadmePtBrSource(): string {
  return `====================================================================
  QUEST 3 // PC LINK HOST — GUIA RAPIDO DE CONFIGURACAO (WINDOWS)
====================================================================

Este kit transforma o seu PC Windows em um host de streaming 60fps
com audio estereo e suporte completo a controle virtual Xbox 360
para o aplicativo RetroDock XR no Meta Quest 3.

CONTEUDO DO KIT:
  1. Quest3_PCLink_Host.py -> Aplicativo Desktop Dark Mode (GUI)
  2. COMPILAR_EXE.bat      -> Compilador 1-Clique para gerar .EXE portatil
  3. LEIA-ME.txt           -> Este guia rapido

--------------------------------------------------------------------
PASSO 1 — INSTALAR DRIVER DE CONTROLE VIRTUAL (ViGEmBus)
--------------------------------------------------------------------
Para que seus controles do Meta Quest 3 sejam reconhecidos como um
controle Xbox 360 real no Windows (Steam, PC Game Pass, emuladores):

  - Baixe e instale o driver oficial ViGEmBus (1 clique):
    https://github.com/nefarius/ViGEmBus/releases

(Sem o ViGEmBus, o streaming de video e audio continua funcionando
normalmente em modo somente video.)

--------------------------------------------------------------------
PASSO 2 — GERAR O EXECUTAVEL (.EXE) OU EXECUTAR VIA PYTHON
--------------------------------------------------------------------
Opcao A (Recomendado — 1 Clique para criar .EXE sem terminal):
  1. De dois cliques em "COMPILAR_EXE.bat".
  2. Aguarde a instalacao automatica e a compilacao.
  3. Abra o arquivo "Quest3_PCLink_Host.exe" criado na mesma pasta.

Opcao B (Rodar direto com Python 3.10+):
  pip install websockets vgamepad customtkinter
  python Quest3_PCLink_Host.py

--------------------------------------------------------------------
PASSO 3 — CONECTAR NO META QUEST 3
--------------------------------------------------------------------
1. No PC, abra o Quest3_PCLink_Host e clique em:
   "1. SELECIONAR TELA / JOGO E INICIAR STREAM"
2. Selecione a janela ou monitor desejado e marque "Compartilhar audio".
3. No Meta Quest 3, encaixe o cartucho roxo "PC LINK STREAM" no console
   e ligue a chave POWER.
4. Digite o PIN de 4 digitos exibido no PC e toque em LINK.

Bom jogo em 60fps na tela virtual do seu Quest 3!
`;
}

/**
 * Generates and downloads `Quest3_PCLink_Windows_Kit.zip` entirely client-side
 * using JSZip containing `Quest3_PCLink_Host.py`, `COMPILAR_EXE.bat`, and `LEIA-ME.txt`.
 */
export async function downloadPcHostKitZip(): Promise<void> {
  const JSZip = await loadJsZipCtor();
  const zip = new JSZip();

  zip.file('Quest3_PCLink_Host.py', buildPythonHostGuiSource());
  zip.file('COMPILAR_EXE.bat', buildCompileBatSource());
  zip.file('LEIA-ME.txt', buildReadmePtBrSource());

  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = 'Quest3_PCLink_Windows_Kit.zip';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();

  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 5000);
}
