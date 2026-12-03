"""Infrasound & Earth-Pulse Synchronization Layer (< 20 Hz) for Ultrasonic-Link.

Extends the Buruops Intelligence Labs Dual-Band Acoustic Protocol into a
Tri-Band Off-Grid Communication System by adding an ultra-low-frequency (<20 Hz)
synchronization and wake-up layer for GPS-denied / internet-denied nodes.

Physical Architecture & DSP Pipeline:
  1. Decimation & Conditioning:
     External barometric (MEMS) or seismic (geophone/piezo) streams arriving at
     higher rates (e.g. 200–1000 Hz) are anti-alias low-pass filtered and
     decimated to an internal processing rate `fs_proc` (default 100 Hz;
     Nyquist = 50 Hz). Operating at 100 Hz keeps sub-1 Hz IIR Butterworth
     filter poles numerically stable (avoiding 48 kHz pole crowding near z = 1).
  2. Natural Earth-Pulse Phase-Locked Loop (PLL):
     - MICROBAROM mode : 0.20 Hz oceanic microbaroms (period 5.0 s, BP 0.12–0.32 Hz)
     - SCHUMANN mode   : 7.83 Hz Schumann resonance (period 127.7 ms, BP 7.00–8.60 Hz)
     Incoming samples pass through a stateful 2nd-order Butterworth SOS bandpass
     filter. A discrete quadrature Costas / phase-sensitive PLL mixes the
     bandpassed signal against an internal NCO (cos(theta), -sin(theta)),
     low-pass filters the I/Q baseband products, computes phase error
     e_phi = atan2(Q_lp, I_lp), and drives a proportional-integral (PI) loop
     filter to track ambient phase and estimate local oscillator drift (ppm).
     Once locked, deterministic listening windows open at zero-phase modulo
     `window_stride_cycles` so distant off-grid nodes wake simultaneously.
  3. Long-Range Infrasound Wake-Up Beacon (12–16 Hz):
     Runs a sliding matched-window Goertzel energy detector across the target
     wake carrier (default 14.0 Hz) versus adjacent reference noise bins
     (10.5 Hz and 17.5 Hz). When the band SNR exceeds threshold for consecutive
     analysis hops, a `WakeTriggerEvent` fires immediately to wake the 48 kHz
     ultrasonic 4-MFSK receiver for high-speed packet handoff.
  4. Dual Input Mode:
     - SIMULATION : Synthesizes realistic Earth-pulse waveforms with colored
       atmospheric/seismic noise, oscillator drift, and injectable 12–16 Hz
       wake beacons for laptop testing without external sensors.
     - HARDWARE   : Non-blocking UDP listener, POSIX Serial line/binary bridge,
       or direct I2C/SPI polling callback for ESP32 / Raspberry Pi sensor nodes.
"""

from __future__ import annotations

import argparse
import asyncio
import collections
import json
import logging
import math
import socket
import struct
import threading
import time
from dataclasses import dataclass, field
from enum import Enum
from typing import Callable, Deque, Dict, List, Optional, Tuple

import numpy as np
from scipy import signal

logger = logging.getLogger("acoustic.earth_pulse")

# ---------------------------------------------------------------------------
# Protocol & DSP Constants
# ---------------------------------------------------------------------------

DEFAULT_PROC_RATE_HZ: float = 100.0  # Internal sub-20 Hz DSP rate (Nyquist 50 Hz)
DEFAULT_BEACON_FREQ_HZ: float = 14.0  # Long-range infrasound wake-up carrier (12-16 Hz)
BEACON_MIN_HZ: float = 12.0
BEACON_MAX_HZ: float = 16.0
BEACON_NOISE_REF_OFFSETS_HZ: Tuple[float, float] = (-3.5, 3.5)


class EarthPulseMode(str, Enum):
    """Natural ambient planetary oscillation used as a passive shared clock."""

    MICROBAROM = "microbarom"  # ~0.20 Hz oceanic microbaroms (5.0 s period)
    SCHUMANN = "schumann"  # ~7.83 Hz primary Schumann ELF/infrasound coupling


class SensorInputMode(str, Enum):
    """Input source selection for the <20 Hz sensor pipeline."""

    SIMULATION = "simulation"
    HARDWARE = "hardware"


class HardwareTransport(str, Enum):
    """External sensor bridge transport when SensorInputMode.HARDWARE is active."""

    UDP = "udp"
    SERIAL = "serial"
    I2C_CALLBACK = "i2c_callback"


@dataclass(frozen=True)
class PulseBandConfig:
    """Bandpass, PLL bandwidth, and window scheduling parameters per Earth-pulse mode."""

    mode: EarthPulseMode
    nominal_freq_hz: float
    bp_low_hz: float
    bp_high_hz: float
    pll_loop_bw_hz: float
    iq_lpf_hz: float
    window_stride_cycles: int
    window_duration_s: float


PULSE_CONFIGS: Dict[EarthPulseMode, PulseBandConfig] = {
    EarthPulseMode.MICROBAROM: PulseBandConfig(
        mode=EarthPulseMode.MICROBAROM,
        nominal_freq_hz=0.20,
        bp_low_hz=0.12,
        bp_high_hz=0.32,
        pll_loop_bw_hz=0.045,
        iq_lpf_hz=0.08,
        window_stride_cycles=2,  # Wake window every 10.0 s (2 x 5.0 s cycles)
        window_duration_s=2.5,
    ),
    EarthPulseMode.SCHUMANN: PulseBandConfig(
        mode=EarthPulseMode.SCHUMANN,
        nominal_freq_hz=7.83,
        bp_low_hz=6.80,
        bp_high_hz=8.90,
        pll_loop_bw_hz=0.35,
        iq_lpf_hz=1.20,
        window_stride_cycles=60,  # Wake window every ~7.66 s (60 x 127.7 ms cycles)
        window_duration_s=2.5,
    ),
}


