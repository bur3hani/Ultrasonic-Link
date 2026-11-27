"""Hardware Audio I/O Transceiver for Dual-Band Hybrid Acoustic Communication.

Provides non-blocking full/half-duplex acoustic transmission and continuous
background microphone demodulation using `sounddevice`, pushing validated
packets into both an `asyncio.Queue` and a bounded thread-safe inbox.

Supports a software loopback mode (`loopback_mode=True`) that routes outgoing
waveforms through the realistic room-echo + AWGN channel simulator so the full
transceiver and MCP server can be tested on a single machine without hardware.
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

logger = logging.getLogger("acoustic.transceiver")


class AcousticTransceiver:
    """Thread-safe hardware audio transceiver with continuous RX demodulation."""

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

        # Thread-safe audio ring buffer for incoming microphone samples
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
        self._input_stream: Optional[sd.InputStream] = None
        self._stop_event = threading.Event()
        self._worker_thread: Optional[threading.Thread] = None
        self._running = False

    # -----------------------------------------------------------------------
    # Lifecycle
    # -----------------------------------------------------------------------

    def start(self, loop: Optional[asyncio.AbstractEventLoop] = None) -> None:
        """Start background microphone capture and continuous DSP demodulation."""
        if self._running:
            return

        self._loop = loop
        if self._loop is not None:
            self.packet_queue = asyncio.Queue(maxsize=256)

        self._stop_event.clear()

        if not self.loopback_mode:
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
                "Microphone RX stream started at %d Hz (node_id=%d, device=%s)",
                self.sample_rate,
                self.node_id,
                self.input_device if self.input_device is not None else "default",
            )
        else:
            logger.info(
                "Transceiver started in software loopback mode (echo=%.1f ms, snr=%.1f dB)",
                self.loopback_echo_ms,
                self.loopback_snr_db,
            )

        self._worker_thread = threading.Thread(
            target=self._demodulation_loop,
            name="acoustic-rx-demod",
            daemon=True,
        )
        self._worker_thread.start()
        self._running = True

    def stop(self) -> None:
        """Stop microphone capture and cleanly join background DSP worker thread."""
        if not self._running:
            return

        self._stop_event.set()
        if self._input_stream is not None:
            try:
                self._input_stream.stop()
                self._input_stream.close()
            finally:
                self._input_stream = None

        if self._worker_thread is not None:
            self._worker_thread.join(timeout=2.0)
            self._worker_thread = None

        self._running = False
        logger.info("AcousticTransceiver stopped")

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
        """Periodically scan sliding RX ring buffer for valid ultrasonic frames."""
        min_new_samples = int(self.sample_rate * 0.15)
        while not self._stop_event.wait(self.scan_interval_s):
            with self._ring_lock:
                if self._new_samples_since_scan < min_new_samples:
                    continue
                snapshot = self._ring_buffer.copy()
                self._new_samples_since_scan = 0

            try:
                packets = self.modem.demodulate_buffer(
                    snapshot,
                    target_filter=None if self.loopback_mode else self.node_id,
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
            # Prune expired signatures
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
            "RX AcousticPacket: mode=%s target=%d payload=%r crc=0x%02X snr=%.1fdB",
            packet.mode.name,
            packet.target_id,
            packet.payload,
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
        txrx = AcousticTransceiver(node_id=1, loopback_mode=True)
        txrx.start(loop=asyncio.get_running_loop())
        try:
            await txrx.transmit_packet(target_id=1, command='{"ACT":"UNLOCK"}', human_alert=False)
            pkt = await txrx.wait_for_packet(timeout=3.0)
            print("Received via async queue:", pkt.to_dict() if pkt else None)
        finally:
            txrx.stop()

    asyncio.run(_demo())
