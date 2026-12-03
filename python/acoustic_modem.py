"""Dual-Band Hybrid Acoustic Communication Protocol — DSP & Framing Engine.

Implements a production-grade acoustic modem operating at 48,000 Hz sample rate
with two simultaneous signaling bands:
  1. Machine Band (Inaudible Ultrasonic M2M): 18.4 kHz – 19.6 kHz
     - 4-ary Echo-Resilient Cyclic Frequency Hopping MFSK:
       Base carriers = [18400, 18800, 19200, 19600] Hz (400 Hz orthogonal spacing)
       Symbol k carrying 2-bit value s_k in {0, 1, 2, 3} maps to carrier index
       c_k = (s_k + k) mod 4, spreading consecutive identical symbols across
       distinct sub-bands so room reverberation reinforces rather than collides.
     - Pulse shaping: 3.0 ms Hanning fade-in and fade-out envelope on every
       10.0 ms (480-sample) tone burst to eliminate audible speaker clicking.
     - Effective symbol rate: 100 baud (200 raw bps).
  2. Human Band (Audible Signaling): 900 Hz tone
     - Parallel standard International Morse code at 18 WPM (66.67 ms dot)
       shaped with 3.0 ms Hanning ramps for clean acoustic alerts.

Packet Frame Structure (Ultrasonic Band):
  [Sync Chirp: 20 ms 18.0->20.0 kHz] + [Guard: 10 ms]
  [Header: 1 Byte (4 x 2-bit symbols)]
      bits [7:6] Mode     : 00 Sync Beacon / Wake Handoff | 01 Silent M2M |
                            10 Human Alert + M2M | 11 Human Audible Only
      bits [5:2] TargetID : 0000 Broadcast | 0001..1111 Node 1..15
      bits [1:0] Priority : 00 Low | 01 Normal | 10 High | 11 Critical
  [Payload: Variable-length ASCII/JSON -> Morse -> 2-bit pairs]
      00 = Element / Character Gap (00,00 = Word Space)
      01 = Dot (.)
      10 = Dash (-)
      11 = End of Frame / Control Delimiter
  [CRC-8 Checksum: 1 Byte (4 x 2-bit symbols), poly 0x07 over Header + packed Payload]
"""

from __future__ import annotations

import argparse
import time
from dataclasses import dataclass, field
from enum import IntEnum
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
from scipy import signal

# ---------------------------------------------------------------------------
# Protocol Constants
# ---------------------------------------------------------------------------

SAMPLE_RATE: int = 48_000  # Hz (Nyquist = 24,000 Hz)

# Ultrasonic Machine Band (18.4 kHz – 19.6 kHz)
HOP_FREQUENCIES_HZ: Tuple[float, float, float, float] = (
    18_400.0,
    18_800.0,
    19_200.0,
    19_600.0,
)
SYMBOL_DURATION_MS: float = 10.0  # 100 baud
SYMBOL_SAMPLES: int = int(SAMPLE_RATE * SYMBOL_DURATION_MS / 1000.0)  # 480 samples
FADE_DURATION_MS: float = 3.0  # 3 ms Hanning fade-in / fade-out
FADE_SAMPLES: int = int(SAMPLE_RATE * FADE_DURATION_MS / 1000.0)  # 144 samples

# Sync Chirp (20 ms linear sweep 18.0 kHz -> 20.0 kHz + 10 ms echo guard)
CHIRP_START_HZ: float = 18_000.0
CHIRP_END_HZ: float = 20_000.0
CHIRP_DURATION_MS: float = 20.0
CHIRP_SAMPLES: int = int(SAMPLE_RATE * CHIRP_DURATION_MS / 1000.0)  # 960 samples
CHIRP_FADE_MS: float = 2.0
CHIRP_GUARD_MS: float = 10.0
CHIRP_GUARD_SAMPLES: int = int(SAMPLE_RATE * CHIRP_GUARD_MS / 1000.0)  # 480 samples

# Human Band (Audible 900 Hz Morse at 18 WPM, PARIS standard)
HUMAN_TONE_HZ: float = 900.0
HUMAN_WPM: float = 18.0
HUMAN_DOT_DURATION_S: float = 1.2 / HUMAN_WPM  # 66.67 ms (3200 samples)
HUMAN_DOT_SAMPLES: int = int(round(SAMPLE_RATE * HUMAN_DOT_DURATION_S))

# Receiver Tuning Parameters
ULTRASONIC_BP_LOW_HZ: float = 17_700.0
ULTRASONIC_BP_HIGH_HZ: float = 20_300.0
SYNC_NCC_THRESHOLD: float = 0.32
MAX_PAYLOAD_SYMBOLS: int = 2048  # Safety cap (~20.5 s max ultrasonic frame)

# 2-Bit Morse Symbol Alphabet
SYM_GAP: int = 0b00
SYM_DOT: int = 0b01
SYM_DASH: int = 0b10
SYM_EOF: int = 0b11


class PacketMode(IntEnum):
    """2-bit protocol operating mode encoded in header bits [7:6]."""

    SYNC_BEACON = 0b00  # Off-grid Earth-pulse / infrasound wake handoff & clock sync
    SILENT_M2M = 0b01
    HUMAN_ALERT_M2M = 0b10
    HUMAN_AUDIBLE_ONLY = 0b11


class PacketPriority(IntEnum):
    """2-bit packet priority encoded in header bits [1:0]."""

    LOW = 0b00
    NORMAL = 0b01
    HIGH = 0b10
    CRITICAL = 0b11


# ---------------------------------------------------------------------------
# International Morse + Extended JSON-Safe Punctuation Table
# ---------------------------------------------------------------------------

