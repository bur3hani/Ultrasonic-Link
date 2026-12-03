"""Hardware Audio I/O Transceiver for Tri-Band Hybrid Acoustic Communication.

Provides non-blocking acoustic transmission and continuous or duty-cycled
background microphone demodulation using `sounddevice`, pushing validated
packets into both an `asyncio.Queue` and a bounded thread-safe inbox.

Off-Grid Duty-Cycled Listening Mode:
  When `offgrid_duty_cycle=True`, the high-sample-rate (48,000 Hz) ultrasonic
  receiver stays asleep to conserve CPU and ADC power until `EarthPulseSync`
  either:
    1. Hits an agreed passive Earth-pulse clock window (0.20 Hz microbarom or
       7.83 Hz Schumann resonance), OR
    2. Detects a long-range sub-20 Hz infrasound wake-up beacon (12–16 Hz).
  Once triggered, the 48 kHz ultrasonic receiver wakes for the listening window,
  captures incoming 4-MFSK frames (including Mode 00 SYNC_BEACON handoffs),
  tags them with the active `rx_trigger` source, and returns to sleep.
"""

from __future__ import annotations

import asyncio
import collections
import logging
import threading
import time
from typing import Deque, Dict, List, Optional, Tuple, Union

import numpy as np
import sounddevice as sd

from acoustic_modem import (
    SAMPLE_RATE,
    AcousticModem,
    AcousticPacket,
    EncodedFrame,
    PacketMode,
    PacketPriority,
    simulate_acoustic_channel,
)
from earth_pulse_sync import (
    EarthPulseMode,
    EarthPulseSync,
    HardwareSensorBridge,
    HardwareTransport,
    SensorInputMode,
    WakeTriggerEvent,
)

logger = logging.getLogger("acoustic.transceiver")


