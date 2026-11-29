"""
Quest 3 // Xbox 360 Virtual Controller Bridge (Minimal Tray/Mini-Window App)
---------------------------------------------------------------------------
Listens on ws://127.0.0.1:8765 for `pcPad` telemetry JSON packets forwarded
by the RetroDock XR 2D Desktop PC Host page and injects them into a virtual
Xbox 360 controller via ViGEmBus (`vgamepad`), inverting analog Y-axes for
native XInput compatibility.

Build standalone .EXE (no console window):
  pyinstaller --noconfirm --onefile --windowed --name "Quest3_XboxBridge" --collect-all vgamepad pc-host/xbox_bridge.py
"""

import asyncio
import json
import threading
import time
import tkinter as tk
from typing import Dict, Optional, Set

try:
    import websockets
except ImportError as exc:  # pragma: no cover
    raise SystemExit(
        "Missing dependency 'websockets'. Run: pip install websockets vgamepad"
    ) from exc

try:
    import vgamepad as vg
except Exception:
    vg = None


WS_HOST = "127.0.0.1"
WS_PORT = 8765

BG_MAIN = "#0d0d12"
BG_CARD = "#15151f"
BORDER_COLOR = "#262638"
PURPLE = "#7c3aed"
ORANGE = "#fb923c"
GREEN = "#22c55e"
RED = "#ef4444"
TEXT_PRIMARY = "#f8fafc"
TEXT_MUTED = "#94a3b8"


def clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(val)))


class Xbox360ControllerAdapter:
    """Thread-safe wrapper around vgamepad.VX360Gamepad with XInput Y-axis inversion."""

    def __init__(self) -> None:
        self.gamepad = None
        self.driver_ready = False
        self.error_text = ""

        if vg is None:
            self.error_text = "vgamepad not installed"
            return

        try:
            self.gamepad = vg.VX360Gamepad()
            self.driver_ready = True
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
            self.gamepad = None
            self.driver_ready = False
            self.error_text = f"ViGEmBus missing ({exc.__class__.__name__})"
            self.button_map = {}

    def apply_packet(self, packet: Dict) -> Set[str]:
        """Applies a `pcPad` packet and returns a set of active label names."""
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

        for key, pressed in buttons.items():
            if pressed:
                active.add(str(key).upper())

        if not self.gamepad:
            return active

        # Invert Y-axes so browser Gamepad API (-1 = up) matches XInput (+1 = up)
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


class BridgeState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.connected_clients = 0
        self.active_inputs: Set[str] = set()
        self.last_packet_time = 0.0
        self.packets_received = 0