CHAR_TO_MORSE: Dict[str, str] = {
    # Letters A-Z
    "A": ".-",
    "B": "-...",
    "C": "-.-.",
    "D": "-..",
    "E": ".",
    "F": "..-.",
    "G": "--.",
    "H": "....",
    "I": "..",
    "J": ".---",
    "K": "-.-",
    "L": ".-..",
    "M": "--",
    "N": "-.",
    "O": "---",
    "P": ".--.",
    "Q": "--.-",
    "R": ".-.",
    "S": "...",
    "T": "-",
    "U": "..-",
    "V": "...-",
    "W": ".--",
    "X": "-..-",
    "Y": "-.--",
    "Z": "--..",
    # Digits 0-9
    "0": "-----",
    "1": ".----",
    "2": "..---",
    "3": "...--",
    "4": "....-",
    "5": ".....",
    "6": "-....",
    "7": "--...",
    "8": "---..",
    "9": "----.",
    # Standard ITU Punctuation
    ".": ".-.-.-",
    ",": "--..--",
    "?": "..--..",
    "'": ".----.",
    "!": "-.-.--",
    "/": "-..-.",
    "(": "-.--.",
    ")": "-.--.-",
    "&": ".-...",
    ":": "---...",
    ";": "-.-.-.",
    "=": "-...-",
    "+": ".-.-.",
    "-": "-....-",
    "_": "..--.-",
    '"': ".-..-.",
    "$": "...-..-",
    "@": ".--.-.",
    # Extended Collision-Free 6-Element Codes for JSON & Command Payloads
    "{": "-.--..",
    "}": "-.----",
    "[": "-..--.",
    "]": "-..---",
    "*": "....--",
    "#": ".....-",
    "%": "..-.--",
    "\\": "-..-..",
    "|": ".-....",
    "<": ".-..--",
    ">": "--..-.",
}

MORSE_TO_CHAR: Dict[str, str] = {code: ch for ch, code in CHAR_TO_MORSE.items()}
assert len(MORSE_TO_CHAR) == len(CHAR_TO_MORSE), "Duplicate Morse code mapping detected"


# ---------------------------------------------------------------------------
# Data Structures
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class AcousticPacket:
    """Validated packet decoded from the acoustic channel."""

    mode: PacketMode
    target_id: int
    priority: PacketPriority
    payload: str
    crc8: int
    crc_valid: bool
    snr_db: float = 0.0
    sync_confidence: float = 0.0
    timestamp: float = field(default_factory=time.time)
    band: str = "ultrasonic"
    rx_trigger: str = "continuous"  # "continuous" | "earth_pulse_window" | "infrasound_beacon"
    sync_epoch: Optional[int] = None

    def to_dict(self) -> Dict[str, object]:
        return {
            "mode": self.mode.name,
            "mode_bits": f"{int(self.mode):02b}",
            "target_id": self.target_id,
            "is_broadcast": self.target_id == 0,
            "priority": self.priority.name,
            "payload": self.payload,
            "crc8": f"0x{self.crc8:02X}",
            "crc_valid": self.crc_valid,
            "snr_db": round(self.snr_db, 2),
            "sync_confidence": round(self.sync_confidence, 4),
            "band": self.band,
            "rx_trigger": self.rx_trigger,
            "sync_epoch": self.sync_epoch,
            "timestamp": round(self.timestamp, 3),
        }


@dataclass(frozen=True)
class EncodedFrame:
    """Complete modulated waveform plus frame-level metadata."""

    waveform: np.ndarray
    ultrasonic_track: np.ndarray
    human_track: np.ndarray
    header_byte: int
    crc8: int
    symbols: List[int]
    morse_string: str
    duration_s: float


# ---------------------------------------------------------------------------
# CRC-8, Header Packing & 2-Bit Morse Codec Helpers
# ---------------------------------------------------------------------------


def crc8_smbus(data: bytes, poly: int = 0x07, init: int = 0x00) -> int:
    """Compute CRC-8 (CCITT / SMBus, polynomial x^8 + x^2 + x + 1)."""
    crc = init & 0xFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 0x80:
                crc = ((crc << 1) ^ poly) & 0xFF
            else:
                crc = (crc << 1) & 0xFF
    return crc


def pack_header(mode: PacketMode, target_id: int, priority: PacketPriority) -> int:
    """Pack 2-bit mode, 4-bit target ID (0..15), and 2-bit priority into 1 byte."""
    if not (0 <= target_id <= 15):
        raise ValueError(f"target_id must be in range 0..15, got {target_id}")
    return ((int(mode) & 0x03) << 6) | ((target_id & 0x0F) << 2) | (int(priority) & 0x03)


def unpack_header(header_byte: int) -> Tuple[PacketMode, int, PacketPriority]:
    """Unpack 1-byte header into (PacketMode, target_id, PacketPriority)."""
    mode_val = (header_byte >> 6) & 0x03
    if mode_val not in (0, 1, 2, 3):
        raise ValueError(f"Invalid mode bits: {mode_val:02b}")
    target_id = (header_byte >> 2) & 0x0F
    priority_val = header_byte & 0x03
    return PacketMode(mode_val), target_id, PacketPriority(priority_val)


def byte_to_2bit_symbols(value: int) -> List[int]:
    """Split an 8-bit integer into four 2-bit symbols (MSB first)."""
    v = value & 0xFF
    return [(v >> 6) & 0x03, (v >> 4) & 0x03, (v >> 2) & 0x03, v & 0x03]


def symbols_to_byte(symbols: Sequence[int]) -> int:
    """Reassemble four 2-bit symbols (MSB first) into a single byte."""
    if len(symbols) != 4:
        raise ValueError(f"Expected exactly 4 2-bit symbols, got {len(symbols)}")
    return (
        ((symbols[0] & 0x03) << 6)
        | ((symbols[1] & 0x03) << 4)
        | ((symbols[2] & 0x03) << 2)
        | (symbols[3] & 0x03)
    )