@dataclass(frozen=True)
class WakeTriggerEvent:
    """Event emitted whenever the 48 kHz ultrasonic receiver should wake."""

    source: str  # "earth_pulse_window" | "infrasound_beacon"
    timestamp: float
    window_duration_s: float
    sync_epoch: int
    frequency_hz: float
    snr_db: float
    confidence: float

    def to_dict(self) -> Dict[str, object]:
        return {
            "source": self.source,
            "timestamp": round(self.timestamp, 3),
            "window_duration_s": round(self.window_duration_s, 2),
            "sync_epoch": self.sync_epoch,
            "frequency_hz": round(self.frequency_hz, 3),
            "snr_db": round(self.snr_db, 2),
            "confidence": round(self.confidence, 4),
        }


@dataclass
class EarthPulseStatus:
    """Live telemetry snapshot of the <20 Hz Earth-Pulse PLL & wake-up subsystem."""

    input_mode: str
    pulse_mode: str
    target_freq_hz: float
    detected_freq_hz: float
    phase_rad: float
    phase_locked: bool
    lock_confidence: float
    clock_drift_ppm: float
    ambient_snr_db: float
    beacon_freq_hz: float
    beacon_snr_db: float
    window_active: bool
    active_trigger_source: str
    next_window_in_s: float
    sync_epoch: int
    cycles_locked: int
    last_wake_event: Optional[WakeTriggerEvent] = None
    sample_rate_hz: float = DEFAULT_PROC_RATE_HZ

    def to_dict(self) -> Dict[str, object]:
        return {
            "input_mode": self.input_mode,
            "pulse_mode": self.pulse_mode,
            "target_freq_hz": round(self.target_freq_hz, 3),
            "detected_freq_hz": round(self.detected_freq_hz, 4),
            "phase_rad": round(self.phase_rad, 4),
            "phase_locked": self.phase_locked,
            "lock_confidence": round(self.lock_confidence, 4),
            "clock_drift_ppm": round(self.clock_drift_ppm, 1),
            "ambient_snr_db": round(self.ambient_snr_db, 2),
            "beacon_freq_hz": round(self.beacon_freq_hz, 2),
            "beacon_snr_db": round(self.beacon_snr_db, 2),
            "window_active": self.window_active,
            "active_trigger_source": self.active_trigger_source,
            "next_window_in_s": round(self.next_window_in_s, 2),
            "sync_epoch": self.sync_epoch,
            "cycles_locked": self.cycles_locked,
            "sample_rate_hz": self.sample_rate_hz,
            "last_wake_event": self.last_wake_event.to_dict() if self.last_wake_event else None,
        }


# ---------------------------------------------------------------------------
# Sub-20 Hz DSP Utilities (Decimation, Goertzel, Beacon Synthesis)
# ---------------------------------------------------------------------------


