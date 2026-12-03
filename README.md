<p align="center">
  <img src="src/assets/images/ultrasonic_link_logo_1795792117903.jpg" alt="Ultrasonic Link Logo" width="220" height="220" style="border-radius: 16px;">
</p>

<h1 align="center">Ultrasonic Link</h1>
<p align="center">
  <b>Tri-Band Hybrid Off-Grid Acoustic Communication Protocol &amp; Model Context Protocol (MCP) Server</b><br>
  <i>Engineered with precision by <a href="https://buruops.com">Buruops Intelligence Labs</a></i>
</p>

<p align="center">
  <a href="#-overview">Overview</a> •
  <a href="#-tri-band-architecture">Tri-Band Architecture</a> •
  <a href="#-core-specifications">Specifications</a> •
  <a href="#-quickstart">Quickstart</a> •
  <a href="#-mcp-integration">MCP Integration</a> •
  <a href="#-license">License</a>
</p>

---

## Overview

**Ultrasonic Link** is a production-grade, RF-inspired acoustic communication protocol and Model Context Protocol (MCP) server that enables AI agents, computers, IoT devices, and autonomous field nodes to synchronize clocks off-grid and exchange high-speed command packets without Wi-Fi, Bluetooth pairing, NTP, or GPS.

Developed by **Buruops Intelligence Labs** (`buruops.com`), Ultrasonic Link combines ultra-low-frequency planetary/infrasound synchronization (`< 20 Hz`), audible human Morse alerting (`900 Hz`), and high-speed inaudible ultrasonic data bursts (`18.4–19.6 kHz`) into a single modular Python & MCP stack.

---

## Tri-Band Architecture (Ultrasonic + Audible + Infrasound / Earth Pulse)

Off-grid nodes without internet (NTP) or GPS face two hard problems: **how to agree on synchronized sleep/wake listening windows**, and **how to wake distant low-power receivers before transmitting high-speed bursts**. Ultrasonic Link solves this with a three-layer acoustic hierarchy:

| Band | Frequency Range | Role | Transducer Hardware |
| :--- | :--- | :--- | :--- |
| **Infrasound & Earth Pulse** | `< 20 Hz` (`0.20 Hz` microbaroms, `7.83 Hz` Schumann, `12–16 Hz` wake pings) | Passive global heartbeat clock (PLL) & long-range low-power wake triggers | External MEMS barometer (BMP388 / DPS310), geophone, or piezo via UDP / Serial / I2C (or built-in laptop simulator) |
| **Human Audible Band** | `900 Hz` (18 WPM Morse) | Parallel human-attention alerts and emergency audible signaling | Standard speakers & microphones (`48 kHz`) |
| **Machine Ultrasonic Band** | `18.4 – 19.6 kHz` (4-MFSK @ 100 Bd) | High-speed, echo-resilient inaudible M2M data & `SYNC_BEACON` handoff | Standard speakers & microphones (`48 kHz`) |

### Transducer Physics Constraint (`< 20 Hz` vs. `18–20 kHz`)
Standard consumer laptop and smartphone speakers/microphones are mechanically and electronically high-pass filtered below **50–80 Hz** to protect small diaphragms and reject wind/handling rumble, so they cannot sense `0.20 Hz` microbaroms or `7.83 Hz` oscillations directly. Meanwhile, their **48,000 Hz** PCM audio codecs comfortably support both `900 Hz` audible Morse and `18.0–20.0 kHz` ultrasonic 4-MFSK.

Ultrasonic Link therefore splits acquisition cleanly:
- **Ultra-Low-Power `< 20 Hz` Layer (`earth_pulse_sync.py`)**: Runs at a decimated **100 Hz** DSP rate (preventing IIR pole crowding) fed either by an external ESP32/Raspberry Pi MEMS barometer or geophone (`HARDWARE` mode over UDP/Serial/I2C) or by the built-in atmospheric/seismic synthesizer (`SIMULATION` mode).
- **Duty-Cycled `48 kHz` Layer (`transceiver.py`)**: Keeps the power-hungry 48 kHz ultrasonic audio stream **asleep** until the Earth-Pulse PLL hits an agreed listening epoch or detects a `12–16 Hz` infrasound wake-up beacon—then wakes the ultrasonic 4-MFSK receiver to complete a Mode `00` `SYNC_BEACON` handoff and capture payload bursts.

---

## Core Specifications

- **Ultrasonic Sample Rate:** `48,000 Hz` (Nyquist `24 kHz`).
- **Machine Band (Inaudible M2M):** `18,400 Hz` to `19,600 Hz`.
  - **Echo-Resilient Cyclic Frequency Hopping (4-MFSK):** Cycles across `18.4 kHz`, `18.8 kHz`, `19.2 kHz`, and `19.6 kHz` on consecutive symbols so indoor room echoes reinforce rather than collide.
  - **Pulse Shaping:** 3.0 ms Hanning fade-in/fade-out envelope on every 10 ms (100 baud) symbol to eliminate audible speaker clicking.