class AcousticTransceiver:
    """Thread-safe hardware audio transceiver with optional Earth-Pulse duty cycling."""

    def __init__(
        self,
        node_id: int = 1,
        sample_rate: int = SAMPLE_RATE,
        input_device: Optional[Union[int, str]] = None,
        output_device: Optional[Union[int, str]] = None,
        window_seconds: float = 4.5,
        scan_interval_s: float = 0.35,
        tx_holdoff_s: float = 0.14,
        inbox_capacity: int = 100,
        loopback_mode: bool = False,
        loopback_echo_ms: float = 12.5,
        loopback_echo_gain: float = 0.40,
        loopback_snr_db: float = 12.0,
        # Tri-Band / Off-Grid Earth-Pulse Synchronization options
        offgrid_duty_cycle: bool = False,
        wake_on_infrasound: bool = True,
        earth_pulse_mode: Union[EarthPulseMode, str] = EarthPulseMode.SCHUMANN,
        earth_pulse_input: Union[SensorInputMode, str] = SensorInputMode.SIMULATION,
        listen_window_s: float = 3.0,
        sensor_udp_port: Optional[int] = None,
        hardware_bridge: Optional[HardwareSensorBridge] = None,
    ) -> None:
        if not (0 <= node_id <= 15):
            raise ValueError(f"node_id must be in range 0..15, got {node_id}")

        self.node_id = node_id
        self.sample_rate = sample_rate
        self.input_device = input_device
        self.output_device = output_device
        self.window_samples = int(sample_rate * window_seconds)
        self.scan_interval_s = scan_interval_s
        self.tx_holdoff_s = tx_holdoff_s

        self.loopback_mode = loopback_mode
        self.loopback_echo_ms = loopback_echo_ms
        self.loopback_echo_gain = loopback_echo_gain
        self.loopback_snr_db = loopback_snr_db

        self.modem = AcousticModem(sample_rate=sample_rate)

        # Off-Grid Duty Cycle & Earth-Pulse Synchronization Layer
        self._duty_lock = threading.Lock()
        self.offgrid_duty_cycle = offgrid_duty_cycle
        self.wake_on_infrasound = wake_on_infrasound
        self.listen_window_s = listen_window_s
        self._ultrasonic_rx_awake = not offgrid_duty_cycle
        self._active_rx_trigger: str = "continuous" if not offgrid_duty_cycle else "sleep"
        self._active_sync_epoch: Optional[int] = None

        pulse_mode_enum = (
            earth_pulse_mode
            if isinstance(earth_pulse_mode, EarthPulseMode)
            else EarthPulseMode(earth_pulse_mode)
        )
        input_mode_enum = (
            earth_pulse_input
            if isinstance(earth_pulse_input, SensorInputMode)
            else SensorInputMode(earth_pulse_input)
        )

        if hardware_bridge is None and input_mode_enum == SensorInputMode.HARDWARE:
            hardware_bridge = HardwareSensorBridge(
                transport=HardwareTransport.UDP,
                udp_port=sensor_udp_port or 9420,
            )

        self.earth_pulse = EarthPulseSync(
            pulse_mode=pulse_mode_enum,
            input_mode=input_mode_enum,
            wake_on_infrasound=wake_on_infrasound,
            window_duration_s=listen_window_s,
            hardware_bridge=hardware_bridge,
            on_wake=self._handle_earth_pulse_wake,
        )

        # Thread-safe audio ring buffer for incoming 48 kHz microphone samples
        self._ring_lock = threading.Lock()
        self._ring_buffer = np.zeros(self.window_samples, dtype=np.float32)
        self._new_samples_since_scan = 0

        # Half-duplex TX mute timestamp (prevents decoding own speaker output)
        self._tx_lock = threading.Lock()
        self._mute_rx_until: float = 0.0

        # Validated packet inbox & deduplication cache
        self._inbox_lock = threading.Lock()
        self._inbox: Deque[AcousticPacket] = collections.deque(maxlen=inbox_capacity)
        self._dedup_cache: Dict[Tuple[int, int, str, int], float] = {}
        self._dedup_window_s: float = 2.0

        # Asyncio bridge for MCP / async consumers
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self.packet_queue: Optional[asyncio.Queue[AcousticPacket]] = None

        # Background RX stream & worker thread state
        self._stream_lock = threading.Lock()
        self._input_stream: Optional[sd.InputStream] = None
        self._stop_event = threading.Event()
        self._worker_thread: Optional[threading.Thread] = None
        self._running = False

    # -----------------------------------------------------------------------
    # Lifecycle
    # -----------------------------------------------------------------------

    def start(self, loop: Optional[asyncio.AbstractEventLoop] = None) -> None:
        """Start Earth-pulse sync layer and 48 kHz ultrasonic receiver (or duty-cycled sleep)."""
        if self._running:
            return

        self._loop = loop
        if self._loop is not None:
            self.packet_queue = asyncio.Queue(maxsize=256)

        self._stop_event.clear()

        # Start the ultra-low-power <20 Hz Earth-pulse synchronization layer
        self.earth_pulse.start(loop=loop)

        if not self.offgrid_duty_cycle:
            self._open_ultrasonic_stream()
        else:
            with self._duty_lock:
                self._ultrasonic_rx_awake = False
                self._active_rx_trigger = "sleep"
            logger.info(
                "Transceiver started in OFF-GRID DUTY-CYCLE mode "
                "(48 kHz ultrasonic RX sleeping until Earth-pulse window or infrasound wake)"
            )

        self._worker_thread = threading.Thread(
            target=self._demodulation_loop,
            name="acoustic-rx-demod",
            daemon=True,
        )
        self._worker_thread.start()
        self._running = True

    def stop(self) -> None:
        """Stop Earth-pulse sync, microphone capture, and background DSP worker."""
        if not self._running:
            return

        self._stop_event.set()
        self.earth_pulse.stop()
        self._close_ultrasonic_stream()

        if self._worker_thread is not None:
            self._worker_thread.join(timeout=2.0)
            self._worker_thread = None

        self._running = False
        logger.info("AcousticTransceiver stopped")

    # -----------------------------------------------------------------------
    # Off-Grid Duty-Cycle & Ultrasonic Stream Power Control
    # -----------------------------------------------------------------------

    def _open_ultrasonic_stream(self) -> None:
        """Wake the 48,000 Hz microphone input stream (or enable loopback RX capture)."""
        with self._stream_lock:
            if not self.loopback_mode and self._input_stream is None:
                self._input_stream = sd.InputStream(
                    samplerate=self.sample_rate,
                    channels=1,
                    dtype="float32",
                    blocksize=2048,
                    device=self.input_device,
                    callback=self._audio_input_callback,
                )
                self._input_stream.start()
                logger.info(
                    "48 kHz ultrasonic RX stream AWAKE (node_id=%d, device=%s)",
                    self.node_id,
                    self.input_device if self.input_device is not None else "default",
                )
            with self._duty_lock:
                self._ultrasonic_rx_awake = True

    def _close_ultrasonic_stream(self) -> None:
        """Sleep the 48,000 Hz microphone input stream to save off-grid power."""
        with self._stream_lock:
            if self._input_stream is not None:
                try:
                    self._input_stream.stop()
                    self._input_stream.close()
                finally:
                    self._input_stream = None
                logger.info("48 kHz ultrasonic RX stream SLEEPING (off-grid duty cycle)")
            with self._duty_lock:
                self._ultrasonic_rx_awake = False

    def _handle_earth_pulse_wake(self, event: WakeTriggerEvent) -> None:
        """Callback invoked by EarthPulseSync whenever a window or infrasound beacon fires."""
        if not self.offgrid_duty_cycle:
            return
        with self._duty_lock:
            self._active_rx_trigger = event.source
            self._active_sync_epoch = event.sync_epoch
        self._open_ultrasonic_stream()

    def set_offgrid_duty_cycle(
        self,
        enabled: bool,
        wake_on_infrasound: bool = True,
    ) -> Dict[str, object]:
        """Toggle Earth-pulse-synchronized power-saving/listening mode at runtime."""
        with self._duty_lock:
            self.offgrid_duty_cycle = enabled
            self.wake_on_infrasound = wake_on_infrasound
            self.earth_pulse.wake_on_infrasound = wake_on_infrasound

        if enabled:
            window_open, source, epoch = self.earth_pulse.is_listening_window_open()
            if window_open:
                with self._duty_lock:
                    self._active_rx_trigger = source
                    self._active_sync_epoch = epoch
                self._open_ultrasonic_stream()
            else:
                with self._duty_lock:
                    self._active_rx_trigger = "sleep"
                self._close_ultrasonic_stream()
        else:
            with self._duty_lock:
                self._active_rx_trigger = "continuous"
                self._active_sync_epoch = None
            if self._running:
                self._open_ultrasonic_stream()

        return self.get_earth_pulse_sync_status()

    def get_earth_pulse_sync_status(self) -> Dict[str, object]:
        """Return combined Earth-pulse PLL telemetry and 48 kHz ultrasonic power state."""
        ep = self.earth_pulse.get_status().to_dict()
        with self._duty_lock:
            ep["offgrid_duty_cycle"] = self.offgrid_duty_cycle
            ep["wake_on_infrasound"] = self.wake_on_infrasound
            ep["ultrasonic_rx_state"] = "awake" if self._ultrasonic_rx_awake else "sleeping"
            ep["rx_listening_mode"] = (
                self._active_rx_trigger if self.offgrid_duty_cycle else "continuous"
            )
        return ep

    def inject_simulated_infrasound_beacon(
        self,
        freq_hz: Optional[float] = None,
        duration_s: float = 1.5,
    ) -> None:
        """Inject a simulated <20 Hz wake-up burst into EarthPulseSync (simulation mode)."""
        self.earth_pulse.inject_wake_beacon(freq_hz=freq_hz, duration_s=duration_s)

    # -----------------------------------------------------------------------
    # Internal RX Audio Capture & Background Demodulation
    # -----------------------------------------------------------------------

    def _append_rx_samples(self, samples: np.ndarray) -> None:
        """Shift mono float32 samples into the sliding analysis ring buffer."""
        mono = samples.reshape(-1).astype(np.float32, copy=False)
        n = len(mono)
        if n == 0:
            return
        with self._ring_lock:
            if n >= self.window_samples:
                self._ring_buffer[:] = mono[-self.window_samples :]
            else:
                self._ring_buffer[:-n] = self._ring_buffer[n:]
                self._ring_buffer[-n:] = mono
            self._new_samples_since_scan += n

    def _audio_input_callback(
        self,
        indata: np.ndarray,
        frames: int,
        time_info: object,
        status: sd.CallbackFlags,
    ) -> None:
        if status:
            logger.debug("Audio input stream status flag: %s", status)

        # Half-duplex suppression while our own speaker is transmitting + room decay tail
        if time.monotonic() < self._mute_rx_until:
            self._append_rx_samples(np.zeros(frames, dtype=np.float32))
            return

        self._append_rx_samples(indata[:, 0])

    def _demodulation_loop(self) -> None:
        """Periodically scan sliding RX ring buffer when the 48 kHz receiver is awake."""
        min_new_samples = int(self.sample_rate * 0.15)
        while not self._stop_event.wait(self.scan_interval_s):
            # In off-grid duty-cycle mode, enforce sleep/wake listening windows
            if self.offgrid_duty_cycle:
                window_open, source, epoch = self.earth_pulse.is_listening_window_open()
                if not window_open:
                    if self._ultrasonic_rx_awake:
                        with self._duty_lock:
                            self._active_rx_trigger = "sleep"
                        self._close_ultrasonic_stream()
                    continue
                else:
                    if not self._ultrasonic_rx_awake:
                        with self._duty_lock:
                            self._active_rx_trigger = source
                            self._active_sync_epoch = epoch
                        self._open_ultrasonic_stream()
                    rx_trigger = source
                    sync_epoch: Optional[int] = epoch
            else:
                rx_trigger = "continuous"
                sync_epoch = None

            with self._ring_lock:
                if self._new_samples_since_scan < min_new_samples:
                    continue
                snapshot = self._ring_buffer.copy()
                self._new_samples_since_scan = 0

            try:
                packets = self.modem.demodulate_buffer(
                    snapshot,
                    target_filter=None if self.loopback_mode else self.node_id,
                    rx_trigger=rx_trigger,
                    sync_epoch=sync_epoch,
                )
            except Exception:
                logger.exception("Error during background acoustic demodulation")
                continue

            for pkt in packets:
                self._enqueue_if_unique(pkt)

    def _enqueue_if_unique(self, packet: AcousticPacket) -> bool:
        """Deduplicate sliding-window re-detections and dispatch packet to queues."""
        now = time.monotonic()
        signature = (int(packet.mode), packet.target_id, packet.payload, packet.crc8)

        with self._inbox_lock:
            expired = [k for k, ts in self._dedup_cache.items() if now - ts > self._dedup_window_s]
            for k in expired:
                del self._dedup_cache[k]

            if signature in self._dedup_cache:
                return False

            self._dedup_cache[signature] = now
            self._inbox.append(packet)

        if self._loop is not None and self.packet_queue is not None:
            self._loop.call_soon_threadsafe(self._push_async_queue, packet)

        logger.info(
            "RX AcousticPacket: mode=%s target=%d payload=%r trigger=%s crc=0x%02X snr=%.1fdB",
            packet.mode.name,
            packet.target_id,
            packet.payload,
            packet.rx_trigger,
            packet.crc8,
            packet.snr_db,
        )
        return True

    def _push_async_queue(self, packet: AcousticPacket) -> None:
        if self.packet_queue is None:
            return
        if self.packet_queue.full():
            try:
                self.packet_queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            self.packet_queue.put_nowait(packet)
        except asyncio.QueueFull:
            pass

    # -----------------------------------------------------------------------
    # Transmission (TX)
    # -----------------------------------------------------------------------

    def _play_waveform_blocking(self, frame: EncodedFrame, mode: PacketMode) -> None:
        """Transmit waveform through speaker hardware or inject into loopback channel."""
        with self._tx_lock:
            if self.loopback_mode:
                simulated_rx = simulate_acoustic_channel(
                    frame.waveform,
                    sample_rate=self.sample_rate,
                    echo_delay_ms=self.loopback_echo_ms,
                    echo_attenuation=self.loopback_echo_gain,
                    snr_db=self.loopback_snr_db,
                    seed=int(time.time() * 1000) & 0xFFFF,
                )
                if mode == PacketMode.HUMAN_AUDIBLE_ONLY:
                    pkt = self.modem.demodulate_human_morse(simulated_rx)
                    if pkt is not None:
                        self._enqueue_if_unique(pkt)
                else:
                    # Only buffer incoming ultrasonic loopback if RX is awake
                    if not self.offgrid_duty_cycle or self._ultrasonic_rx_awake:
                        self._append_rx_samples(simulated_rx)
                return

            # Mute RX microphone while transmitting + room echo decay holdoff
            self._mute_rx_until = time.monotonic() + frame.duration_s + self.tx_holdoff_s
            sd.play(
                frame.waveform,
                samplerate=self.sample_rate,
                device=self.output_device,
                blocking=True,
            )
            self._mute_rx_until = time.monotonic() + self.tx_holdoff_s

    async def transmit_packet(
        self,
        target_id: int,
        command: str,
        human_alert: bool = False,
        priority: PacketPriority = PacketPriority.NORMAL,
    ) -> EncodedFrame:
        """Encode and transmit a machine packet (optionally with 900 Hz human Morse)."""
        mode = PacketMode.HUMAN_ALERT_M2M if human_alert else PacketMode.SILENT_M2M
        frame = self.modem.encode_packet(
            payload=command,
            target_id=target_id,
            mode=mode,
            priority=priority,
        )
        await asyncio.to_thread(self._play_waveform_blocking, frame, mode)
        return frame

    async def transmit_wake_handoff(
        self,
        target_id: int = 0,
        next_burst_ms: int = 120,
    ) -> EncodedFrame:
        """Transmit a Mode 00 SYNC_BEACON / WAKE_HANDOFF frame confirming Earth-pulse lock."""
        ep_status = self.earth_pulse.get_status()
        frame = self.modem.encode_wake_handoff(
            target_id=target_id,
            sync_epoch=ep_status.sync_epoch,
            drift_ppm=ep_status.clock_drift_ppm,
            next_burst_ms=next_burst_ms,
        )
        await asyncio.to_thread(self._play_waveform_blocking, frame, PacketMode.SYNC_BEACON)
        return frame

    async def transmit_human_morse(self, message: str) -> EncodedFrame:
        """Broadcast an audible 900 Hz 18 WPM Morse alert (Mode 11)."""
        frame = self.modem.encode_packet(
            payload=message,
            target_id=0,
            mode=PacketMode.HUMAN_AUDIBLE_ONLY,
            priority=PacketPriority.HIGH,
        )
        await asyncio.to_thread(
            self._play_waveform_blocking,
            frame,
            PacketMode.HUMAN_AUDIBLE_ONLY,
        )
        return frame

    # -----------------------------------------------------------------------
    # Inbox Accessors
    # -----------------------------------------------------------------------

    def get_recent_packets(self, limit: int = 20, clear: bool = False) -> List[AcousticPacket]:
        """Return up to `limit` most recent decoded packets from the inbox."""
        with self._inbox_lock:
            items = list(self._inbox)[-max(1, limit) :]
            if clear:
                self._inbox.clear()
            return items

    async def wait_for_packet(self, timeout: Optional[float] = None) -> Optional[AcousticPacket]:
        """Await the next validated packet arriving on the async queue."""
        if self.packet_queue is None:
            raise RuntimeError("Transceiver was started without an asyncio event loop")
        try:
            return await asyncio.wait_for(self.packet_queue.get(), timeout=timeout)
        except asyncio.TimeoutError:
            return None

    @staticmethod
    def list_audio_devices() -> List[Dict[str, object]]:
        """Enumerate available PortAudio input/output devices for diagnostics."""
        devices = sd.query_devices()
        return [
            {
                "index": idx,
                "name": dev["name"],
                "max_input_channels": dev["max_input_channels"],
                "max_output_channels": dev["max_output_channels"],
                "default_samplerate": dev["default_samplerate"],
            }
            for idx, dev in enumerate(devices)
        ]


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    async def _demo() -> None:
        txrx = AcousticTransceiver(
            node_id=1,
            loopback_mode=True,
            offgrid_duty_cycle=True,
            earth_pulse_mode=EarthPulseMode.SCHUMANN,
        )
        txrx.start(loop=asyncio.get_running_loop())
        try:
            # Trigger an infrasound wake-up beacon so the 48 kHz ultrasonic receiver wakes
            txrx.inject_simulated_infrasound_beacon()
            await asyncio.sleep(1.4)
            print("Earth-Pulse Status:", txrx.get_earth_pulse_sync_status())
            await txrx.transmit_wake_handoff(target_id=1)
            pkt = await txrx.wait_for_packet(timeout=3.0)
            print("Received after infrasound wake:", pkt.to_dict() if pkt else None)
        finally:
            txrx.stop()

    asyncio.run(_demo())
