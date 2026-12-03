"""Model Context Protocol (MCP) Server for Tri-Band Hybrid Acoustic Communication.

Exposes ultrasonic M2M packet transmission, parallel 900 Hz human Morse alerts,
<20 Hz Earth-Pulse off-grid synchronization & duty-cycle power management, and
real-time acoustic inbox polling to MCP-compatible AI agents via FastMCP.

Environment Variables:
  ACOUSTIC_NODE_ID           : Local node ID 1..15 (default: 1)
  ACOUSTIC_LOOPBACK          : "1" / "true" for software echo/noise loopback (default: "0")
  ACOUSTIC_INPUT_DEVICE      : Optional PortAudio microphone device index or substring
  ACOUSTIC_OUTPUT_DEVICE     : Optional PortAudio speaker device index or substring
  ACOUSTIC_OFFGRID_DUTY_CYCLE: "1" / "true" to start in Earth-pulse duty-cycled sleep (default: "0")
  ACOUSTIC_EARTH_PULSE_MODE  : "schumann" (7.83 Hz) or "microbarom" (0.20 Hz) (default: "schumann")
  ACOUSTIC_EARTH_PULSE_INPUT : "simulation" or "hardware" (default: "simulation")
  ACOUSTIC_SENSOR_UDP_PORT   : UDP port for hardware <20 Hz sensor bridge (default: 9420)
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator, Dict, Optional, Union

from mcp.server.fastmcp import Context, FastMCP

from acoustic_modem import PacketPriority
from transceiver import AcousticTransceiver

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
)
logger = logging.getLogger("acoustic.mcp")


def _parse_device_env(var_name: str) -> Optional[Union[int, str]]:
    raw = os.getenv(var_name, "").strip()
    if not raw:
        return None
    return int(raw) if raw.isdigit() else raw


def _parse_bool_env(var_name: str, default: bool = False) -> bool:
    raw = os.getenv(var_name, "").strip().lower()
    if not raw:
        return default
    return raw in ("1", "true", "yes", "on")


_active_transceiver: Optional[AcousticTransceiver] = None


@dataclass
class ServerState:
    transceiver: AcousticTransceiver


@asynccontextmanager
async def app_lifespan(server: FastMCP) -> AsyncIterator[ServerState]:
    """Start the background acoustic transceiver when MCP initializes and stop cleanly on exit."""
    global _active_transceiver
    node_id = int(os.getenv("ACOUSTIC_NODE_ID", "1"))
    loopback = _parse_bool_env("ACOUSTIC_LOOPBACK", default=False)
    offgrid_duty = _parse_bool_env("ACOUSTIC_OFFGRID_DUTY_CYCLE", default=False)
    pulse_mode = os.getenv("ACOUSTIC_EARTH_PULSE_MODE", "schumann").strip().lower()
    pulse_input = os.getenv("ACOUSTIC_EARTH_PULSE_INPUT", "simulation").strip().lower()
    sensor_port_raw = os.getenv("ACOUSTIC_SENSOR_UDP_PORT", "").strip()
    sensor_port = int(sensor_port_raw) if sensor_port_raw.isdigit() else None

    input_dev = _parse_device_env("ACOUSTIC_INPUT_DEVICE")
    output_dev = _parse_device_env("ACOUSTIC_OUTPUT_DEVICE")

    transceiver = AcousticTransceiver(
        node_id=node_id,
        input_device=input_dev,
        output_device=output_dev,
        loopback_mode=loopback,
        offgrid_duty_cycle=offgrid_duty,
        earth_pulse_mode=pulse_mode,
        earth_pulse_input=pulse_input,
        sensor_udp_port=sensor_port,
    )
    transceiver.start(loop=asyncio.get_running_loop())
    _active_transceiver = transceiver
    logger.info(
        "MCP Tri-Band Acoustic Server online (node_id=%d, loopback=%s, offgrid_duty=%s, pulse=%s)",
        node_id,
        loopback,
        offgrid_duty,
        pulse_mode,
    )
    try:
        yield ServerState(transceiver=transceiver)
    finally:
        _active_transceiver = None
        transceiver.stop()


mcp = FastMCP(
    "Ultrasonic Link — Tri-Band Acoustic Modem",
    lifespan=app_lifespan,
)


def _get_transceiver(ctx: Context) -> AcousticTransceiver:
    state: ServerState = ctx.request_context.lifespan_context
    return state.transceiver


# ---------------------------------------------------------------------------
# MCP Tools
# ---------------------------------------------------------------------------


@mcp.tool()
async def send_machine_packet(
    target_id: int,
    command: str,
    human_alert: bool = False,
    priority: int = 1,
    ctx: Context = None,  # type: ignore[assignment]
) -> Dict[str, object]:
    """Transmit a high-speed ultrasonic M2M packet (18.4-19.6 kHz MFSK).

    Args:
        target_id: 4-bit destination device ID (0 = broadcast, 1-15 = specific node).
        command: ASCII or JSON command payload encoded via 2-bit Morse + CRC-8.
        human_alert: If True, simultaneously plays 900 Hz 18 WPM audible Morse (Mode 10).
                     If False, transmits silently in ultrasonic band only (Mode 01).
        priority: 2-bit priority level (0=LOW, 1=NORMAL, 2=HIGH, 3=CRITICAL).
    """
    if not (0 <= target_id <= 15):
        raise ValueError("target_id must be between 0 (broadcast) and 15.")
    if not (0 <= priority <= 3):
        raise ValueError("priority must be between 0 (LOW) and 3 (CRITICAL).")
    if not command.strip():
        raise ValueError("command payload cannot be empty.")

    txrx = _get_transceiver(ctx)
    frame = await txrx.transmit_packet(
        target_id=target_id,
        command=command,
        human_alert=human_alert,
        priority=PacketPriority(priority),
    )

    return {
        "status": "transmitted",
        "mode": "HUMAN_ALERT_M2M" if human_alert else "SILENT_M2M",
        "target_id": target_id,
        "priority": PacketPriority(priority).name,
        "payload_normalized": command.upper(),
        "morse_representation": frame.morse_string,
        "header_hex": f"0x{frame.header_byte:02X}",
        "crc8_hex": f"0x{frame.crc8:02X}",
        "symbol_count": len(frame.symbols),
        "duration_ms": round(frame.duration_s * 1000.0, 1),
        "loopback_mode": txrx.loopback_mode,
    }


@mcp.tool()
async def broadcast_human_morse(
    message: str,
    ctx: Context = None,  # type: ignore[assignment]
) -> Dict[str, object]:
    """Broadcast an audible 900 Hz Morse alert at 18 WPM for nearby humans (Mode 11).

    Args:
        message: Plain text message to key in standard International Morse code.
    """
    if not message.strip():
        raise ValueError("message cannot be empty.")

    txrx = _get_transceiver(ctx)
    frame = await txrx.transmit_human_morse(message=message)

    return {
        "status": "broadcasted",
        "mode": "HUMAN_AUDIBLE_ONLY",
        "carrier_hz": 900.0,
        "speed_wpm": 18,
        "message_normalized": message.upper(),
        "morse_representation": frame.morse_string,
        "duration_ms": round(frame.duration_s * 1000.0, 1),
        "loopback_mode": txrx.loopback_mode,
    }


@mcp.tool()
async def get_earth_pulse_sync_status(
    ctx: Context = None,  # type: ignore[assignment]
) -> Dict[str, object]:
    """Return <20 Hz Earth-pulse PLL lock status, clock drift, ambient frequency, and listening window state."""
    txrx = _get_transceiver(ctx)
    return txrx.get_earth_pulse_sync_status()


@mcp.tool()
async def set_offgrid_duty_cycle(
    enabled: bool,
    wake_on_infrasound: bool = True,
    ctx: Context = None,  # type: ignore[assignment]
) -> Dict[str, object]:
    """Toggle Earth-pulse-synchronized power-saving/listening mode for off-grid operation.

    Args:
        enabled: When True, sleeps the 48 kHz ultrasonic receiver between Earth-pulse windows.
        wake_on_infrasound: When True, immediately wakes the ultrasonic RX on 12–16 Hz wake pings.
    """
    txrx = _get_transceiver(ctx)
    status = txrx.set_offgrid_duty_cycle(
        enabled=enabled,
        wake_on_infrasound=wake_on_infrasound,
    )
    return {
        "status": "updated",
        "offgrid_duty_cycle": enabled,
        "wake_on_infrasound": wake_on_infrasound,
        "earth_pulse_sync": status,
    }


@mcp.tool()
async def read_acoustic_inbox(
    limit: int = 20,
    clear_after_read: bool = False,
    ctx: Context = None,  # type: ignore[assignment]
) -> Dict[str, object]:
    """Retrieve recently decoded, CRC-8 verified acoustic packets from nearby devices.

    Each packet includes `rx_trigger` indicating whether it arrived during standard
    continuous listening (`continuous`), a passive Earth-pulse clock window
    (`earth_pulse_window`), or an intentional <20 Hz wake burst (`infrasound_beacon`).

    Args:
        limit: Maximum number of recent packets to return (default 20).
        clear_after_read: If True, flush returned packets from the inbox buffer.
    """
    txrx = _get_transceiver(ctx)
    packets = txrx.get_recent_packets(limit=limit, clear=clear_after_read)
    trigger_counts: Dict[str, int] = {
        "continuous": 0,
        "earth_pulse_window": 0,
        "infrasound_beacon": 0,
    }
    for pkt in packets:
        trigger_counts[pkt.rx_trigger] = trigger_counts.get(pkt.rx_trigger, 0) + 1

    return {
        "node_id": txrx.node_id,
        "loopback_mode": txrx.loopback_mode,
        "offgrid_duty_cycle": txrx.offgrid_duty_cycle,
        "packet_count": len(packets),
        "rx_trigger_summary": trigger_counts,
        "packets": [pkt.to_dict() for pkt in packets],
    }


# ---------------------------------------------------------------------------
# MCP Resource (Live Snapshot of Recent Acoustic Inbox & Earth-Pulse Sync)
# ---------------------------------------------------------------------------


@mcp.resource("acoustic://inbox/recent")
def acoustic_inbox_resource() -> str:
    """Read-only JSON resource returning the live buffered acoustic inbox and Earth-pulse sync."""
    if _active_transceiver is None:
        return json.dumps({"status": "initializing", "packets": []}, indent=2)
    packets = _active_transceiver.get_recent_packets(limit=20, clear=False)
    return json.dumps(
        {
            "protocol": "Tri-Band Hybrid Off-Grid Acoustic Protocol",
            "node_id": _active_transceiver.node_id,
            "sample_rate_hz": 48000,
            "ultrasonic_hop_hz": [18400, 18800, 19200, 19600],
            "human_morse_hz": 900,
            "human_morse_wpm": 18,
            "earth_pulse_sync": _active_transceiver.get_earth_pulse_sync_status(),
            "packet_count": len(packets),
            "packets": [pkt.to_dict() for pkt in packets],
        },
        indent=2,
    )


if __name__ == "__main__":
    mcp.run(transport="stdio")