- **Human Band (Audible Signaling):** `900 Hz` standard International Morse at 18 WPM, operable in parallel with ultrasonic M2M.
- **Infrasound / Earth-Pulse Layer:** `100 Hz` decimated DSP pipeline with 2nd-order Butterworth SOS bandpass filtering, quadrature PI Phase-Locked Loop (tracking phase and clock drift in ppm), and Goertzel adaptive-floor `12–16 Hz` wake-up beacon detection.
- **Ultrasonic Packet Frame Structure:**
  1. **Sync Chirp:** 20 ms linear frequency sweep (`18.0 → 20.0 kHz`) + 10 ms echo guard, detected via complex analytic FFT matched filtering.
  2. **Header (1 Byte):**
     - `bits [7:6]` **Mode:** `00` `SYNC_BEACON / WAKE_HANDOFF`, `01` `SILENT_M2M`, `10` `HUMAN_ALERT_M2M`, `11` `HUMAN_AUDIBLE_ONLY`.
     - `bits [5:2]` **Target Device ID:** `0000` broadcast, `0001`–`1111` node 1–15.
     - `bits [1:0]` **Priority:** `00` Low, `01` Normal, `10` High, `11` Critical.
  3. **Payload:** Variable-length ASCII/JSON command converted to Morse and packed into 2-bit symbols (`00` Gap, `01` Dot, `10` Dash, `11` EOF).
  4. **CRC-8 Checksum:** 1-byte SMBus CRC-8 (`0x07`) over Header + packed Payload.

---

## Repository Structure

- `python/acoustic_modem.py` — Ultrasonic & audible DSP framing engine (4-MFSK modulator, Goertzel demodulator, chirp matched filter, Mode `00` `SYNC_BEACON` handoff, loopback & `--earth-pulse-sim` CLI).
- `python/earth_pulse_sync.py` — Infrasound & Earth-Pulse synchronization module (0.20 Hz microbarom & 7.83 Hz Schumann quadrature PLL, 12–16 Hz wake beacon detector, Simulation & Hardware UDP/Serial/I2C bridges).
- `python/transceiver.py` — Hardware Audio I/O (`sounddevice` 48 kHz RX/TX, half-duplex holdoff, Earth-pulse duty-cycled sleep/wake supervision, `asyncio.Queue` bridge).
- `python/mcp_server.py` — FastMCP Server exposing acoustic TX/RX and off-grid synchronization tools to AI agents.
- `python/requirements.txt` — Minimal pinned dependencies (`numpy`, `scipy`, `sounddevice`, `mcp`, `pydantic`).

---

## Quickstart

### 1. Installation

```bash
git clone https://github.com/buruops/ultrasonic-link.git
cd ultrasonic-link/python

python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

### 2. Run the Room-Echo Loopback & Tri-Band Earth-Pulse Simulation

Test standard ultrasonic + audible Morse loopback (backward compatible):

```bash
python acoustic_modem.py --echo-ms 12.5 --echo-gain 0.42 --snr-db 10.0
```

Test full **Tri-Band Earth-Pulse PLL Lock + Infrasound Wake Beacon + Ultrasonic `SYNC_BEACON` Handoff** (no external sensors required):

```bash
# 7.83 Hz Schumann resonance mode (default)
python acoustic_modem.py --earth-pulse-sim --pulse-mode schumann

# 0.20 Hz oceanic microbarom mode
python acoustic_modem.py --earth-pulse-sim --pulse-mode microbarom

# Standalone Earth-Pulse PLL & beacon diagnostics
python earth_pulse_sync.py --mode schumann --drift-ppm 180 --noise 0.25
```

---

## Model Context Protocol (MCP) Integration

Ultrasonic Link ships with a native **FastMCP** server so AI agents can transmit acoustic packets, manage off-grid Earth-pulse duty cycling, and poll validated inbox frames.

### Running the MCP Server

```bash
# Software loopback + off-grid Earth-pulse duty-cycle simulation:
ACOUSTIC_LOOPBACK=1 ACOUSTIC_OFFGRID_DUTY_CYCLE=1 python mcp_server.py

# Live hardware mode with external UDP barometer/geophone on port 9420:
ACOUSTIC_NODE_ID=1 ACOUSTIC_OFFGRID_DUTY_CYCLE=1 \
  ACOUSTIC_EARTH_PULSE_INPUT=hardware ACOUSTIC_SENSOR_UDP_PORT=9420 \
  python mcp_server.py
```

### MCP Client Configuration

```json
{
  "mcpServers": {
    "ultrasonic-link": {
      "command": "/absolute/path/to/ultrasonic-link/python/.venv/bin/python",
      "args": ["/absolute/path/to/ultrasonic-link/python/mcp_server.py"],
      "env": {
        "ACOUSTIC_NODE_ID": "1",
        "ACOUSTIC_LOOPBACK": "0",
        "ACOUSTIC_OFFGRID_DUTY_CYCLE": "1",
        "ACOUSTIC_EARTH_PULSE_MODE": "schumann",
        "ACOUSTIC_EARTH_PULSE_INPUT": "simulation"
      }
    }
  }
}
```

### Exposed FastMCP Tools
- `send_machine_packet(target_id: int, command: str, human_alert: bool = False, priority: int = 1)`
- `broadcast_human_morse(message: str)`
- `read_acoustic_inbox(limit: int = 20, clear_after_read: bool = False)` — includes per-packet `rx_trigger` (`continuous`, `earth_pulse_window`, or `infrasound_beacon`) and `sync_epoch` metadata.
- `get_earth_pulse_sync_status()` — returns PLL phase lock state, estimated clock drift (ppm), detected ambient Earth-pulse frequency, and active listening window status.
- `set_offgrid_duty_cycle(enabled: bool, wake_on_infrasound: bool = True)` — toggles Earth-pulse-synchronized power-saving/listening mode.

---

## License

Distributed under the **Apache License 2.0**. See [`LICENSE`](LICENSE) for details.

Proudly engineered by **[Buruops Intelligence Labs](https://buruops.com)** — Advancing autonomous off-grid machine communication.