def pack_2bit_symbols(symbols: Sequence[int]) -> bytes:
    """Pack a sequence of 2-bit symbols into bytes (MSB first, zero-padded)."""
    out = bytearray()
    for i in range(0, len(symbols), 4):
        chunk = list(symbols[i : i + 4])
        while len(chunk) < 4:
            chunk.append(0)
        out.append(symbols_to_byte(chunk))
    return bytes(out)


def text_to_morse_symbols(text: str) -> Tuple[List[int], str]:
    """Convert ASCII/JSON text into 2-bit Morse pairs and human-readable Morse.

    Encoding:
      01 = Dot (.)
      10 = Dash (-)
      00 = Inter-character gap (two consecutive 00 symbols denote a word space)
    """
    normalized = text.upper()
    symbols: List[int] = []
    morse_tokens: List[str] = []

    words = normalized.split(" ")
    for w_idx, word in enumerate(words):
        if w_idx > 0:
            # Word boundary: two consecutive 00 symbols (after any prior char)
            if symbols:
                symbols.extend([SYM_GAP, SYM_GAP])
            morse_tokens.append("/")

        char_codes: List[str] = []
        for ch in word:
            code = CHAR_TO_MORSE.get(ch)
            if code is None:
                continue
            if char_codes:
                symbols.append(SYM_GAP)
            for elem in code:
                symbols.append(SYM_DOT if elem == "." else SYM_DASH)
            char_codes.append(code)

        if char_codes:
            morse_tokens.append(" ".join(char_codes))

    return symbols, " ".join(morse_tokens)


def morse_symbols_to_text(symbols: Sequence[int]) -> str:
    """Decode a sequence of 2-bit Morse pairs back into ASCII/JSON text."""
    out_chars: List[str] = []
    current_code: List[str] = []
    consecutive_gaps = 0

    for sym in symbols:
        if sym == SYM_DOT:
            if consecutive_gaps >= 2 and out_chars and out_chars[-1] != " ":
                out_chars.append(" ")
            consecutive_gaps = 0
            current_code.append(".")
        elif sym == SYM_DASH:
            if consecutive_gaps >= 2 and out_chars and out_chars[-1] != " ":
                out_chars.append(" ")
            consecutive_gaps = 0
            current_code.append("-")
        elif sym == SYM_GAP:
            if current_code:
                code_str = "".join(current_code)
                out_chars.append(MORSE_TO_CHAR.get(code_str, "?"))
                current_code = []
            consecutive_gaps += 1
        elif sym == SYM_EOF:
            break

    if current_code:
        code_str = "".join(current_code)
        out_chars.append(MORSE_TO_CHAR.get(code_str, "?"))

    return "".join(out_chars)


# ---------------------------------------------------------------------------
# Pulse Shaping & Goertzel DSP Primitives
# ---------------------------------------------------------------------------