def decimate_sensor_stream(
    samples: np.ndarray,
    input_rate_hz: float,
    target_rate_hz: float = DEFAULT_PROC_RATE_HZ,
) -> np.ndarray:
    """Anti-alias low-pass filter and decimate a higher-rate sensor block to target_rate_hz.

    If `input_rate_hz` is an integer multiple of `target_rate_hz`, applies a
    zero-phase Chebyshev/FIR anti-aliasing decimation filter; otherwise uses
    polyphase rational resampling so sub-20 Hz energy is preserved without aliasing.
    """
    x = np.asarray(samples, dtype=np.float64).reshape(-1)
    if len(x) == 0 or abs(input_rate_hz - target_rate_hz) < 1e-6:
        return x

    ratio = input_rate_hz / target_rate_hz
    if ratio < 1.0:
        raise ValueError(
            f"input_rate_hz ({input_rate_hz}) must be >= target_rate_hz ({target_rate_hz})"
        )

    int_factor = int(round(ratio))
    if abs(ratio - int_factor) < 1e-3 and int_factor > 1:
        # Cascade decimation if factor > 12 for numerical stability
        out = x
        remaining = int_factor
        while remaining > 1:
            step = min(remaining, 10)
            while remaining % step != 0 and step > 2:
                step -= 1
            if len(out) <= 18:
                return out[::step]
            out = signal.decimate(out, step, ftype="iir", zero_phase=True)
            remaining //= step
        return out

    gcd = math.gcd(int(round(input_rate_hz)), int(round(target_rate_hz)))
    up = max(1, int(round(target_rate_hz)) // gcd)
    down = max(1, int(round(input_rate_hz)) // gcd)
    return signal.resample_poly(x, up, down)


def _sub20_goertzel_power(
    samples: np.ndarray,
    target_freq_hz: float,
    sample_rate_hz: float,
    window: Optional[np.ndarray] = None,
) -> float:
    """Compute normalized narrowband DFT power at an infrasound carrier (< 20 Hz)."""
    x = np.asarray(samples, dtype=np.float64)
    n = len(x)
    if n == 0:
        return 0.0
    if window is not None:
        x = x * window
    t = np.arange(n, dtype=np.float64) / sample_rate_hz
    proj = np.dot(x, np.exp(-2j * np.pi * target_freq_hz * t))
    return float((np.abs(proj) ** 2) / (n * n))


def synthesize_infrasound_beacon(
    freq_hz: float = DEFAULT_BEACON_FREQ_HZ,
    duration_s: float = 1.5,
    sample_rate_hz: float = DEFAULT_PROC_RATE_HZ,
    amplitude: float = 1.2,
) -> np.ndarray:
    """Synthesize a Hanning-tapered sub-20 Hz seismic/infrasound wake-up burst."""
    if not (BEACON_MIN_HZ <= freq_hz <= BEACON_MAX_HZ):
        raise ValueError(
            f"Infrasound wake beacon frequency must be in [{BEACON_MIN_HZ}, {BEACON_MAX_HZ}] Hz"
        )
    n = max(8, int(round(duration_s * sample_rate_hz)))
    t = np.arange(n, dtype=np.float64) / sample_rate_hz
    env = np.hanning(n)
    return amplitude * env * np.sin(2.0 * np.pi * freq_hz * t)


# ---------------------------------------------------------------------------
# Natural Pulse Phase-Locked Loop (PLL)
# ---------------------------------------------------------------------------


class NaturalPulsePLL:
    """Digital Quadrature Phase-Locked Loop tracking natural <20 Hz Earth oscillations.

    Math Summary:
      1. Bandpass filter input x[n] around f_0 (0.20 Hz microbarom or 7.83 Hz Schumann)
         using a stateful 2nd-order Butterworth SOS filter: y[n] = BPF(x[n]).
      2. Quadrature down-conversion using NCO phase theta[n]:
            I[n] = 2 * y[n] * cos(theta[n])
            Q[n] = -2 * y[n] * sin(theta[n])
      3. Single-pole exponential smoothing low-pass filter on (I, Q) removes the
         2*f_0 double-frequency term, yielding complex baseband phasor (I_lp, Q_lp).
      4. Phase detector output (radians):
            e[n] = atan2(Q_lp[n], I_lp[n])   (normalized, amplitude-invariant)
      5. Proportional-Integral (PI) loop filter updates NCO angular frequency:
            w_int[n] = w_int[n-1] + K_i * e[n]
            w[n]     = w_0 + w_int[n] + K_p * e[n]
            theta[n+1] = (theta[n] + w[n] / fs) mod (2 * pi)
      6. Phase lock quality is measured by coherent phasor magnitude versus
         broadband RMS plus running phase-error variance.
    """

    def __init__(
        self,
        mode: EarthPulseMode = EarthPulseMode.SCHUMANN,
        sample_rate_hz: float = DEFAULT_PROC_RATE_HZ,
    ) -> None:
        self.sample_rate_hz = sample_rate_hz
        self.config = PULSE_CONFIGS[mode]

        nyq = 0.5 * self.sample_rate_hz
        self._bp_sos = signal.butter(
            2,
            [self.config.bp_low_hz / nyq, self.config.bp_high_hz / nyq],
            btype="bandpass",
            output="sos",
        )
        self._bp_zi = signal.sosfilt_zi(self._bp_sos) * 0.0

        # 2nd-order PI loop filter gains derived from desired loop bandwidth & damping zeta=0.707
        zeta = 0.7071
        wn = 2.0 * np.pi * self.config.pll_loop_bw_hz
        dt = 1.0 / self.sample_rate_hz
        self._kp = 2.0 * zeta * wn
        self._ki = (wn * wn) * dt

        # Clamp integral frequency correction to +/- 1.5% around nominal f_0
        # (covers real crystal drift and natural Schumann/microbarom variation cleanly)
        self._w0 = 2.0 * np.pi * self.config.nominal_freq_hz
        self._max_dw = 0.015 * self._w0

        # Exponential smoothing coefficient for baseband I/Q LPF
        self._iq_alpha = 1.0 - math.exp(-2.0 * math.pi * self.config.iq_lpf_hz * dt)

        # Dynamic state
        self.theta: float = 0.0
        self._w_int: float = 0.0
        self._w_inst: float = self._w0
        self._i_lp: float = 0.0
        self._q_lp: float = 0.0
        self._err_var_ema: float = 1.0
        self._sig_pow_ema: float = 1e-6
        self._raw_pow_ema: float = 1e-6
        self.cycle_count: int = 0
        self.cycles_locked: int = 0
        self.phase_locked: bool = False
        self.lock_confidence: float = 0.0
        self.ambient_snr_db: float = 0.0
        self.clock_drift_ppm: float = 0.0

    def reset(self) -> None:
        self._bp_zi = signal.sosfilt_zi(self._bp_sos) * 0.0
        self.theta = 0.0
        self._w_int = 0.0
        self._w_inst = self._w0
        self._i_lp = 0.0
        self._q_lp = 0.0
        self._err_var_ema = 1.0
        self._sig_pow_ema = 1e-6
        self._raw_pow_ema = 1e-6
        self.cycle_count = 0
        self.cycles_locked = 0
        self.phase_locked = False
        self.lock_confidence = 0.0
        self.ambient_snr_db = 0.0
        self.clock_drift_ppm = 0.0

    def process_block(self, samples: np.ndarray) -> List[int]:
        """Process a block of samples at `sample_rate_hz`; returns sync epochs where windows open."""
        x = np.asarray(samples, dtype=np.float64).reshape(-1)
        if len(x) == 0:
            return []

        y, self._bp_zi = signal.sosfilt(self._bp_sos, x, zi=self._bp_zi)
        dt = 1.0 / self.sample_rate_hz
        alpha = self._iq_alpha
        kp = self._kp
        ki = self._ki
        w0 = self._w0
        max_dw = self._max_dw
        two_pi = 2.0 * math.pi

        triggered_epochs: List[int] = []
        pow_alpha = min(0.05, alpha)

        for idx in range(len(y)):
            yi = float(y[idx])
            xi = float(x[idx])

            # Quadrature downconversion
            i_mix = 2.0 * yi * math.cos(self.theta)
            q_mix = -2.0 * yi * math.sin(self.theta)

            self._i_lp += alpha * (i_mix - self._i_lp)
            self._q_lp += alpha * (q_mix - self._q_lp)

            # Amplitude-normalized phase error
            amp = math.hypot(self._i_lp, self._q_lp)
            if amp > 1e-6:
                phase_err = math.atan2(self._q_lp, self._i_lp)
            else:
                phase_err = 0.0

            # PI loop filter
            self._w_int = max(-max_dw, min(max_dw, self._w_int + ki * phase_err))
            self._w_inst = w0 + self._w_int + kp * phase_err

            # Track phase stability and band SNR
            self._err_var_ema += pow_alpha * (phase_err * phase_err - self._err_var_ema)
            coherent_pow = 0.5 * (amp * amp)
            self._sig_pow_ema += pow_alpha * (coherent_pow - self._sig_pow_ema)
            noise_est = max(1e-9, (xi - yi) * (xi - yi))
            self._raw_pow_ema += pow_alpha * (noise_est - self._raw_pow_ema)

            # Advance NCO phase and detect zero-phase cycle boundaries
            next_theta = self.theta + self._w_inst * dt
            if next_theta >= two_pi:
                next_theta -= two_pi
                self.cycle_count += 1
                self._update_lock_metrics()
                if self.phase_locked:
                    self.cycles_locked += 1
                    if self.cycle_count % self.config.window_stride_cycles == 0:
                        epoch = self.cycle_count // self.config.window_stride_cycles
                        triggered_epochs.append(epoch)
            elif next_theta < 0.0:
                next_theta += two_pi
            self.theta = next_theta

        self._update_lock_metrics()
        return triggered_epochs

    def _update_lock_metrics(self) -> None:
        rms_err = math.sqrt(max(self._err_var_ema, 1e-9))
        # Confidence approaches 1.0 when RMS phase error < 0.25 rad and coherent signal is present
        phase_score = math.exp(-rms_err * 2.2)
        snr_linear = self._sig_pow_ema / max(self._raw_pow_ema, 1e-9)
        self.ambient_snr_db = float(10.0 * math.log10(max(snr_linear, 1e-6)))
        snr_score = min(1.0, max(0.0, (self.ambient_snr_db + 8.0) / 14.0))

        self.lock_confidence = float(max(0.0, min(1.0, phase_score * snr_score)))
        self.phase_locked = self.lock_confidence >= 0.52 and self.cycle_count >= 2

        detected_hz = self.detected_freq_hz
        self.clock_drift_ppm = (
            (detected_hz - self.config.nominal_freq_hz) / self.config.nominal_freq_hz
        ) * 1e6

    @property
    def detected_freq_hz(self) -> float:
        """Return integral-filtered carrier frequency estimate (free of proportional jitter)."""
        return (self._w0 + self._w_int) / (2.0 * math.pi)

    @property
    def seconds_until_next_window(self) -> float:
        stride = self.config.window_stride_cycles
        cycles_into_stride = self.cycle_count % stride
        remaining_cycles = (stride - cycles_into_stride) - (self.theta / (2.0 * math.pi))
        if remaining_cycles < 0:
            remaining_cycles += stride
        freq = max(0.05, self.detected_freq_hz)
        return remaining_cycles / freq


# ---------------------------------------------------------------------------
# Long-Range Infrasound Wake-Up Beacon Detector (12–16 Hz)
# ---------------------------------------------------------------------------


class InfrasoundBeaconDetector:
    """Matched-window Goertzel + adaptive noise-floor detector for 12–16 Hz wake pings."""

    def __init__(
        self,
        beacon_freq_hz: float = DEFAULT_BEACON_FREQ_HZ,
        sample_rate_hz: float = DEFAULT_PROC_RATE_HZ,
        window_s: float = 1.0,
        snr_threshold_db: float = 8.5,
        cooldown_s: float = 2.0,
    ) -> None:
        if not (BEACON_MIN_HZ <= beacon_freq_hz <= BEACON_MAX_HZ):
            raise ValueError(
                f"beacon_freq_hz must be within [{BEACON_MIN_HZ}, {BEACON_MAX_HZ}] Hz"
            )
        self.beacon_freq_hz = beacon_freq_hz
        self.sample_rate_hz = sample_rate_hz
        self.window_samples = max(32, int(round(window_s * sample_rate_hz)))
        self.snr_threshold_db = snr_threshold_db
        self.cooldown_s = cooldown_s

        self._window = np.hanning(self.window_samples)
        self._buffer = np.zeros(self.window_samples, dtype=np.float64)
        self._ref_freqs = (
            max(2.0, beacon_freq_hz + BEACON_NOISE_REF_OFFSETS_HZ[0]),
            min(0.45 * sample_rate_hz, beacon_freq_hz + BEACON_NOISE_REF_OFFSETS_HZ[1]),
        )
        self._last_trigger_ts: float = 0.0
        self.last_snr_db: float = 0.0

    def process_block(
        self,
        samples: np.ndarray,
        now: Optional[float] = None,
    ) -> Tuple[bool, float, float]:
        """Update sliding buffer and test for an intentional sub-20 Hz wake-up burst.

        Returns:
            (triggered, snr_db, confidence_0_to_1)
        """
        x = np.asarray(samples, dtype=np.float64).reshape(-1)
        n = len(x)
        if n == 0:
            return False, self.last_snr_db, 0.0

        if n >= self.window_samples:
            self._buffer[:] = x[-self.window_samples :]
        else:
            self._buffer[:-n] = self._buffer[n:]
            self._buffer[-n:] = x

        sig_p = _sub20_goertzel_power(
            self._buffer,
            self.beacon_freq_hz,
            self.sample_rate_hz,
            self._window,
        )
        ref_low = _sub20_goertzel_power(
            self._buffer,
            self._ref_freqs[0],
            self.sample_rate_hz,
            self._window,
        )
        ref_high = _sub20_goertzel_power(
            self._buffer,
            self._ref_freqs[1],
            self.sample_rate_hz,
            self._window,
        )
        noise_floor = max(0.5 * (ref_low + ref_high), 1e-10)
        snr_db = float(10.0 * math.log10(max(sig_p, 1e-12) / noise_floor))
        self.last_snr_db = snr_db

        confidence = float(max(0.0, min(1.0, (snr_db - 2.0) / max(self.snr_threshold_db, 1.0))))
        ts = time.monotonic() if now is None else now
        if snr_db >= self.snr_threshold_db and (ts - self._last_trigger_ts) >= self.cooldown_s:
            self._last_trigger_ts = ts
            return True, snr_db, confidence
        return False, snr_db, confidence


# ---------------------------------------------------------------------------
# Dual-Mode Sensor Sources (Simulation + Hardware UDP / Serial / I2C Bridge)
# ---------------------------------------------------------------------------


class EarthPulseSimulator:
    """Synthesizes continuous realistic Earth-pulse + atmospheric noise + wake beacons."""

    def __init__(
        self,
        mode: EarthPulseMode = EarthPulseMode.SCHUMANN,
        sample_rate_hz: float = DEFAULT_PROC_RATE_HZ,
        drift_ppm: float = 180.0,
        noise_std: float = 0.28,
        seed: int = 2026,
    ) -> None:
        self.config = PULSE_CONFIGS[mode]
        self.sample_rate_hz = sample_rate_hz
        self.drift_ppm = drift_ppm
        self.noise_std = noise_std
        self._rng = np.random.default_rng(seed)
        self._sample_cursor: int = 0
        self._phase_offset: float = float(self._rng.uniform(0.0, 2.0 * np.pi))
        self._pending_beacon: Deque[float] = collections.deque()
        self._lock = threading.Lock()

    def inject_infrasound_beacon(
        self,
        freq_hz: float = DEFAULT_BEACON_FREQ_HZ,
        duration_s: float = 1.5,
        amplitude: float = 1.35,
    ) -> None:
        """Queue a synthetic 12–16 Hz infrasound wake-up burst into the stream."""
        burst = synthesize_infrasound_beacon(
            freq_hz=freq_hz,
            duration_s=duration_s,
            sample_rate_hz=self.sample_rate_hz,
            amplitude=amplitude,
        )
        with self._lock:
            self._pending_beacon.extend(burst.tolist())

    def read_block(self, num_samples: int) -> np.ndarray:
        """Generate the next contiguous chunk of simulated <20 Hz ambient waveform."""
        idx = np.arange(self._sample_cursor, self._sample_cursor + num_samples, dtype=np.float64)
        self._sample_cursor += num_samples
        t = idx / self.sample_rate_hz

        # True Earth-pulse frequency slightly offset by local crystal drift
        f_actual = self.config.nominal_freq_hz * (1.0 + self.drift_ppm * 1e-6)
        fundamental = 1.0 * np.sin(2.0 * np.pi * f_actual * t + self._phase_offset)
        # Subtle slow atmospheric drift + broadband seismic/barometric floor
        slow_wander = 0.15 * np.sin(2.0 * np.pi * 0.03 * t)
        noise = self._rng.normal(0.0, self.noise_std, size=num_samples)
        block = fundamental + slow_wander + noise

        with self._lock:
            if self._pending_beacon:
                n_add = min(num_samples, len(self._pending_beacon))
                for i in range(n_add):
                    block[i] += self._pending_beacon.popleft()

        return block


class HardwareSensorBridge:
    """External sensor listener for ESP32 / Raspberry Pi MEMS barometers & geophones.

    Supported transports (zero mandatory extra dependencies):
      - UDP          : Receives newline JSON (`{"sample": 0.42}` or `{"samples": [...]}`)
                       or little-endian float32 arrays (`<Nf`).
      - SERIAL       : Reads newline-delimited float samples from a POSIX serial device
                       (e.g. `/dev/ttyUSB0` or `/dev/ttyACM0`, using `pyserial` if
                       installed or standard non-blocking file I/O).
      - I2C_CALLBACK : Calls a user-supplied `sample_callback() -> Sequence[float]`
                       wrapping Raspberry Pi `smbus2` / BMP388 / ADS1115 drivers.
    """

    def __init__(
        self,
        transport: HardwareTransport = HardwareTransport.UDP,
        input_rate_hz: float = DEFAULT_PROC_RATE_HZ,
        target_rate_hz: float = DEFAULT_PROC_RATE_HZ,
        udp_host: str = "127.0.0.1",
        udp_port: int = 9420,
        serial_port: Optional[str] = None,
        serial_baud: int = 115200,
        i2c_callback: Optional[Callable[[], List[float]]] = None,
    ) -> None:
        self.transport = transport
        self.input_rate_hz = input_rate_hz
        self.target_rate_hz = target_rate_hz
        self.udp_host = udp_host
        self.udp_port = udp_port
        self.serial_port = serial_port
        self.serial_baud = serial_baud
        self.i2c_callback = i2c_callback

        self._sock: Optional[socket.socket] = None
        self._serial_handle: Optional[object] = None
        self._queue: Deque[float] = collections.deque(maxlen=int(input_rate_hz * 10))
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._reader_thread: Optional[threading.Thread] = None

    def start(self) -> None:
        self._stop_event.clear()
        if self.transport == HardwareTransport.UDP:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((self.udp_host, self.udp_port))
            sock.settimeout(0.25)
            self._sock = sock
            self._reader_thread = threading.Thread(
                target=self._udp_loop, name="earth-pulse-udp", daemon=True
            )
            self._reader_thread.start()
            logger.info("EarthPulse hardware UDP bridge bound on %s:%d", self.udp_host, self.udp_port)
        elif self.transport == HardwareTransport.SERIAL:
            if not self.serial_port:
                raise ValueError("serial_port is required for HardwareTransport.SERIAL")
            self._reader_thread = threading.Thread(
                target=self._serial_loop, name="earth-pulse-serial", daemon=True
            )
            self._reader_thread.start()
            logger.info("EarthPulse hardware Serial bridge listening on %s", self.serial_port)
        elif self.transport == HardwareTransport.I2C_CALLBACK:
            if self.i2c_callback is None:
                raise ValueError("i2c_callback is required for HardwareTransport.I2C_CALLBACK")
            self._reader_thread = threading.Thread(
                target=self._i2c_loop, name="earth-pulse-i2c", daemon=True
            )
            self._reader_thread.start()
            logger.info("EarthPulse hardware I2C callback bridge started")

    def stop(self) -> None:
        self._stop_event.set()
        if self._sock is not None:
            try:
                self._sock.close()
            finally:
                self._sock = None
        if self._reader_thread is not None:
            self._reader_thread.join(timeout=1.5)
            self._reader_thread = None

    def _push_samples(self, values: List[float]) -> None:
        if not values:
            return
        with self._lock:
            self._queue.extend(values)

    def _udp_loop(self) -> None:
        assert self._sock is not None
        while not self._stop_event.is_set():
            try:
                data, _ = self._sock.recvfrom(4096)
            except socket.timeout:
                continue
            except OSError:
                break

            parsed: List[float] = []
            # Attempt JSON payload first, then raw little-endian float32 frames
            try:
                text = data.decode("utf-8").strip()
                if text.startswith("{"):
                    obj = json.loads(text)
                    if "samples" in obj and isinstance(obj["samples"], list):
                        parsed = [float(v) for v in obj["samples"]]
                    elif "sample" in obj:
                        parsed = [float(obj["sample"])]
                else:
                    parsed = [float(tok) for tok in text.replace(",", " ").split() if tok]
            except (UnicodeDecodeError, ValueError, json.JSONDecodeError):
                if len(data) % 4 == 0 and len(data) > 0:
                    count = len(data) // 4
                    parsed = list(struct.unpack(f"<{count}f", data))

            self._push_samples(parsed)

    def _serial_loop(self) -> None:
        assert self.serial_port is not None
        try:
            try:
                import serial  # type: ignore[import-not-found]

                handle = serial.Serial(self.serial_port, self.serial_baud, timeout=0.25)
                use_pyserial = True
            except ImportError:
                handle = open(self.serial_port, "r", encoding="utf-8", errors="ignore")
                use_pyserial = False

            self._serial_handle = handle
            try:
                while not self._stop_event.is_set():
                    raw_line = handle.readline()
                    if not raw_line:
                        continue
                    line = raw_line.decode("utf-8", errors="ignore") if use_pyserial else str(raw_line)
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        if line.startswith("{"):
                            obj = json.loads(line)
                            val = float(obj.get("sample", 0.0))
                            self._push_samples([val])
                        else:
                            self._push_samples([float(line)])
                    except (ValueError, json.JSONDecodeError):
                        continue
            finally:
                handle.close()
        except OSError as exc:
            logger.error("Serial hardware bridge error on %s: %s", self.serial_port, exc)

    def _i2c_loop(self) -> None:
        assert self.i2c_callback is not None
        poll_interval = max(0.01, 10.0 / self.input_rate_hz)
        while not self._stop_event.wait(poll_interval):
            try:
                vals = self.i2c_callback()
                if vals:
                    self._push_samples([float(v) for v in vals])
            except Exception:
                logger.exception("I2C sensor callback raised an error")

    def read_block(self, min_samples: int) -> np.ndarray:
        """Drain buffered hardware samples and decimate to target_rate_hz if needed."""
        with self._lock:
            if len(self._queue) < min_samples:
                return np.empty(0, dtype=np.float64)
            raw = np.array([self._queue.popleft() for _ in range(len(self._queue))], dtype=np.float64)
        return decimate_sensor_stream(raw, self.input_rate_hz, self.target_rate_hz)


# ---------------------------------------------------------------------------
# High-Level EarthPulseSync Controller
# ---------------------------------------------------------------------------


class EarthPulseSync:
    """Manages <20 Hz Earth-pulse PLL clock sync and infrasound wake-up triggering."""

    def __init__(
        self,
        pulse_mode: EarthPulseMode = EarthPulseMode.SCHUMANN,
        input_mode: SensorInputMode = SensorInputMode.SIMULATION,
        sample_rate_hz: float = DEFAULT_PROC_RATE_HZ,
        beacon_freq_hz: float = DEFAULT_BEACON_FREQ_HZ,
        wake_on_infrasound: bool = True,
        window_duration_s: Optional[float] = None,
        sim_drift_ppm: float = 180.0,
        sim_noise_std: float = 0.25,
        hardware_bridge: Optional[HardwareSensorBridge] = None,
        on_wake: Optional[Callable[[WakeTriggerEvent], None]] = None,
    ) -> None:
        self.pulse_mode = pulse_mode
        self.input_mode = input_mode
        self.sample_rate_hz = sample_rate_hz
        self.beacon_freq_hz = beacon_freq_hz
        self.wake_on_infrasound = wake_on_infrasound
        self.window_duration_s = (
            window_duration_s
            if window_duration_s is not None
            else PULSE_CONFIGS[pulse_mode].window_duration_s
        )
        self._on_wake = on_wake

        self.pll = NaturalPulsePLL(mode=pulse_mode, sample_rate_hz=sample_rate_hz)
        self.beacon_detector = InfrasoundBeaconDetector(
            beacon_freq_hz=beacon_freq_hz,
            sample_rate_hz=sample_rate_hz,
        )

        self.simulator = EarthPulseSimulator(
            mode=pulse_mode,
            sample_rate_hz=sample_rate_hz,
            drift_ppm=sim_drift_ppm,
            noise_std=sim_noise_std,
        )
        self.hardware_bridge = hardware_bridge

        self._lock = threading.Lock()
        self._window_open_until: float = 0.0
        self._active_trigger_source: str = "sleep"
        self._sync_epoch: int = 0
        self._last_wake_event: Optional[WakeTriggerEvent] = None

        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self.wake_queue: Optional[asyncio.Queue[WakeTriggerEvent]] = None
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._running = False

    def start(self, loop: Optional[asyncio.AbstractEventLoop] = None) -> None:
        """Start background <20 Hz sensor ingestion, PLL tracking, and beacon detection."""
        if self._running:
            return

        self._loop = loop
        if self._loop is not None:
            self.wake_queue = asyncio.Queue(maxsize=64)

        self._stop_event.clear()
        if self.input_mode == SensorInputMode.HARDWARE:
            if self.hardware_bridge is None:
                self.hardware_bridge = HardwareSensorBridge(
                    transport=HardwareTransport.UDP,
                    input_rate_hz=self.sample_rate_hz,
                    target_rate_hz=self.sample_rate_hz,
                )
            self.hardware_bridge.start()

        self._thread = threading.Thread(
            target=self._run_loop, name="earth-pulse-sync", daemon=True
        )
        self._thread.start()
        self._running = True
        logger.info(
            "EarthPulseSync started (input=%s, mode=%s, nominal=%.2f Hz, beacon=%.1f Hz)",
            self.input_mode.value,
            self.pulse_mode.value,
            self.pll.config.nominal_freq_hz,
            self.beacon_freq_hz,
        )

    def stop(self) -> None:
        if not self._running:
            return
        self._stop_event.set()
        if self.hardware_bridge is not None:
            self.hardware_bridge.stop()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None
        self._running = False

    def inject_wake_beacon(
        self,
        freq_hz: Optional[float] = None,
        duration_s: float = 1.5,
        amplitude: float = 1.35,
    ) -> None:
        """Inject a simulated 12–16 Hz wake-up burst (valid in SIMULATION mode)."""
        target = self.beacon_freq_hz if freq_hz is None else freq_hz
        self.simulator.inject_infrasound_beacon(
            freq_hz=target,
            duration_s=duration_s,
            amplitude=amplitude,
        )

    def _emit_wake(self, event: WakeTriggerEvent) -> None:
        now = time.monotonic()
        with self._lock:
            self._window_open_until = max(self._window_open_until, now + event.window_duration_s)
            self._active_trigger_source = event.source
            self._sync_epoch = event.sync_epoch
            self._last_wake_event = event

        if self._on_wake is not None:
            try:
                self._on_wake(event)
            except Exception:
                logger.exception("Error in EarthPulseSync on_wake callback")

        if self._loop is not None and self.wake_queue is not None:
            self._loop.call_soon_threadsafe(self._push_wake_async, event)

        logger.info(
            "EarthPulse WAKE triggered: source=%s epoch=%d freq=%.2fHz snr=%.1fdB window=%.1fs",
            event.source,
            event.sync_epoch,
            event.frequency_hz,
            event.snr_db,
            event.window_duration_s,
        )

    def _push_wake_async(self, event: WakeTriggerEvent) -> None:
        if self.wake_queue is None:
            return
        if self.wake_queue.full():
            try:
                self.wake_queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            self.wake_queue.put_nowait(event)
        except asyncio.QueueFull:
            pass

    def _run_loop(self) -> None:
        chunk_s = 0.10  # 100 ms blocks (10 samples @ 100 Hz)
        chunk_samples = max(4, int(round(self.sample_rate_hz * chunk_s)))

        while not self._stop_event.wait(chunk_s):
            if self.input_mode == SensorInputMode.SIMULATION:
                block = self.simulator.read_block(chunk_samples)
            else:
                assert self.hardware_bridge is not None
                block = self.hardware_bridge.read_block(chunk_samples)
                if len(block) == 0:
                    continue

            self.process_samples(block)

    def process_samples(self, block: np.ndarray, now_mono: Optional[float] = None) -> List[WakeTriggerEvent]:
        """Synchronously feed a <20 Hz block through the PLL and beacon detector."""
        events: List[WakeTriggerEvent] = []
        ts_wall = time.time()

        # 1. Update Natural Pulse PLL and check synchronized epoch windows
        epochs = self.pll.process_block(block)
        for epoch in epochs:
            ev = WakeTriggerEvent(
                source="earth_pulse_window",
                timestamp=ts_wall,
                window_duration_s=self.window_duration_s,
                sync_epoch=epoch,
                frequency_hz=self.pll.detected_freq_hz,
                snr_db=self.pll.ambient_snr_db,
                confidence=self.pll.lock_confidence,
            )
            self._emit_wake(ev)
            events.append(ev)

        # 2. Scan for intentional long-range 12–16 Hz infrasound wake-up beacons
        if self.wake_on_infrasound:
            triggered, snr_db, conf = self.beacon_detector.process_block(block, now=now_mono)
            if triggered:
                ev = WakeTriggerEvent(
                    source="infrasound_beacon",
                    timestamp=ts_wall,
                    window_duration_s=max(self.window_duration_s, 3.0),
                    sync_epoch=self.pll.cycle_count,
                    frequency_hz=self.beacon_freq_hz,
                    snr_db=snr_db,
                    confidence=conf,
                )
                self._emit_wake(ev)
                events.append(ev)

        return events

    def is_listening_window_open(self) -> Tuple[bool, str, int]:
        """Return (window_open, trigger_source, current_sync_epoch)."""
        now = time.monotonic()
        with self._lock:
            if now < self._window_open_until:
                return True, self._active_trigger_source, self._sync_epoch
            return False, "sleep", self._sync_epoch

    def get_status(self) -> EarthPulseStatus:
        window_open, source, epoch = self.is_listening_window_open()
        with self._lock:
            last_ev = self._last_wake_event
        return EarthPulseStatus(
            input_mode=self.input_mode.value,
            pulse_mode=self.pulse_mode.value,
            target_freq_hz=self.pll.config.nominal_freq_hz,
            detected_freq_hz=self.pll.detected_freq_hz,
            phase_rad=self.pll.theta,
            phase_locked=self.pll.phase_locked,
            lock_confidence=self.pll.lock_confidence,
            clock_drift_ppm=self.pll.clock_drift_ppm,
            ambient_snr_db=self.pll.ambient_snr_db,
            beacon_freq_hz=self.beacon_freq_hz,
            beacon_snr_db=self.beacon_detector.last_snr_db,
            window_active=window_open,
            active_trigger_source=source if window_open else "sleep",
            next_window_in_s=self.pll.seconds_until_next_window,
            sync_epoch=epoch,
            cycles_locked=self.pll.cycles_locked,
            last_wake_event=last_ev,
            sample_rate_hz=self.sample_rate_hz,
        )


# ---------------------------------------------------------------------------
# Fast Offline Simulation Helper (No Real-Time Sleep Required)
# ---------------------------------------------------------------------------


def run_offline_earth_pulse_test(
    pulse_mode: EarthPulseMode = EarthPulseMode.SCHUMANN,
    duration_s: float = 16.0,
    drift_ppm: float = 180.0,
    noise_std: float = 0.25,
    inject_beacon_at_s: Optional[float] = 10.0,
) -> Tuple[EarthPulseStatus, List[WakeTriggerEvent]]:
    """Run an accelerated offline simulation of Earth-pulse PLL lock + infrasound beacon."""
    sync = EarthPulseSync(
        pulse_mode=pulse_mode,
        input_mode=SensorInputMode.SIMULATION,
        sim_drift_ppm=drift_ppm,
        sim_noise_std=noise_std,
    )
    chunk_s = 0.1
    chunk_n = int(round(sync.sample_rate_hz * chunk_s))
    steps = int(round(duration_s / chunk_s))
    all_events: List[WakeTriggerEvent] = []
    beacon_injected = False

    for step in range(steps):
        sim_t = step * chunk_s
        if inject_beacon_at_s is not None and not beacon_injected and sim_t >= inject_beacon_at_s:
            sync.inject_wake_beacon(freq_hz=sync.beacon_freq_hz, duration_s=1.5, amplitude=1.4)
            beacon_injected = True
        block = sync.simulator.read_block(chunk_n)
        events = sync.process_samples(block, now_mono=sim_t + 10.0)
        all_events.extend(events)

    return sync.get_status(), all_events


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Infrasound & Earth-Pulse PLL Synchronization Self-Test"
    )
    parser.add_argument(
        "--mode",
        choices=["schumann", "microbarom"],
        default="schumann",
        help="Ambient Earth-pulse mode (7.83 Hz Schumann or 0.20 Hz microbarom)",
    )
    parser.add_argument("--drift-ppm", type=float, default=180.0, help="Simulated clock drift (ppm)")
    parser.add_argument("--noise", type=float, default=0.25, help="Atmospheric/seismic noise std")
    args = parser.parse_args()

    mode_enum = EarthPulseMode(args.mode)
    sim_dur = 26.0 if mode_enum == EarthPulseMode.MICROBAROM else 14.0
    beacon_t = 18.0 if mode_enum == EarthPulseMode.MICROBAROM else 9.0

    status, triggers = run_offline_earth_pulse_test(
        pulse_mode=mode_enum,
        duration_s=sim_dur,
        drift_ppm=args.drift_ppm,
        noise_std=args.noise,
        inject_beacon_at_s=beacon_t,
    )
    print("=" * 72)
    print(f"Earth-Pulse Synchronization Test ({mode_enum.value.upper()})")
    print("=" * 72)
    print(json.dumps(status.to_dict(), indent=2))
    print(f"\nWake Triggers Fired: {len(triggers)}")
    for ev in triggers:
        print(" ", ev.to_dict())