class XboxBridgeApp:
    """Minimal 320x160 dark desktop status window for the Xbox 360 WebSocket bridge."""

    def __init__(self) -> None:
        self.controller = Xbox360ControllerAdapter()
        self.state = BridgeState()
        self.loop: Optional[asyncio.AbstractEventLoop] = None
        self.stop_event = threading.Event()

        self.root = tk.Tk()
        self.root.title("Quest 3 Xbox Bridge")
        self.root.geometry("320x160")
        self.root.resizable(False, False)
        self.root.configure(bg=BG_MAIN)
        self.root.protocol("WM_DELETE_WINDOW", self.on_close)

        self._build_ui()
        self._start_ws_thread()
        self._schedule_ui_refresh()

    def _build_ui(self) -> None:
        outer = tk.Frame(self.root, bg=BG_MAIN, padx=14, pady=12)
        outer.pack(fill="both", expand=True)

        # Header row
        header = tk.Frame(outer, bg=BG_MAIN)
        header.pack(fill="x")

        tk.Label(
            header,
            text="QUEST 3 XBOX BRIDGE",
            bg=BG_MAIN,
            fg=TEXT_PRIMARY,
            font=("Segoe UI", 10, "bold"),
        ).pack(side="left")

        tk.Label(
            header,
            text=f"ws://127.0.0.1:{WS_PORT}",
            bg=BG_MAIN,
            fg=ORANGE,
            font=("Consolas", 8, "bold"),
        ).pack(side="right")

        # Status Card
        card = tk.Frame(
            outer,
            bg=BG_CARD,
            highlightbackground=BORDER_COLOR,
            highlightthickness=1,
            padx=10,
            pady=8,
        )
        card.pack(fill="x", pady=(10, 8))

        status_row = tk.Frame(card, bg=BG_CARD)
        status_row.pack(fill="x")

        self.status_dot = tk.Canvas(
            status_row, width=10, height=10, bg=BG_CARD, highlightthickness=0
        )
        self.status_dot.pack(side="left", padx=(0, 8))
        self.status_dot_oval = self.status_dot.create_oval(
            1, 1, 9, 9, fill=ORANGE, outline=""
        )

        self.status_label = tk.Label(
            status_row,
            text="Waiting for Browser Host...",
            bg=BG_CARD,
            fg=TEXT_PRIMARY,
            font=("Segoe UI", 9, "bold"),
            anchor="w",
        )
        self.status_label.pack(side="left", fill="x", expand=True)

        driver_text = (
            "ViGEmBus Xbox 360: READY"
            if self.controller.driver_ready
            else f"Driver Error: {self.controller.error_text}"
        )
        driver_color = GREEN if self.controller.driver_ready else RED
        self.driver_label = tk.Label(
            card,
            text=driver_text,
            bg=BG_CARD,
            fg=driver_color,
            font=("Consolas", 8),
            anchor="w",
        )
        self.driver_label.pack(fill="x", pady=(4, 0))

        # Live input readout bar
        input_row = tk.Frame(outer, bg=BG_MAIN)
        input_row.pack(fill="x", pady=(2, 0))

        tk.Label(
            input_row,
            text="INPUT:",
            bg=BG_MAIN,
            fg=TEXT_MUTED,
            font=("Consolas", 8, "bold"),
        ).pack(side="left")

        self.input_label = tk.Label(
            input_row,
            text="IDLE",
            bg=BG_MAIN,
            fg=PURPLE,
            font=("Consolas", 9, "bold"),
            anchor="w",
        )
        self.input_label.pack(side="left", padx=(6, 0), fill="x", expand=True)

    def _start_ws_thread(self) -> None:
        thread = threading.Thread(target=self._run_ws_server, daemon=True)
        thread.start()

    def _run_ws_server(self) -> None:
        self.loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self.loop)
        try:
            self.loop.run_until_complete(self._serve())
        except Exception:
            pass
        finally:
            self.controller.reset()
            self.loop.close()

    async def _serve(self) -> None:
        async def handler(websocket) -> None:
            with self.state.lock:
                self.state.connected_clients += 1
            try:
                async for raw_msg in websocket:
                    try:
                        data = json.loads(raw_msg)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(data, dict):
                        continue
                    # Support either raw pcPad packet or { type: 'pcPad', payload: ... }
                    packet = (
                        data.get("payload", data)
                        if data.get("type") == "pcPad"
                        else data
                    )
                    if "axes" in packet or "buttons" in packet or "triggers" in packet:
                        active = self.controller.apply_packet(packet)
                        with self.state.lock:
                            self.state.active_inputs = active
                            self.state.last_packet_time = time.monotonic()
                            self.state.packets_received += 1
            except Exception:
                pass
            finally:
                with self.state.lock:
                    self.state.connected_clients = max(
                        0, self.state.connected_clients - 1
                    )
                    if self.state.connected_clients == 0:
                        self.state.active_inputs = set()
                self.controller.reset()

        async with websockets.serve(handler, WS_HOST, WS_PORT):
            while not self.stop_event.is_set():
                await asyncio.sleep(0.1)

    def _schedule_ui_refresh(self) -> None:
        if self.stop_event.is_set():
            return
        with self.state.lock:
            clients = self.state.connected_clients
            active = sorted(self.state.active_inputs)
            recent = (time.monotonic() - self.state.last_packet_time) < 0.35

        if not self.controller.driver_ready:
            self.status_dot.itemconfig(self.status_dot_oval, fill=RED)
            self.status_label.config(text="Install ViGEmBus Driver")
        elif clients > 0:
            self.status_dot.itemconfig(self.status_dot_oval, fill=GREEN)
            self.status_label.config(
                text=f"Xbox 360 Active ({clients} browser link)"
            )
        else:
            self.status_dot.itemconfig(self.status_dot_oval, fill=ORANGE)
            self.status_label.config(text="Waiting for Browser Host...")

        if active and recent:
            summary = " ".join(active[:7])
            self.input_label.config(text=summary, fg=ORANGE)
        elif clients > 0:
            self.input_label.config(text="READY (NEUTRAL)", fg=GREEN)
        else:
            self.input_label.config(text="IDLE", fg=TEXT_MUTED)

        self.root.after(60, self._schedule_ui_refresh)

    def on_close(self) -> None:
        self.stop_event.set()
        self.controller.reset()
        self.root.destroy()

    def run(self) -> None:
        self.root.mainloop()


if __name__ == "__main__":
    app = XboxBridgeApp()
    app.run()
