<p align="center">
  <img src="src/assets/images/ultrasonic_link_logo_1795792117903.jpg" alt="Ultrasonic Link Logo" width="220" height="220" style="border-radius: 16px;">
</p>

<h1 align="center">Ultrasonic Link</h1>
<p align="center">
  <b>Dual-Band Hybrid Acoustic Communication Protocol &amp; Model Context Protocol (MCP) Server</b><br>
  <i>Engineered with precision by <a href="https://buruops.com">Buruops Intelligence Labs</a></i>
</p>

<p align="center">
  <a href="#-overview">Overview</a> •
  <a href="#-core-architecture">Architecture</a> •
  <a href="#-quickstart">Quickstart</a> •
  <a href="#-mcp-integration">MCP Integration</a> •
  <a href="#-license">License</a>
</p>

---

## 🚀 Overview

**Ultrasonic Link** is a production-grade, RF-inspired acoustic communication protocol and Model Context Protocol (MCP) server that allows AI agents, computers, IoT devices, and autonomous nodes to exchange high-speed command packets through inaudible ultrasonic frequencies in parallel with human-audible Morse signaling.

Developed by **Buruops Intelligence Labs** (`buruops.com`), this protocol bridges physical acoustic transducers and digital agent frameworks. It enables reliable peer-to-peer air-gapped data transfer across rooms without relying on Wi-Fi, Bluetooth pairing, or cellular infrastructure.

---

## ⚡ Core Architecture & Specifications

- **Sample Rate:** `48,000 Hz` (standard hardware support up to 24 kHz Nyquist).
- **Machine Band (Inaudible M2M):** `18,400 Hz` to `19,600 Hz`.
  - **Echo-Resilient Frequency Hopping (4-MFSK):** Cycles across 4 orthogonal carriers (`18.4 kHz`, `18.8 kHz`, `19.2 kHz`, `19.6 kHz`) on consecutive symbols. Room reverberation and multipath echoes reinforce signal strength rather than causing inter-symbol interference.
  - **Pulse Shaping:** 3.0 ms Hanning fade-in/fade-out envelope on every tone burst to prevent audible speaker clicks.
  - **Speed:** 10 ms per symbol (100 baud effective rate).
- **Human Band (Audible Signaling):** `900 Hz` tone.
  - Operates in parallel when packets are flagged for human attention, playing standard International Morse code (18 WPM) alongside the high-speed ultrasonic data burst.
- **Frame Structure:**
  1. **Sync Chirp:** 20 ms linear frequency sweep from 18.0 kHz to 20.0 kHz for receiver wake-up and clock synchronization via FFT matched filtering.
  2. **Header (1 Byte):** 2-bit Mode (`01` Silent M2M, `10` Human Alert + M2M, `11` Human Audible Only) + 4-bit Target Device ID (`0000` broadcast, `0001`–`1111` specific node) + 2-bit Priority.
  3. **Payload:** Variable-length ASCII/JSON command converted to 2-bit Morse pairs.
  4. **CRC-8 Checksum:** 1-byte cyclic redundancy check (SMBus polynomial `0x07`) verifying packet integrity over distance.

---

## 📦 Repository Structure

- `python/acoustic_modem.py` — Core DSP & Framing Engine (MFSK modulator, Goertzel demodulator, chirp matched filter, channel simulator).
- `python/transceiver.py` — Hardware Audio I/O (`sounddevice` RX ring buffer, half-duplex TX holdoff, `asyncio.Queue` bridge).
- `python/mcp_server.py` — FastMCP Server exposing `send_machine_packet`, `broadcast_human_morse`, and `read_acoustic_inbox`.
- `python/requirements.txt` — Pinned dependency manifest (`numpy`, `scipy`, `sounddevice`, `mcp`, `pydantic`).

---

## 🛠️ Quickstart

### 1. Installation

```bash
git clone https://github.com/buruops/ultrasonic-link.git
cd ultrasonic-link/python

python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

### 2. Run the Echo & Noise Loopback Test

Test end-to-end modulation, multi-tap room echoes, and AWGN channel resilience without needing physical hardware:

```bash
python acoustic_modem.py --echo-ms 12.5 --echo-gain 0.42 --snr-db 10.0
```

---

## 🤖 Model Context Protocol (MCP) Integration

Ultrasonic Link includes a native **FastMCP** server enabling AI agents (such as Claude Desktop or custom LLM agents) to communicate acoustically with nearby devices.

### Running the MCP Server

```bash
# In software loopback mode (single machine):
ACOUSTIC_LOOPBACK=1 python mcp_server.py

# In live hardware mode (using microphone & speaker):
ACOUSTIC_NODE_ID=1 python mcp_server.py
```

### MCP Client Configuration (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "ultrasonic-link": {
      "command": "/absolute/path/to/ultrasonic-link/python/.venv/bin/python",
      "args": ["/absolute/path/to/ultrasonic-link/python/mcp_server.py"],
      "env": {
        "ACOUSTIC_NODE_ID": "1",
        "ACOUSTIC_LOOPBACK": "0"
      }
    }
  }
}
```

### Exposed MCP Tools
- `send_machine_packet(target_id: int, command: str, human_alert: bool = False, priority: int = 1)`
- `broadcast_human_morse(message: str)`
- `read_acoustic_inbox(limit: int = 20, clear_after_read: bool = False)`

---

## 📜 License

Distributed under the **Apache License 2.0 with Ethical Good-Use Provision**. See [`LICENSE`](LICENSE) for details.

Proudly engineered by **[Buruops Intelligence Labs](https://buruops.com)** — Advancing autonomous machine communication for the benefit of humanity.