def build_hanning_envelope(num_samples: int, fade_samples: int) -> np.ndarray:
    """Build a flat-top pulse envelope with Hanning fade-in and fade-out ramps."""
    env = np.ones(num_samples, dtype=np.float64)
    fade = min(fade_samples, num_samples // 2)
    if fade > 0:
        n = np.arange(fade, dtype=np.float64)
        ramp_in = 0.5 * (1.0 - np.cos(np.pi * n / fade))
        ramp_out = 0.5 * (1.0 + np.cos(np.pi * n / fade))
        env[:fade] = ramp_in
        env[-fade:] = ramp_out
    return env


def goertzel_power(samples: np.ndarray, target_freq_hz: float, sample_rate: int = SAMPLE_RATE) -> float:
    """Compute exact normalized DFT bin power at target_freq_hz using Goertzel's algorithm."""
    n = len(samples)
    if n == 0:
        return 0.0
    k = target_freq_hz * n / sample_rate
    omega = 2.0 * np.pi * k / n
    coeff = 2.0 * np.cos(omega)

    s_prev = 0.0
    s_prev2 = 0.0
    for sample in samples:
        s = float(sample) + coeff * s_prev - s_prev2
        s_prev2 = s_prev
        s_prev = s

    power = s_prev2 * s_prev2 + s_prev * s_prev - coeff * s_prev * s_prev2
    return max(0.0, power) / (n * n)


def goertzel_band_powers(
    samples: np.ndarray,
    freqs_hz: Sequence[float],
    sample_rate: int = SAMPLE_RATE,
    window: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Evaluate exact matched-window DFT power across target carrier frequencies.

    Mathematically equivalent to running Goertzel's recurrence per frequency,
    vectorized in NumPy for real-time low-latency streaming demodulation.
    """
    x = samples.astype(np.float64, copy=False)
    if window is not None:
        x = x * window
    n = len(x)
    t = np.arange(n, dtype=np.float64) / sample_rate
    freqs = np.asarray(freqs_hz, dtype=np.float64)[:, None]
    basis = np.exp(-2j * np.pi * freqs * t[None, :])
    proj = basis @ x
    return (np.abs(proj) ** 2) / (n * n)


# ---------------------------------------------------------------------------
# Acoustic Modem Class
# ---------------------------------------------------------------------------


class AcousticModem:
    """Dual-Band Hybrid Acoustic Modem (Ultrasonic 4-MFSK + 900 Hz Audible Morse)."""

    def __init__(
        self,
        sample_rate: int = SAMPLE_RATE,
        sync_threshold: float = SYNC_NCC_THRESHOLD,
    ) -> None:
        self.sample_rate = sample_rate
        self.sync_threshold = sync_threshold

        # Precompute pulse-shaping envelopes
        self._symbol_env = build_hanning_envelope(SYMBOL_SAMPLES, FADE_SAMPLES)
        self._chirp_env = build_hanning_envelope(
            CHIRP_SAMPLES,
            int(self.sample_rate * CHIRP_FADE_MS / 1000.0),
        )

        # Precompute ultrasonic symbol carrier lookup table (4 frequencies)
        t_sym = np.arange(SYMBOL_SAMPLES, dtype=np.float64) / self.sample_rate
        self._symbol_waveforms = np.array(
            [
                self._symbol_env * np.cos(2.0 * np.pi * freq * t_sym)
                for freq in HOP_FREQUENCIES_HZ
            ],
            dtype=np.float64,
        )

        # Precompute real TX sync chirp and complex analytic RX matched filter
        t_chirp = np.arange(CHIRP_SAMPLES, dtype=np.float64) / self.sample_rate
        sweep_rate = (CHIRP_END_HZ - CHIRP_START_HZ) / (CHIRP_DURATION_MS / 1000.0)
        phase = 2.0 * np.pi * (CHIRP_START_HZ * t_chirp + 0.5 * sweep_rate * t_chirp**2)
        self._sync_chirp_tx = self._chirp_env * np.cos(phase)

        analytic_ref = self._chirp_env * np.exp(1j * phase)
        self._chirp_ref_norm = float(np.sqrt(np.sum(np.abs(analytic_ref) ** 2)))
        # Time-reversed conjugate for FFT convolution -> exact cross-correlation
        self._chirp_matched_kernel = np.conj(analytic_ref[::-1]) / self._chirp_ref_norm

        # Precompute 4th-order Butterworth bandpass filter for ultrasonic band
        nyq = 0.5 * self.sample_rate
        self._ultrasonic_sos = signal.butter(
            4,
            [ULTRASONIC_BP_LOW_HZ / nyq, ULTRASONIC_BP_HIGH_HZ / nyq],
            btype="bandpass",
            output="sos",
        )

    # -----------------------------------------------------------------------
    # Modulation (TX)
    # -----------------------------------------------------------------------

    def generate_human_morse(self, text: str, amplitude: float = 0.42) -> np.ndarray:
        """Synthesize 900 Hz audible Morse waveform at 18 WPM with 3 ms Hanning tapers."""
        dot_n = HUMAN_DOT_SAMPLES
        dash_n = 3 * dot_n
        intra_gap_n = dot_n
        char_gap_n = 3 * dot_n
        word_gap_n = 7 * dot_n

        dot_env = build_hanning_envelope(dot_n, FADE_SAMPLES)
        dash_env = build_hanning_envelope(dash_n, FADE_SAMPLES)
        t_dot = np.arange(dot_n, dtype=np.float64) / self.sample_rate
        t_dash = np.arange(dash_n, dtype=np.float64) / self.sample_rate

        dot_tone = amplitude * dot_env * np.sin(2.0 * np.pi * HUMAN_TONE_HZ * t_dot)
        dash_tone = amplitude * dash_env * np.sin(2.0 * np.pi * HUMAN_TONE_HZ * t_dash)

        segments: List[np.ndarray] = []
        words = text.upper().split(" ")
        for w_idx, word in enumerate(words):
            if w_idx > 0 and segments:
                segments.append(np.zeros(word_gap_n, dtype=np.float64))

            valid_chars = [ch for ch in word if ch in CHAR_TO_MORSE]
            for c_idx, ch in enumerate(valid_chars):
                if c_idx > 0:
                    segments.append(np.zeros(char_gap_n, dtype=np.float64))
                code = CHAR_TO_MORSE[ch]
                for e_idx, elem in enumerate(code):
                    if e_idx > 0:
                        segments.append(np.zeros(intra_gap_n, dtype=np.float64))
                    segments.append(dot_tone if elem == "." else dash_tone)

        if not segments:
            return np.zeros(dot_n, dtype=np.float32)

        return np.concatenate(segments).astype(np.float32)

    def encode_packet(
        self,
        payload: str,
        target_id: int = 0,
        mode: PacketMode = PacketMode.SILENT_M2M,
        priority: PacketPriority = PacketPriority.NORMAL,
        lead_silence_ms: float = 20.0,
        tail_silence_ms: float = 30.0,
    ) -> EncodedFrame:
        """Encode an ASCII/JSON payload into a dual-band float32 waveform."""
        header_byte = pack_header(mode=mode, target_id=target_id, priority=priority)
        payload_symbols, morse_str = text_to_morse_symbols(payload)

        crc_input = bytes([header_byte]) + pack_2bit_symbols(payload_symbols)
        crc_val = crc8_smbus(crc_input)

        header_symbols = byte_to_2bit_symbols(header_byte)
        crc_symbols = byte_to_2bit_symbols(crc_val)
        frame_symbols = header_symbols + payload_symbols + [SYM_EOF] + crc_symbols

        lead_n = int(self.sample_rate * lead_silence_ms / 1000.0)
        tail_n = int(self.sample_rate * tail_silence_ms / 1000.0)

        # Build ultrasonic M2M waveform (for SYNC_BEACON, SILENT_M2M, and HUMAN_ALERT_M2M)
        if mode in (PacketMode.SYNC_BEACON, PacketMode.SILENT_M2M, PacketMode.HUMAN_ALERT_M2M):
            ultra_parts: List[np.ndarray] = [
                np.zeros(lead_n, dtype=np.float64),
                self._sync_chirp_tx,
                np.zeros(CHIRP_GUARD_SAMPLES, dtype=np.float64),
            ]
            # Echo-resilient cyclic frequency hopping: carrier_idx = (symbol + k) mod 4
            for k, sym in enumerate(frame_symbols):
                carrier_idx = (sym + k) & 0x03
                ultra_parts.append(self._symbol_waveforms[carrier_idx])
            ultra_parts.append(np.zeros(tail_n, dtype=np.float64))
            ultrasonic_track = np.concatenate(ultra_parts)
        else:
            ultrasonic_track = np.zeros(lead_n + tail_n, dtype=np.float64)

        # Build audible 900 Hz Morse track (for HUMAN_ALERT_M2M and HUMAN_AUDIBLE_ONLY)
        if mode in (PacketMode.HUMAN_ALERT_M2M, PacketMode.HUMAN_AUDIBLE_ONLY):
            morse_audio = self.generate_human_morse(payload, amplitude=0.40).astype(np.float64)
            human_track = np.concatenate(
                [
                    np.zeros(lead_n, dtype=np.float64),
                    morse_audio,
                    np.zeros(tail_n, dtype=np.float64),
                ]
            )
        else:
            human_track = np.zeros_like(ultrasonic_track)

        # Align lengths and mix safely without clipping
        total_len = max(len(ultrasonic_track), len(human_track))
        ultra_padded = np.zeros(total_len, dtype=np.float64)
        human_padded = np.zeros(total_len, dtype=np.float64)
        ultra_padded[: len(ultrasonic_track)] = ultrasonic_track
        human_padded[: len(human_track)] = human_track

        if mode in (PacketMode.SYNC_BEACON, PacketMode.SILENT_M2M):
            mixed = 0.85 * ultra_padded
        elif mode == PacketMode.HUMAN_ALERT_M2M:
            mixed = 0.55 * ultra_padded + human_padded
        else:
            mixed = human_padded

        mixed = np.clip(mixed, -0.99, 0.99).astype(np.float32)

        return EncodedFrame(
            waveform=mixed,
            ultrasonic_track=ultra_padded.astype(np.float32),
            human_track=human_padded.astype(np.float32),
            header_byte=header_byte,
            crc8=crc_val,
            symbols=frame_symbols,
            morse_string=morse_str,
            duration_s=total_len / self.sample_rate,
        )

    def encode_wake_handoff(
        self,
        target_id: int = 0,
        sync_epoch: int = 0,
        drift_ppm: float = 0.0,
        next_burst_ms: int = 120,
        priority: PacketPriority = PacketPriority.HIGH,
    ) -> EncodedFrame:
        """Encode a Mode 00 SYNC_BEACON / WAKE_HANDOFF frame to confirm clock lock."""
        payload = f'{{"HND":"LOCK","EP":{int(sync_epoch)},"PPM":{int(round(drift_ppm))},"MS":{int(next_burst_ms)}}}'
        return self.encode_packet(
            payload=payload,
            target_id=target_id,
            mode=PacketMode.SYNC_BEACON,
            priority=priority,
        )

    # -----------------------------------------------------------------------
    # Demodulation (RX)
    # -----------------------------------------------------------------------

    def _find_sync_chirps(self, filtered_audio: np.ndarray) -> List[Tuple[int, float]]:
        """Locate Sync Chirp start indices via phase-invariant normalized cross-correlation."""
        if len(filtered_audio) < CHIRP_SAMPLES + CHIRP_GUARD_SAMPLES + 9 * SYMBOL_SAMPLES:
            return []

        # Complex analytic matched filter output (valid mode -> index == chirp start sample)
        corr = signal.fftconvolve(filtered_audio, self._chirp_matched_kernel, mode="valid")
        corr_mag = np.abs(corr)

        # Sliding local RMS energy of received signal over CHIRP_SAMPLES window
        energy_sq = filtered_audio**2
        cumsum = np.concatenate(([0.0], np.cumsum(energy_sq)))
        window_energy = cumsum[CHIRP_SAMPLES:] - cumsum[:-CHIRP_SAMPLES]
        window_rms = np.sqrt(np.maximum(window_energy, 1e-12))

        # Normalized cross-correlation (scale-invariant, ~0.707 peak for real chirp)
        # Multiply by sqrt(2) because real signal has half its energy in +freq analytic half
        ncc = (np.sqrt(2.0) * corr_mag) / window_rms

        # Find separated correlation peaks exceeding threshold
        min_distance = CHIRP_SAMPLES + CHIRP_GUARD_SAMPLES + 8 * SYMBOL_SAMPLES
        peaks, properties = signal.find_peaks(
            ncc,
            height=self.sync_threshold,
            distance=min_distance,
        )
        heights = properties["peak_heights"]
        return [(int(idx), float(score)) for idx, score in zip(peaks, heights)]

    def _demodulate_symbol_at(
        self,
        audio: np.ndarray,
        start_idx: int,
        symbol_index: int,
    ) -> Tuple[int, float, float]:
        """Decode one 2-bit symbol using matched-window Goertzel band-power detection.

        Returns:
            (decoded_2bit_symbol, winning_power, noise_floor_power)
        """
        segment = audio[start_idx : start_idx + SYMBOL_SAMPLES]
        powers = goertzel_band_powers(
            segment,
            HOP_FREQUENCIES_HZ,
            sample_rate=self.sample_rate,
            window=self._symbol_env,
        )
        detected_bin = int(np.argmax(powers))
        signal_power = float(powers[detected_bin])
        noise_power = float((np.sum(powers) - signal_power) / 3.0)

        # Reverse cyclic frequency hop: s_k = (detected_bin - k) mod 4
        decoded_sym = (detected_bin - symbol_index) & 0x03
        return decoded_sym, signal_power, noise_power

    def demodulate_buffer(
        self,
        audio: np.ndarray,
        target_filter: Optional[int] = None,
        rx_trigger: str = "continuous",
        sync_epoch: Optional[int] = None,
    ) -> List[AcousticPacket]:
        """Scan a raw 48 kHz audio buffer and return all CRC-8 validated ultrasonic packets."""
        if audio.ndim > 1:
            mono = np.mean(audio, axis=1, dtype=np.float64)
        else:
            mono = audio.astype(np.float64, copy=False)

        min_len = CHIRP_SAMPLES + CHIRP_GUARD_SAMPLES + 9 * SYMBOL_SAMPLES
        if len(mono) < min_len:
            return []

        # Bandpass filter strictly to ultrasonic band (eliminates 900 Hz Morse & speech)
        filtered = signal.sosfiltfilt(self._ultrasonic_sos, mono)

        # Locate Sync Chirp candidates
        candidates = self._find_sync_chirps(filtered)
        packets: List[AcousticPacket] = []

        for chirp_start, sync_score in candidates:
            sym_origin = chirp_start + CHIRP_SAMPLES + CHIRP_GUARD_SAMPLES
            if sym_origin + 9 * SYMBOL_SAMPLES > len(filtered):
                continue

            # 1. Decode 1-byte Header (4 symbols)
            header_syms: List[int] = []
            sig_powers: List[float] = []
            noise_powers: List[float] = []

            for k in range(4):
                sym, p_sig, p_noise = self._demodulate_symbol_at(
                    filtered,
                    sym_origin + k * SYMBOL_SAMPLES,
                    k,
                )
                header_syms.append(sym)
                sig_powers.append(p_sig)
                noise_powers.append(p_noise)

            header_byte = symbols_to_byte(header_syms)
            try:
                mode, target_id, priority = unpack_header(header_byte)
            except ValueError:
                continue

            # 2. Stream Payload 2-bit symbols until EOF (11) delimiter
            payload_syms: List[int] = []
            eof_found = False
            k = 4
            while k < 4 + MAX_PAYLOAD_SYMBOLS:
                pos = sym_origin + k * SYMBOL_SAMPLES
                if pos + SYMBOL_SAMPLES > len(filtered):
                    break
                sym, p_sig, p_noise = self._demodulate_symbol_at(filtered, pos, k)
                sig_powers.append(p_sig)
                noise_powers.append(p_noise)
                k += 1
                if sym == SYM_EOF:
                    eof_found = True
                    break
                payload_syms.append(sym)

            if not eof_found:
                continue

            # 3. Decode 1-byte CRC-8 Checksum (4 symbols immediately following EOF)
            if sym_origin + (k + 4) * SYMBOL_SAMPLES > len(filtered):
                continue

            crc_syms: List[int] = []
            for offset in range(4):
                sym, p_sig, p_noise = self._demodulate_symbol_at(
                    filtered,
                    sym_origin + (k + offset) * SYMBOL_SAMPLES,
                    k + offset,
                )
                crc_syms.append(sym)
                sig_powers.append(p_sig)
                noise_powers.append(p_noise)

            received_crc = symbols_to_byte(crc_syms)
            expected_crc = crc8_smbus(bytes([header_byte]) + pack_2bit_symbols(payload_syms))
            crc_valid = received_crc == expected_crc

            if not crc_valid:
                continue

            if target_filter is not None and target_id != 0 and target_id != target_filter:
                continue

            avg_sig = float(np.mean(sig_powers))
            avg_noise = max(float(np.mean(noise_powers)), 1e-12)
            snr_db = float(10.0 * np.log10(avg_sig / avg_noise))
            payload_text = morse_symbols_to_text(payload_syms)

            packets.append(
                AcousticPacket(
                    mode=mode,
                    target_id=target_id,
                    priority=priority,
                    payload=payload_text,
                    crc8=received_crc,
                    crc_valid=True,
                    snr_db=snr_db,
                    sync_confidence=sync_score,
                    band="ultrasonic",
                    rx_trigger=rx_trigger,
                    sync_epoch=sync_epoch,
                )
            )

        return packets

    def demodulate_human_morse(self, audio: np.ndarray) -> Optional[AcousticPacket]:
        """Decode a 900 Hz 18 WPM Human Audible Only broadcast via Goertzel envelope."""
        mono = np.mean(audio, axis=1) if audio.ndim > 1 else audio.astype(np.float64, copy=False)
        hop = HUMAN_DOT_SAMPLES // 4  # 16.67 ms analysis frame
        if len(mono) < HUMAN_DOT_SAMPLES * 2:
            return None

        powers: List[float] = []
        for idx in range(0, len(mono) - hop, hop):
            seg = mono[idx : idx + hop]
            powers.append(goertzel_power(seg, HUMAN_TONE_HZ, self.sample_rate))

        power_arr = np.asarray(powers, dtype=np.float64)
        peak = float(np.max(power_arr))
        if peak < 1e-4:
            return None

        threshold = peak * 0.25
        active = power_arr > threshold

        # Run-length encode tone ON and silence OFF durations in units of dot length
        runs: List[Tuple[bool, float]] = []
        cur_state = bool(active[0])
        cur_len = 1
        for state in active[1:]:
            if bool(state) == cur_state:
                cur_len += 1
            else:
                runs.append((cur_state, (cur_len * hop) / HUMAN_DOT_SAMPLES))
                cur_state = bool(state)
                cur_len = 1
        runs.append((cur_state, (cur_len * hop) / HUMAN_DOT_SAMPLES))

        # Trim leading/trailing silence
        while runs and not runs[0][0]:
            runs.pop(0)
        while runs and not runs[-1][0]:
            runs.pop()
        if not runs:
            return None

        decoded_chars: List[str] = []
        cur_code: List[str] = []
        for is_on, dots in runs:
            if is_on:
                if dots < 0.35:
                    continue
                cur_code.append("-" if dots >= 2.0 else ".")
            else:
                if dots >= 5.0:
                    if cur_code:
                        decoded_chars.append(MORSE_TO_CHAR.get("".join(cur_code), "?"))
                        cur_code = []
                    decoded_chars.append(" ")
                elif dots >= 2.0:
                    if cur_code:
                        decoded_chars.append(MORSE_TO_CHAR.get("".join(cur_code), "?"))
                        cur_code = []

        if cur_code:
            decoded_chars.append(MORSE_TO_CHAR.get("".join(cur_code), "?"))

        text = "".join(decoded_chars).strip()
        if not text:
            return None

        return AcousticPacket(
            mode=PacketMode.HUMAN_AUDIBLE_ONLY,
            target_id=0,
            priority=PacketPriority.HIGH,
            payload=text,
            crc8=0,
            crc_valid=True,
            snr_db=float(10.0 * np.log10(peak / max(float(np.median(power_arr)), 1e-12))),
            sync_confidence=1.0,
            band="audible_900hz",
        )


# ---------------------------------------------------------------------------
# Realistic Indoor Acoustic Channel Simulator (Loopback Testing)
# ---------------------------------------------------------------------------


def simulate_acoustic_channel(
    waveform: np.ndarray,
    sample_rate: int = SAMPLE_RATE,
    echo_delay_ms: float = 12.5,
    echo_attenuation: float = 0.42,
    secondary_echo_delay_ms: float = 27.0,
    secondary_echo_attenuation: float = 0.22,
    snr_db: float = 12.0,
    seed: Optional[int] = 42,
) -> np.ndarray:
    """Simulate an indoor room channel with multipath echoes and additive white Gaussian noise."""
    rng = np.random.default_rng(seed)
    x = waveform.astype(np.float64)

    # Multi-tap room impulse response (direct path + 2 wall/desk reflections)
    d1 = max(1, int(round(sample_rate * echo_delay_ms / 1000.0)))
    d2 = max(1, int(round(sample_rate * secondary_echo_delay_ms / 1000.0)))
    out_len = len(x) + d2 + 1200  # Extra room tail + random offset

    y = np.zeros(out_len, dtype=np.float64)
    start_offset = 480  # 10 ms propagation delay
    y[start_offset : start_offset + len(x)] += x
    y[start_offset + d1 : start_offset + d1 + len(x)] += echo_attenuation * x
    y[start_offset + d2 : start_offset + d2 + len(x)] += secondary_echo_attenuation * x

    # Calibrated AWGN relative to active signal RMS
    sig_power = float(np.mean(x**2))
    noise_power = sig_power / (10.0 ** (snr_db / 10.0)) if sig_power > 0 else 1e-6
    noise = rng.normal(0.0, np.sqrt(noise_power), size=out_len)

    return np.clip(y + noise, -1.0, 1.0).astype(np.float32)


# ---------------------------------------------------------------------------
# Self-Test CLI Loopback Runner
# ---------------------------------------------------------------------------


def run_loopback_suite(echo_ms: float = 12.5, echo_gain: float = 0.42, snr_db: float = 10.0) -> bool:
    """Execute end-to-end modulation, channel simulation, and demodulation verification."""
    modem = AcousticModem()
    test_cases = [
        (
            "Silent M2M JSON Command",
            PacketMode.SILENT_M2M,
            3,
            PacketPriority.NORMAL,
            '{"CMD":"PING","NODE":3,"OK":1}',
        ),
        (
            "Human Alert + Parallel Ultrasonic M2M",
            PacketMode.HUMAN_ALERT_M2M,
            0,
            PacketPriority.CRITICAL,
            "ALERT TEMP 92C",
        ),
        (
            "Human Audible Only Morse Broadcast",
            PacketMode.HUMAN_AUDIBLE_ONLY,
            0,
            PacketPriority.HIGH,
            "SOS LAB 04",
        ),
    ]

    print("=" * 72)
    print("Dual-Band Hybrid Acoustic Modem — Loopback Channel Verification")
    print(
        f"Sample Rate: {SAMPLE_RATE} Hz | Hop Band: 18.4-19.6 kHz | "
        f"Echo: {echo_ms} ms ({echo_gain:.2f}x) | SNR: {snr_db} dB"
    )
    print("=" * 72)

    all_passed = True
    for idx, (label, mode, target_id, priority, payload) in enumerate(test_cases, start=1):
        encoded = modem.encode_packet(
            payload=payload,
            target_id=target_id,
            mode=mode,
            priority=priority,
        )
        received_audio = simulate_acoustic_channel(
            encoded.waveform,
            echo_delay_ms=echo_ms,
            echo_attenuation=echo_gain,
            snr_db=snr_db,
            seed=100 + idx,
        )

        if mode == PacketMode.HUMAN_AUDIBLE_ONLY:
            pkt = modem.demodulate_human_morse(received_audio)
            decoded = [pkt] if pkt is not None else []
        else:
            decoded = modem.demodulate_buffer(received_audio)

        passed = (
            len(decoded) == 1
            and decoded[0].payload == payload.upper()
            and decoded[0].crc_valid
            and decoded[0].target_id == target_id
            and decoded[0].mode == mode
        )
        all_passed = all_passed and passed
        status = "PASS" if passed else "FAIL"

        print(f"\n[{status}] Case {idx}: {label}")
        print(f"  TX Payload : {payload}")
        print(f"  Morse Code : {encoded.morse_string}")
        print(
            f"  Frame Meta : Header=0x{encoded.header_byte:02X} | "
            f"CRC-8=0x{encoded.crc8:02X} | Symbols={len(encoded.symbols)} | "
            f"Duration={encoded.duration_s * 1000:.1f} ms"
        )
        if decoded:
            d = decoded[0]
            print(
                f"  RX Decoded : '{d.payload}' | Target={d.target_id} | "
                f"Mode={d.mode.name} | SNR={d.snr_db:.1f} dB | SyncNCC={d.sync_confidence:.3f}"
            )
        else:
            print("  RX Decoded : <NO VALID PACKET DETECTED>")

    print("\n" + "=" * 72)
    print(f"OVERALL LOOPBACK RESULT: {'ALL TESTS PASSED' if all_passed else 'FAILURES DETECTED'}")
    print("=" * 72)
    return all_passed


def run_earth_pulse_handoff_sim(
    pulse_mode: str = "schumann",
    echo_ms: float = 12.5,
    echo_gain: float = 0.42,
    snr_db: float = 10.0,
) -> bool:
    """End-to-end Tri-Band simulation: Earth-pulse PLL lock + infrasound wake -> ultrasonic handoff."""
    from earth_pulse_sync import EarthPulseMode, run_offline_earth_pulse_test

    mode_enum = EarthPulseMode(pulse_mode)
    sim_dur = 26.0 if mode_enum == EarthPulseMode.MICROBAROM else 14.0
    beacon_at = 18.0 if mode_enum == EarthPulseMode.MICROBAROM else 9.0

    print("=" * 72)
    print(f"Tri-Band Off-Grid Simulation — Earth-Pulse ({mode_enum.value}) + Ultrasonic Handoff")
    print("=" * 72)

    status, wake_events = run_offline_earth_pulse_test(
        pulse_mode=mode_enum,
        duration_s=sim_dur,
        drift_ppm=180.0,
        noise_std=0.25,
        inject_beacon_at_s=beacon_at,
    )

    print(
        f"  PLL Lock   : {status.phase_locked} (conf={status.lock_confidence:.3f}, "
        f"freq={status.detected_freq_hz:.4f} Hz, drift={status.clock_drift_ppm:+.1f} ppm)"
    )
    print(f"  Wake Events: {len(wake_events)} fired")
    for ev in wake_events:
        print(
            f"    - {ev.source:18s} | epoch={ev.sync_epoch} | "
            f"freq={ev.frequency_hz:.2f} Hz | snr={ev.snr_db:.1f} dB"
        )

    beacon_event = next((e for e in wake_events if e.source == "infrasound_beacon"), None)
    window_event = next((e for e in wake_events if e.source == "earth_pulse_window"), None)
    active_ev = beacon_event or window_event

    modem = AcousticModem()
    handoff_frame = modem.encode_wake_handoff(
        target_id=3,
        sync_epoch=active_ev.sync_epoch if active_ev else 1,
        drift_ppm=status.clock_drift_ppm,
        next_burst_ms=120,
    )
    rx_audio = simulate_acoustic_channel(
        handoff_frame.waveform,
        echo_delay_ms=echo_ms,
        echo_attenuation=echo_gain,
        snr_db=snr_db,
        seed=777,
    )
    decoded = modem.demodulate_buffer(
        rx_audio,
        rx_trigger=active_ev.source if active_ev else "infrasound_beacon",
        sync_epoch=active_ev.sync_epoch if active_ev else 1,
    )

    handoff_ok = (
        status.phase_locked
        and beacon_event is not None
        and len(decoded) == 1
        and decoded[0].mode == PacketMode.SYNC_BEACON
        and decoded[0].crc_valid
    )

    print("\n  Ultrasonic SYNC_BEACON Handoff:")
    print(
        f"    Header=0x{handoff_frame.header_byte:02X} (mode 00) | "
        f"CRC-8=0x{handoff_frame.crc8:02X} | Duration={handoff_frame.duration_s * 1000:.1f} ms"
    )
    if decoded:
        d = decoded[0]
        print(
            f"    RX Decoded: {d.payload} | trigger={d.rx_trigger} | "
            f"epoch={d.sync_epoch} | SNR={d.snr_db:.1f} dB"
        )
    else:
        print("    RX Decoded: <HANDOFF FAILED>")

    print("=" * 72)
    print(f"EARTH-PULSE HANDOFF RESULT: {'PASS' if handoff_ok else 'FAIL'}")
    print("=" * 72)
    return handoff_ok


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Tri-Band Acoustic Modem Loopback Self-Test")
    parser.add_argument("--echo-ms", type=float, default=12.5, help="Primary room echo delay (ms)")
    parser.add_argument("--echo-gain", type=float, default=0.42, help="Primary echo amplitude gain")
    parser.add_argument("--snr-db", type=float, default=10.0, help="Simulated channel AWGN SNR (dB)")
    parser.add_argument(
        "--earth-pulse-sim",
        action="store_true",
        help="Run Earth-pulse PLL clock lock + infrasound wake -> ultrasonic handoff simulation",
    )
    parser.add_argument(
        "--pulse-mode",
        choices=["schumann", "microbarom"],
        default="schumann",
        help="Earth-pulse oscillator mode for --earth-pulse-sim (default: schumann)",
    )
    args = parser.parse_args()

    ok = run_loopback_suite(
        echo_ms=args.echo_ms,
        echo_gain=args.echo_gain,
        snr_db=args.snr_db,
    )
    if args.earth_pulse_sim:
        print()
        ep_ok = run_earth_pulse_handoff_sim(
            pulse_mode=args.pulse_mode,
            echo_ms=args.echo_ms,
            echo_gain=args.echo_gain,
            snr_db=args.snr_db,
        )
        ok = ok and ep_ok

    raise SystemExit(0 if ok else 1)
