'''
Cat-Printer Core

Copyright © 2021-2023 NaitLee Soft. All rights reserved.

License GPL-3.0-or-later: https://www.gnu.org/licenses/gpl-3.0.html
'''

import os
import io
import sys
import time
import argparse
import subprocess
import asyncio
import platform
import zipfile
from datetime import datetime

class ExitCodes():
    'Exit codes'
    Success = 0
    GeneralError = 1
    InvalidArgument = 2
    PrinterError = 64
    IncompleteProgram = 128
    MissingDependency = 129
    UserInterrupt = 254

def info(*args, **kwargs):
    'Just `print` to `stdout`'
    print(*args, **kwargs, file=sys.stdout, flush=True)

def debug(*args, **kwargs):
    'Timestamped debug print to `stdout`'
    ts = datetime.now().strftime('%H:%M:%S.%f')[:-3]
    print(f'[{ts}]', *args, **kwargs, file=sys.stdout, flush=True)

def error(*args, exception=None, **kwargs):
    '`print` to `stderr`, or optionally raise an exception'
    if exception is not None:
        raise exception(*args)
    else:
        print(*args, **kwargs, file=sys.stderr, flush=True)

def fatal(*args, code=ExitCodes.GeneralError, **kwargs):
    '`print` to `stderr`, and exit with `code`'
    print(*args, **kwargs, file=sys.stderr, flush=True)
    sys.exit(code)

# Do i18n first

try:
    from printer_lib.i18n import I18nLib
    for path in ('www/lang', 'lang'):
        if os.path.exists(path):
            i18n = I18nLib(path).translate
            break
    else:   # if didn't break
        error('Warning: No languages were found', exception=None)
except ImportError:
    fatal(
        'Folder "printer_lib" is incomplete or missing, please check.',
        code=ExitCodes.IncompleteProgram
    )

# Test if `pyobjc` is there on MacOS

if platform.system() == 'macOS':
    try:
        import CoreBluetooth    # pylint: disable=import-error,unused-import
    except ImportError:
        fatal(
            i18n('please-install-pyobjc-via-pip'),
            ' $ pip3 install pyobjc',
            code=ExitCodes.MissingDependency,
            sep='\n'
        )

# Test if `bleak` is there

try:
    from bleak import BleakClient, BleakScanner
    from bleak.backends.device import BLEDevice
    from bleak.exc import BleakError, BleakDBusError
except ImportError as error:
    raise error
    fatal(
        i18n('please-install-bleak-via-pip'),
        ' $ pip3 install bleak',
        code=ExitCodes.MissingDependency,
        sep='\n'
    )

# Import essential basic parts

try:
    from printer_lib.models import Models, Model, isValidModel
    from printer_lib.commander import Commander, reverse_bits
    from printer_lib.text_print import TextCanvas
except ImportError:
    fatal(
        i18n('folder-printer_lib-is-incomplete-or-missing-please-check'),
        code=ExitCodes.IncompleteProgram
    )

# Helpers

def flip(buffer, width, height, horizontally=False, vertically=True, *, overwrite=False):
    'Flip the bitmap data'
    buffer.seek(0)
    if not horizontally and not vertically:
        return buffer
    data_width = width // 8
    result_0 = io.BytesIO()
    if horizontally:
        while data := buffer.read(data_width):
            data = bytearray(map(reverse_bits, data))
            data.reverse()
            result_0.write(data)
        result_0.seek(0)
    else:
        result_0 = buffer
    result_1 = io.BytesIO()
    if vertically:
        for i in range(height - 1, -1, -1):
            result_0.seek(i * data_width)
            data = result_0.read(data_width)
            result_1.write(data)
        result_1.seek(0)
    else:
        result_1 = result_0
    buffer.seek(0)
    if overwrite:
        while data := result_1.read(data_width):
            buffer.write(data)
        buffer.seek(0)
    return result_1


# Classes

class PrinterError(Exception):
    'Exception raised when something went wrong during printing'
    message: str
    message_localized: str
    def __init__(self, *args):
        super().__init__(*args)
        self.message = args[0]
        self.message_localized = i18n(*args)

class PrinterData():
    ''' The image data to be used by `PrinterDriver`.
        Optionally give an io `file` to read PBM image data from it.
        To read the bitmap data, simply do `io` operation with attribute `data`
    '''

    buffer = 4 * 1024 * 1024

    width: int
    'Constant width'
    _data_width: int
    'Amount of data bytes per line'
    height: int
    'Total height of bitmap data'
    data: bytearray
    'Monochrome bitmap data `io`, of size `width * height // 8`'
    pages: list
    'Height of every page in a `list`'
    max_size: int
    'Max size of `data`'
    full: bool
    'Whether the data is full (i.e. have reached max size)'

    def __init__(self, width, file: io.BufferedIOBase=None, max_size=64 * 1024 * 1024):
        self.width = width
        self._data_width = width // 8
        self.height = 0
        self.max_size = max_size
        self.max_height = max_size // self._data_width
        self.full = False
        self.data = io.BytesIO()
        self.pages = []
        if file is not None:
            self.from_pbm(file)

    def write(self, data: bytearray):
        ''' Directly write bitmap data to `data` directly. For memory safety,
            will overwrite earliest data if going to reach `max_size`.
            returns the io position after writing.
        '''
        data_len = len(data)
        if self.data.tell() + data_len > self.max_size:
            self.full = True
            self.data.seek(0)
        self.data.write(data)
        position = self.data.tell()
        if not self.full:
            self.height = position // self._data_width
        return position

    def read(self, length=-1):
        ''' Read the bitmap data entirely, in chunks.
            `yield` the resulting data.
            Will finally put seek point to `0`
        '''
        self.data.seek(0)
        while chunk := self.data.read(length):
            yield chunk
        self.data.seek(0)

    def from_pbm(self, file: io.BufferedIOBase):
        ''' Read from buffer `file` that have PBM image data.
            Concatenating multiple files *is* allowed.
            Calling multiple times is also possible,
            before or after yielding `read`, not between.
            Will put seek point to last byte written.
        '''
        while signature := file.readline():
            if signature != b'P4\n':
                error('input-is-not-pbm-image', exception=PrinterError)
            while True:
                # There can be comments. Skip them
                line = file.readline()[0:-1]
                if line[0:1] != b'#':
                    break
            width, height = map(int, line.split(b' '))
            if width != self.width:
                error(
                    'unsuitable-image-width-expected-0-got-1',
                    self.width, width,
                    exception=PrinterError
                )
            self.pages.append(height)
            self.height += height
            total_size = 0
            expected_size = self._data_width * height
            while raw_data := file.read(
                    min(self.buffer, expected_size - total_size)):
                total_size += len(raw_data)
                self.write(raw_data)
                if self.full:
                    self.pages.pop(0)
            if total_size != expected_size:
                error('broken-pbm-image', exception=PrinterError)
        if file is not sys.stdin.buffer:
            file.close()

    def to_pbm(self, *, merge_pages=False):
        ''' `yield` the pages as PBM image data,
            optionally just merge to one page.
            Will restore the previous seek point.
        '''
        pointer = self.data.tell()
        self.data.seek(0)
        if merge_pages:
            yield bytearray(
                b'P4\n%i %i\n' % (self.width, self.height)
            ) + self.data.read()
        else:
            for i in self.pages:
                yield bytearray(
                    b'P4\n%i %i\n' % (self.width, i)
                ) + self.data.read(self._data_width * i)
        self.data.seek(pointer)

    def __del__(self):
        self.data.truncate(0)
        self.data.close()
        del self.data

# The driver

class PrinterDriver(Commander):
    'The core driver of Cat-Printer'

    device: BleakClient = None
    'The connected printer device.'

    model: Model = None
    'The printer model'

    scan_time: float = 4.0

    connection_timeout : float = 15.0

    font_family: str = 'font'

    text_canvas: TextCanvas = None
    flip_h: bool = False
    flip_v: bool = False
    wrap: bool = False
    rtl: bool = False
    font_scale: int = 1

    energy: int = None
    'Thermal strength of printer, range 0x0000 to 0xffff'
    speed: int = 32

    mtu: int = int(os.environ.get('CAT_PRINTER_MTU', '180'))
    'Max bytes per BLE write chunk (<= 180 recommended for SC03h / JieLi printers)'

    write_delay: float = float(os.environ.get('CAT_PRINTER_DELAY', '0.012'))
    'Delay in seconds between BLE write-without-response chunks'

    tx_characteristic = '0000ae01-0000-1000-8000-00805f9b34fb'
    rx_characteristic = '0000ae02-0000-1000-8000-00805f9b34fb'
    extra_rx_characteristics = (
        '0000ae04-0000-1000-8000-00805f9b34fb',
    )

    dry_run: bool = False
    'Test print process only, will not waste paper'

    fake: bool = False
    'Test data logic only, will not waste time'

    dump: bool = False
    'Dump traffic data, and if it\'s text printing, the resulting PBM image'

    _loop: asyncio.AbstractEventLoop = None

    _traffic_dump: io.FileIO = None

    _paused: bool = False

    _pending_data: io.BytesIO = None

    _discovered_devices: dict = None

    _last_device: tuple = None

    _subscribed_chars: list = None

    _effective_mtu: int = 180

    _tx_bytes: int = 0
    _tx_chunks: int = 0
    _tx_start: float = 0.0
    _tx_last_log: float = 0.0
    _pause_count: int = 0
    _pause_seconds: float = 0.0
    _last_status_flags: int = 0
    _last_status_text: str = ''
    _noise_dir: bool = True

    def __init__(self):
        self._loop = asyncio.get_event_loop_policy().new_event_loop()
        self._discovered_devices = {}
        self._subscribed_chars = []

    def loop(self, *futures):
        ''' Run coroutines in order in current event loop until complete,
            return its result directly, or their result as tuple.

            This 1) ensures exiting gracefully (futures always get completed before exiting),
            and 2) avoids function colors (use of "await", especially outside this script)
        '''
        results = []
        for future in futures:
            results.append(self._loop.run_until_complete(future))
        return results[0] if len(results) == 1 else tuple(results)

    def _handle_notify(self, char, data):
        raw = bytes(data)
        uuid = getattr(char, 'uuid', str(char))
        short_uuid = uuid[4:8] if len(uuid) >= 8 else uuid
        debug(f'[RX {short_uuid}] len={len(raw)} hex={raw.hex()}')

        handled_flow = False
        idx = 0
        while idx + 8 <= len(raw):
            pos = raw.find(b'\x51\x78', idx)
            if pos == -1 or pos + 6 > len(raw):
                break
            cmd = raw[pos + 2]
            direction = raw[pos + 3]
            payload_len = raw[pos + 4] | (raw[pos + 5] << 8)
            frame_end = pos + 6 + payload_len + 2
            if frame_end > len(raw):
                break
            payload = raw[pos + 6:pos + 6 + payload_len]
            if cmd == 0xae and direction == 0x01 and payload_len >= 1:
                if payload[0] != 0x00:
                    if not self._paused:
                        self._pause_count += 1
                    self._paused = True
                    debug(f'[FLOW {short_uuid}] PAUSE (payload={payload.hex()}, pause_count={self._pause_count})')
                else:
                    self._paused = False
                    debug(f'[FLOW {short_uuid}] RESUME (payload={payload.hex()})')
                handled_flow = True
            elif cmd == 0xa3 and direction == 0x01 and payload_len >= 1:
                flags = payload[0]
                status_bits = []
                if flags & 0x01:
                    status_bits.append('NO_PAPER')
                if flags & 0x02:
                    status_bits.append('COVER_OPEN')
                if flags & 0x04:
                    status_bits.append('OVERHEAT')
                if flags & 0x08:
                    status_bits.append('LOW_BATTERY')
                status_str = ','.join(status_bits) if status_bits else 'OK'
                self._last_status_flags = flags
                self._last_status_text = status_str
                debug(f'[STATUS {short_uuid}] {status_str} (flags=0x{flags:02x}, extra={payload[1:].hex()})')
            elif cmd == 0xa8 and direction == 0x01:
                debug(f'[INFO {short_uuid}] payload={payload.hex()} ascii={payload!r}')
            idx = frame_end

        if not handled_flow:
            if self.data_flow_pause in raw:
                if not self._paused:
                    self._pause_count += 1
                self._paused = True
                debug(f'[FLOW {short_uuid}] PAUSE (exact match)')
            elif self.data_flow_resume in raw:
                self._paused = False
                debug(f'[FLOW {short_uuid}] RESUME (exact match)')

    def _stop_all_notify(self, client):
        for ch_uuid in list(self._subscribed_chars):
            try:
                self.loop(client.stop_notify(ch_uuid))
            except Exception:
                pass
        self._subscribed_chars = []

    def connect(self, name=None, address=None):
        ''' Connect to this device, and operate on it
        '''
        self._pending_data = io.BytesIO()
        if self.fake:
            return
        if (self.device is not None and self.device.is_connected and address is not None and
            (self.device.address.lower() == address.lower())):
            debug(f'[BLE] Already connected to {name} ({address})')
            return
        try:
            if self.device is not None and self.device.is_connected:
                debug(f'[BLE] Disconnecting previous client {self.device.address}')
                self._stop_all_notify(self.device)
                self.loop(self.device.disconnect())
        except:     # pylint: disable=bare-except
            pass
        finally:
            self.device = None
            self._paused = False
            self._subscribed_chars = []
        if name is None and address is None:
            self._last_device = None
            return
        self.model = Models.get(name, Models['_ZZ00'])
        cached = self._discovered_devices.get(address.lower())
        targets = [cached, address] if cached is not None else [address]
        last_err = None
        for idx, target in enumerate(targets):
            def on_disconnect(_client):
                self._paused = False
                debug(f'[BLE] Disconnected callback fired for {address}')
            debug(f'[BLE] Connecting to {name} ({address}) via {"cached BLEDevice" if idx == 0 and cached is not None else "MAC address"} (timeout={self.connection_timeout}s)...')
            t0 = time.monotonic()
            client = BleakClient(target, disconnected_callback=on_disconnect, timeout=self.connection_timeout)
            try:
                self.loop(client.connect(timeout=self.connection_timeout))
                self._paused = False
                self._subscribed_chars = []
                self.loop(client.start_notify(self.rx_characteristic, self._handle_notify))
                self._subscribed_chars.append(self.rx_characteristic)
                for extra_uuid in self.extra_rx_characteristics:
                    if client.services and client.services.get_characteristic(extra_uuid) is not None:
                        try:
                            self.loop(client.start_notify(extra_uuid, self._handle_notify))
                            self._subscribed_chars.append(extra_uuid)
                        except Exception as sub_err:
                            debug(f'[BLE] Optional notify subscribe failed for {extra_uuid}: {sub_err}')
                tx_char = client.services.get_characteristic(self.tx_characteristic) if client.services else None
                max_write = getattr(tx_char, 'max_write_without_response_size', None) if tx_char else None
                if isinstance(max_write, int) and max_write > 0:
                    self._effective_mtu = min(self.mtu, max_write, 180)
                else:
                    self._effective_mtu = min(self.mtu, 180)
                debug(
                    f'[BLE] Connected to {name} ({address}) in {time.monotonic() - t0:.2f}s | '
                    f'max_write={max_write} effective_mtu={self._effective_mtu} delay={self.write_delay}s '
                    f'notify={[u[4:8] for u in self._subscribed_chars]}'
                )
                self.device = client
                self._last_device = (name, address)
                return
            except Exception as err:
                last_err = err
                debug(f'[BLE] Connect attempt #{idx + 1} failed: {type(err).__name__}: {err!r}')
                try:
                    if client.is_connected:
                        self._stop_all_notify(client)
                        self.loop(client.disconnect())
                except Exception:
                    pass
                self.device = None
                self._subscribed_chars = []
                if idx == 0 and cached is not None:
                    self._discovered_devices.pop(address.lower(), None)
                    continue
                raise last_err

    def scan(self, identifier: str=None, *, use_result=False, everything=False):
        ''' Scan for supported devices, optionally filter with `identifier`,
            which can be device model (bluetooth name), and optionally MAC address, after a comma.
            If `use_result` is True, connect to the first available device to driver instantly.
            If `everything` is True, return all bluetooth devices found.
            Note: MAC address doesn't work on Apple MacOS. In place with it,
            You need an UUID of BLE device dynamically given by MacOS.
        '''
        if self.fake:
            return []
        if everything:
            devices = self.loop(BleakScanner.discover(self.scan_time))
            for dev in devices:
                self._discovered_devices[dev.address.lower()] = dev
            return devices
        if identifier:
            if identifier.find(',') != -1:
                name, address = identifier.split(',')
                if not isValidModel(name):
                    error('model-0-is-not-supported-yet', name, exception=PrinterError)
                # TODO: is this logic correct?
                if address[2::3] != ':::::' and len(address.replace('-', '')) != 32:
                    error('invalid-address-0', address, exception=PrinterError)
                if use_result:
                    self.connect(name, address)
                return [BLEDevice(address, name, None)]
            if (not isValidModel(identifier) and
                identifier[2::3] != ':::::' and len(identifier.replace('-', '')) != 32):
                error('model-0-is-not-supported-yet', identifier, exception=PrinterError)
        # scanner = BleakScanner()
        debug(f'[BLE] Scanning for {self.scan_time}s (everything={everything}, identifier={identifier!r})...')
        t0 = time.monotonic()
        discovered = self.loop(
            BleakScanner.discover(self.scan_time)
        )
        for dev in discovered:
            self._discovered_devices[dev.address.lower()] = dev
        devices = [x for x in discovered if isValidModel(x.name)]
        debug(f'[BLE] Scan done in {time.monotonic() - t0:.2f}s: {len(discovered)} total, {len(devices)} matched ({[(d.name, d.address) for d in devices]})')
        if identifier:
            if isValidModel(identifier):
                devices = [dev for dev in devices if dev.name.startswith(identifier)]
            else:
                devices = [dev for dev in devices if dev.address.lower() == identifier.lower()]
        if use_result and len(devices) != 0:
            self.connect(devices[0].name, devices[0].address)
        return devices

    def print(self, file: io.BufferedIOBase, *, mode='default',
              identifier: str=None):
        ''' Print data of `file`.
            Currently, available modes are `pbm` and `text`.
            If no devices were connected, scan & connect to one first.
        '''
        self._pending_data = io.BytesIO()
        self._paused = False
        self._tx_bytes = 0
        self._tx_chunks = 0
        self._tx_start = time.monotonic()
        self._tx_last_log = self._tx_start
        self._pause_count = 0
        self._pause_seconds = 0.0
        self._last_status_flags = 0
        self._last_status_text = ''
        if self.device is None or not self.device.is_connected:
            if identifier is None and self._last_device is not None:
                self.connect(*self._last_device)
            else:
                self.scan(identifier, use_result=True)
        if (self.device is None or not self.device.is_connected) and not self.fake:
            error('no-available-devices-found', exception=PrinterError)
        if mode in ('pbm', 'default'):
            printer_data = PrinterData(self.model.paper_width, file)
            debug(
                f'[PRINT] Starting bitmap: {printer_data.width}x{printer_data.height}px '
                f'(~{printer_data.height / 8.0:.1f}mm), energy=0x{self.energy or 0:04x}, '
                f'speed={self.speed}, dry_run={self.dry_run}, mtu={self._effective_mtu}, delay={self.write_delay}s'
            )
            self._print_bitmap(printer_data)
            elapsed = time.monotonic() - self._tx_start
            rate = (self._tx_bytes / 1024.0 / elapsed) if elapsed > 0 else 0.0
            debug(
                f'[PRINT] Done in {elapsed:.2f}s | sent={self._tx_bytes}B ({self._tx_chunks} chunks, {rate:.2f} KB/s) | '
                f'pauses={self._pause_count} ({self._pause_seconds:.2f}s) | connected={self.device.is_connected if self.device else False}'
            )
        elif mode == 'text':
            self._print_text(file)
        else:
            ... # TODO: other?

    async def _tx_chunk(self, chunk):
        await self.device.write_gatt_char(self.tx_characteristic, chunk, response=False)
        if self.write_delay > 0:
            await asyncio.sleep(self.write_delay)

    def flush(self, check_faults=True):
        'Send pending data instantly, but will block if paused'
        self._pending_data.seek(0)
        chunk_size = self._effective_mtu or min(self.mtu, 180)
        while chunk := self._pending_data.read(chunk_size):
            if self.device is None or not self.device.is_connected:
                raise EOFError('Printer disconnected during flush')
            if check_faults and self._last_status_flags:
                raise PrinterError(f'Printer fault: {self._last_status_text}')
            pause_wait_start = None
            while self._paused:
                if self.device is None or not self.device.is_connected:
                    raise EOFError('Printer disconnected while paused')
                if pause_wait_start is None:
                    pause_wait_start = time.monotonic()
                    debug(f'[TX] Waiting for printer RESUME (sent={self._tx_bytes}B)...')
                if time.monotonic() - pause_wait_start > 15.0:
                    debug('[TX] WARNING: Flow-control PAUSE timeout (15s), forcing resume')
                    self._paused = False
                    break
                self.loop(asyncio.sleep(0.05))
            if pause_wait_start is not None:
                waited = time.monotonic() - pause_wait_start
                self._pause_seconds += waited
                debug(f'[TX] Resumed after {waited:.2f}s pause')
            self.loop(self._tx_chunk(chunk))
            self._tx_bytes += len(chunk)
            self._tx_chunks += 1
            now = time.monotonic()
            if now - self._tx_last_log >= 1.0:
                elapsed = now - self._tx_start
                rate = (self._tx_bytes / 1024.0 / elapsed) if elapsed > 0 else 0.0
                debug(
                    f'[TX] Progress: {self._tx_bytes}B ({self._tx_chunks} chunks, {rate:.2f} KB/s, '
                    f'pauses={self._pause_count}, connected={self.device.is_connected})'
                )
                self._tx_last_log = now
        self._pending_data.seek(0)
        self._pending_data.truncate()

    def send(self, data):
        ''' Pend `data`, send if enough size is reached.
            You can manually `flush` to send data instantly,
            and should do `flush` at the end of printing.
        '''
        if self.dump:
            if self._traffic_dump is None:
                self._traffic_dump = open('traffic.dump', 'wb')
            self._traffic_dump.write(data)
        if self.fake:
            return
        self._pending_data.write(data)
        chunk_size = self._effective_mtu or min(self.mtu, 180)
        if self._pending_data.tell() >= chunk_size * 12:
            self.flush()

    def play_noise(self, *, pattern='buzz', speed=8, steps=48, oscillate=True):
        ''' Drive the stepper motor without heating to produce sound patterns.
            Uses alternating feed/retract when oscillate=True so no paper is wasted.
        '''
        self._pending_data = io.BytesIO()
        self._paused = False
        self._tx_bytes = 0
        self._tx_chunks = 0
        self._tx_start = time.monotonic()
        self._tx_last_log = self._tx_start
        self._pause_count = 0
        self._pause_seconds = 0.0
        self._last_status_flags = 0
        self._last_status_text = ''
        if self.device is None or not self.device.is_connected:
            if self._last_device is not None:
                self.connect(*self._last_device)
            else:
                self.scan(None, use_result=True)
        if (self.device is None or not self.device.is_connected) and not self.fake:
            error('no-available-devices-found', exception=PrinterError)

        speed = max(4, min(60, int(speed)))
        steps = max(8, min(256, int(steps)))
        debug(f'[NOISE] pattern={pattern} speed={speed} steps={steps} oscillate={oscillate}')

        def move(spd, st, forward):
            self.set_speed(max(4, min(60, int(spd))))
            if forward or not oscillate:
                self.feed_paper(max(4, min(256, int(st))))
            else:
                self.retract_paper(max(4, min(256, int(st))))

        self.get_device_state()
        self.set_energy(0)
        self.apply_energy()

        if pattern == 'calibrate':
            # Descending speed = ascending pitch across the motor's audible range
            scale = [40, 30, 22, 16, 12, 9, 7, 5]
            for idx, spd in enumerate(scale):
                move(spd, max(24, min(96, round(1200 / spd))), idx % 2 == 0)
        elif pattern == 'siren':
            sweep = [6, 8, 11, 15, 20, 26, 20, 15, 11, 8]
            for idx, spd in enumerate(sweep):
                move(spd, max(16, steps // 2), idx % 2 == 0)
        elif pattern == 'rattle':
            short_steps = max(8, min(24, steps // 2))
            for idx in range(10):
                move(speed, short_steps, idx % 2 == 0)
        elif pattern == 'melody':
            notes = [
                (24, 24), (18, 24), (14, 24), (10, 32),
                (14, 24), (10, 24), (7, 40), (12, 28),
            ]
            for idx, (spd, st) in enumerate(notes):
                move(spd, st, idx % 2 == 0)
        else:  # 'buzz'
            for idx in range(4):
                move(speed, steps, idx % 2 == 0)

        self.get_device_state()
        self.flush(check_faults=False)
        if not self.fake and self.device is not None and self.device.is_connected:
            self.loop(asyncio.sleep(0.15))

    def play_sequence(self, notes, *, oscillate=True, init=False):
        ''' Play a timed sequence of stepper-motor tone/pause events without heating.
            Each item in `notes`:
              - { "speed": int (4..60), "steps": int (4..255) }
              - or { "pause_ms": int }
        '''
        self._pending_data = io.BytesIO()
        self._paused = False
        self._tx_bytes = 0
        self._tx_chunks = 0
        self._tx_start = time.monotonic()
        self._tx_last_log = self._tx_start
        self._pause_count = 0
        self._pause_seconds = 0.0
        self._last_status_flags = 0
        self._last_status_text = ''
        if self.device is None or not self.device.is_connected:
            if self._last_device is not None:
                self.connect(*self._last_device)
            else:
                self.scan(None, use_result=True)
        if (self.device is None or not self.device.is_connected) and not self.fake:
            error('no-available-devices-found', exception=PrinterError)

        if init:
            self._noise_dir = True
            self.get_device_state()
            self.set_energy(0)
            self.apply_energy()

        debug(f'[MUSIC] Playing chunk of {len(notes)} events (oscillate={oscillate})')
        last_speed = None
        for item in notes:
            pause_ms = int(item.get('pause_ms', 0) or 0)
            if pause_ms > 0:
                if self._pending_data.tell() > 0:
                    self.flush(check_faults=False)
                if not self.fake:
                    self.loop(asyncio.sleep(min(pause_ms, 5000) / 1000.0))
                continue
            spd = max(4, min(60, int(item.get('speed', 12))))
            total_steps = max(4, min(2000, int(item.get('steps', 24))))
            if spd != last_speed:
                self.set_speed(spd)
                last_speed = spd
            while total_steps > 0:
                chunk_steps = min(total_steps, 128 if oscillate else 200)
                if self._noise_dir or not oscillate:
                    self.feed_paper(chunk_steps)
                else:
                    self.retract_paper(chunk_steps)
                if oscillate:
                    self._noise_dir = not self._noise_dir
                total_steps -= chunk_steps

        if self._pending_data.tell() > 0:
            self.flush(check_faults=False)

    def move_paper(self, *, direction='retract', steps=80, speed=12):
        ''' Move paper back inside ('retract') or out ('feed') without heating. '''
        self._pending_data = io.BytesIO()
        self._paused = False
        self._tx_bytes = 0
        self._tx_chunks = 0
        self._tx_start = time.monotonic()
        self._tx_last_log = self._tx_start
        self._pause_count = 0
        self._pause_seconds = 0.0
        self._last_status_flags = 0
        self._last_status_text = ''
        if self.device is None or not self.device.is_connected:
            if self._last_device is not None:
                self.connect(*self._last_device)
            else:
                self.scan(None, use_result=True)
        if (self.device is None or not self.device.is_connected) and not self.fake:
            error('no-available-devices-found', exception=PrinterError)

        steps = max(8, min(512, int(steps)))
        speed = max(4, min(40, int(speed)))
        debug(f'[PAPER] direction={direction} steps={steps} speed={speed}')
        self.set_energy(0)
        self.apply_energy()
        self.set_speed(speed)
        if direction == 'feed':
            self.feed_paper(steps)
        else:
            self.retract_paper(steps)
        self.flush(check_faults=False)

    def _prepare(self):
        debug('[PRINT] _prepare()')
        self.get_device_state()
        self.flush()
        if not self.fake and self.device is not None and self.device.is_connected:
            self.loop(asyncio.sleep(0.15))
            if self._last_status_flags:
                raise PrinterError(f'Printer fault: {self._last_status_text}')
        if self.model.is_new_kind:
            self.start_printing_new()
        else:
            self.start_printing()
        self.set_dpi_as_200()
        if self.speed:    # well, slower makes stable heating
            self.set_speed(self.speed)
        if self.energy is not None:
            self.set_energy(self.energy)
        self.apply_energy()
        self.update_device()
        self.flush()
        self.start_lattice()

    def _finish(self):
        debug('[PRINT] _finish()')
        self.end_lattice()
        self.set_speed(8)
        if self.model.problem_feeding:
            for _ in range(128):
                self.draw_bitmap(bytes(self.model.paper_width // 8))
        else:
            self.feed_paper(128)
        self.get_device_state()
        self.flush()
        if not self.fake and self.device is not None and self.device.is_connected:
            self.loop(asyncio.sleep(0.25))

    def _print_bitmap(self, data: PrinterData):
        paper_width = self.model.paper_width
        row_bytes = paper_width // 8
        flip(data.data, data.width, data.height, self.flip_h, self.flip_v, overwrite=True)
        rows = list(data.read(row_bytes))
        total_rows = len(rows)
        last_ink_row = total_rows
        while last_ink_row > 0 and not any(rows[last_ink_row - 1]):
            last_ink_row -= 1
        trimmed = total_rows - last_ink_row
        if trimmed > 0:
            debug(
                f'[PRINT] Trimmed {trimmed} trailing white rows (~{trimmed / 8.0:.1f}mm), '
                f'printing {last_ink_row}/{total_rows} rows'
            )
        if last_ink_row == 0 and not self.dry_run:
            debug('[PRINT] Image is completely white, skipping print')
            return
        prev_delay = self.write_delay
        if self.speed and self.speed <= 10:
            self.write_delay = min(self.write_delay, 0.005)
        try:
            self._prepare()
            # TODO: consider compression on new devices
            send_rows = rows if self.dry_run else rows[:last_ink_row]
            for chunk in send_rows:
                if self.dry_run:
                    chunk = b'\x00' * len(chunk)
                self.draw_bitmap(chunk)
            if self.dump:
                with open('dump.pbm', 'wb') as dump_pbm:
                    dump_pbm.write(next(data.to_pbm(merge_pages=True)))
            self._finish()
        finally:
            self.write_delay = prev_delay

    def _get_pf2(self, path: str):
        ''' Get file io of a PF2 font in several ways
        '''
        path += '.pf2'
        file = None
        parents = ('', 'pf2/')
        if not path:
            path = 'unifont'
        for parent in parents:
            if os.path.exists(full_path := os.path.join(parent, path)):
                file = open(full_path, 'rb')
                break
        else: # if didn't break
            if os.path.exists('pf2.zip'):
                with zipfile.ZipFile('pf2.zip') as pf2zip:
                    for name in pf2zip.namelist():
                        if name == path:
                            with pf2zip.open(name) as f:
                                file = io.BytesIO(f.read())
                            break
        return file

    def _print_text(self, file: io.BufferedIOBase):
        paper_width = self.model.paper_width
        text_io = io.TextIOWrapper(file, encoding='utf-8')
        if self.text_canvas is None:
            self.text_canvas = TextCanvas(paper_width, wrap=self.wrap,
                    rtl=self.rtl, font_path=self.font_family + '.pf2',
                    font_data_io=self._get_pf2(self.font_family), scale=self.font_scale)
            if self.text_canvas.broken:
                error(i18n('pf2-font-not-found-or-broken-0', self.font_family), exception=PrinterError)
        # with stdin you maybe trying out a typewriter
        # so print a "ruler", indicating max characters in one line
        if file is sys.stdin.buffer:
            pf2 = self.text_canvas.pf2
            info(i18n('font-size-0', pf2.point_size))
            # get character width
            width_stats = {}
            for char in ' imMAa0+':
                width_stats[char] = pf2[char].width
            average = pf2.point_size // 2
            if (width_stats[' '] == width_stats['i'] ==
                    width_stats['m'] == width_stats['M']):
                # monospace
                average = width_stats['A']
            else:
                # variable width, use a rough average
                average = (width_stats['a'] + width_stats['A'] +
                        width_stats['0'] + width_stats['+']) // 4
            # ruler
            info('-------+' * (paper_width // average // 8) +
                    '-' * (paper_width // average % 8))
        self._prepare()
        printer_data = PrinterData(paper_width)
        buffer = io.BytesIO()
        try:
            while line := text_io.readline():
                if '\x00' in line:
                    error('input-is-not-text-file', exception=PrinterError)
                line_count = 0
                for data in self.text_canvas.puttext(line):
                    buffer.write(data)
                    line_count += 1
                flip(buffer, self.text_canvas.width, self.text_canvas.height * line_count,
                        self.flip_h, self.flip_v, overwrite=True)
                while chunk := buffer.read(paper_width // 8):
                    printer_data.write(chunk)
                    if self.dry_run:
                        chunk = b'\x00' * len(chunk)
                    self.draw_bitmap(chunk)
                buffer.seek(0)
                buffer.truncate()
                self.flush()
        except UnicodeDecodeError:
            error('input-is-not-text-file', exception=PrinterError)
        if self.dump:
            with open('dump.pbm', 'wb') as dump_pbm:
                dump_pbm.write(next(printer_data.to_pbm(merge_pages=True)))
        self._finish()

    def unload(self):
        ''' Unload this instance, disconnect device and clean up.
        '''
        if self.device is not None:
            info(i18n('disconnecting-from-printer'))
            try:
                self._stop_all_notify(self.device)
                self.loop(self.device.disconnect())
            except (BleakError, EOFError):
                self.device = None
        if self._traffic_dump is not None:
            self._traffic_dump.close()
        self._loop.close()

# CLI procedure

def fallback_program(*programs):
    'Return first specified program that exists in PATH'
    for i in os.environ['PATH'].split(os.pathsep):
        for j in programs:
            if os.path.isfile(os.path.join(i, j)):
                return j
    return None

_MagickExe = fallback_program('magick', 'magick.exe', 'convert', 'convert.exe')

def magick_text(stdin, image_width, font_size, font_family):
    'Pipe an io to ImageMagick for processing text to image, return output io'
    if _MagickExe is None:
        fatal(i18n("imagemagick-not-found"), code=ExitCodes.MissingDependency)

    read_fd, write_fd = os.pipe()
    subprocess.Popen([_MagickExe, '-background', 'white', '-fill', 'black',
            '-size', f'{image_width}x', '-font', font_family, '-pointsize',
            str(font_size), 'caption:@-', 'pbm:-'],
            stdin=stdin, stdout=io.FileIO(write_fd, 'w'))
    return io.FileIO(read_fd, 'r')

def magick_image(stdin, image_width, dither):
    'Pipe an io to ImageMagick for processing "usual" image to pbm, return output io'
    if _MagickExe is None:
        fatal(i18n("imagemagick-not-found"), code=ExitCodes.MissingDependency)

    read_fd, write_fd = os.pipe()
    subprocess.Popen([_MagickExe, '-', '-fill', 'white', '-opaque', 'transparent',
            '-resize', f'{image_width}x', '-dither', dither, '-monochrome', 'pbm:-'],
            stdin=stdin, stdout=io.FileIO(write_fd, 'w'))
    return io.FileIO(read_fd, 'r')

class HelpFormatterI18n(argparse.HelpFormatter):
    'How dare the author of this thing hardcode strings and a colon?'

    class _Section(argparse.HelpFormatter._Section):    # pylint: disable=protected-access
        'For removing trailing hardcoded colon. Many cultures have their own'

        def format_help(self):
            lines = super().format_help().split('\n')
            if len(lines) > 1 and lines[1].endswith(':'):
                lines[1] = lines[1][:-1] + '\n'
            return '\n'.join(lines)

    def _format_usage(self, usage, actions, groups, prefix=None):
        return super()._format_usage(usage, actions, groups, i18n('usage-'))

class ArgumentParserI18n(argparse.ArgumentParser):
    'For using our i18n instead of gettext'

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs, formatter_class=HelpFormatterI18n, add_help=False)
        del self._positionals
        del self._optionals
        add_group = self.add_argument_group
        self._positionals = add_group(i18n('positional-arguments-'))
        self._optionals = add_group(i18n('options-'))

    def add_argument(self, *args, **kwargs):
        if 'required' not in kwargs and len(args) > 1 and args[1].startswith('-'):
            kwargs['required'] = False
        super().add_argument(*args, **kwargs)

Printer = None

def _main():
    'Main routine for direct command line execution'
    parser = ArgumentParserI18n(
        description='  '.join([
            i18n('print-to-cat-printer'),
            i18n('supported-models-'),
            str((*Models, ))
        ])
    )
    # TODO: group some switches to dedicated help
    parser.add_argument('-h', '--help', action='store_true',
            help=i18n('show-this-help-message'))
    parser.add_argument('file', default='-', metavar='File', type=str,
            help=i18n('path-to-input-file-dash-for-stdin'))
    parser.add_argument('-s', '--scan', metavar='Time[,XY01[,MacAddress]]', default='4', type=str,
            help=i18n('scan-for-a-printer'))
    parser.add_argument('-c', '--convert', metavar='text|image', type=str, default='',
            help=i18n('convert-input-image-with-imagemagick'))
    parser.add_argument('-p', '--image', metavar='flip|fliph|flipv', type=str, default='',
            help=i18n('image-printing-options'))
    parser.add_argument('-t', '--text', metavar='Size[,FontFamily][,pf2][,nowrap][,rtl]', type=str,
            default='', help=i18n('text-printing-mode-with-options'))
    parser.add_argument('-e', '--energy', metavar='0.0-1.0', type=float, default=None,
            help=i18n('control-printer-thermal-strength'))
    parser.add_argument('-q', '--quality', metavar='1-4', type=int, default=3,
            help=i18n('print-quality'))
    parser.add_argument('-d', '--dry', action='store_true',
            help=i18n('dry-run-test-print-process-only'))
    parser.add_argument('-u', '--unknown', action='store_true',
            help=i18n('try-to-print-through-an-unknown-device'))
    parser.add_argument('-0', '--0th', action='store_true',
            help=i18n('no-prompt-for-multiple-devices'))
    parser.add_argument('-f', '--fake', metavar='XY01', type=str, default='',
            help=i18n('virtual-run-on-specified-model'))
    parser.add_argument('-m', '--dump', action='store_true',
            help=i18n('dump-traffic'))
    parser.add_argument('-n', '--nothing', action='store_true',
            help=i18n('do-nothing'))

    if len(sys.argv) < 2 or '-h' in sys.argv or '--help' in sys.argv:
        parser.print_help()
        sys.exit(0)

    args = parser.parse_args()

    printer = PrinterDriver()

    scan_param = args.scan.split(',')
    printer.scan_time = float(scan_param[0])
    identifier = ','.join(scan_param[1:])
    if args.energy is not None:
        printer.energy = int(args.energy * 0xffff)
    elif args.convert == 'text' or args.text:
        printer.energy = 0x6000
    else:
        printer.energy = 0x4000
    if args.quality is not None:
        printer.speed = 4 * (args.quality + 5)

    image_param = args.image.split(',')
    if 'flip' in image_param:
        printer.flip_h = True
        printer.flip_v = True
    elif 'fliph' in image_param:
        printer.flip_h = True
    elif 'flipv' in image_param:
        printer.flip_v = True

    if args.text:
        text_param = args.text.split(',')
        font_size = int(text_param[0]) if len(text_param) > 0 else None
        font_family = text_param[1] if len(text_param) > 1 else None
        printer.wrap = 'nowrap' not in text_param
        printer.rtl = 'rtl' in text_param

    info(i18n('cat-printer'))

    if args.file == '-':
        file = sys.stdin.buffer
    else:
        file = open(args.file, 'rb')

    mode = 'pbm'

    # Connect to printer
    if args.dry:
        info(i18n('dry-run-test-print-process-only'))
        printer.dry_run = True
    if args.fake:
        printer.fake = True
        printer.model = Models[args.fake]
    else:
        info(i18n('scanning-for-devices'))
        devices = printer.scan(identifier, everything=args.unknown)

    printer.dump = args.dump

    if args.nothing:
        global Printer
        Printer = printer
        return
    if not args.fake:
        if len(devices) == 0:
            error(i18n('no-available-devices-found'), exception=PrinterError)
        if len(devices) == 1 or getattr(args, '0th'):
            info(i18n('connecting'))
            printer.connect(devices[0].name, devices[0].address)
        else:
            info(i18n('there-are-multiple-devices-'))
            for i in range(len(devices)):
                d = devices[i]
                n = str(d.name) + "-" + d.address[3:5] + d.address[0:2]
                info('%4i\t%s' % (i, n))
            choice = 0
            try:
                choice = int(input(i18n('choose-which-one-0-', choice)))
            except KeyboardInterrupt:
                raise
            except:
                pass
            info(i18n('connecting'))
            printer.connect(devices[choice].name, devices[choice].address)

    # Prepare image / text
    if args.text:
        info(i18n('text-printing-mode'))
        printer.font_family = font_family or 'font'
        if 'pf2' not in text_param:
            file = magick_text(file, printer.model.paper_width,
                    font_size, font_family)
        else:
            printer.font_scale = font_size
            mode = 'text'
    elif args.convert:
        file = magick_image(file, printer.model.paper_width, (
            'None'
            if args.convert == 'text'
            else 'FloydSteinberg')
        )

    try:
        printer.print(file, mode=mode)
        info(i18n('finished'))
    finally:
        file.close()
        printer.unload()

def main():
    'Run the `_main` routine while catching exceptions'
    try:
        _main()
    except BleakError as e:
        error_message = str(e)
        if (
            'not turned on' in error_message or
            'No powered Bluetooth adapter' in error_message or
            (isinstance(e, BleakDBusError) and
             getattr(e, 'dbus_error') == 'org.bluez.Error.NotReady')
        ):
            fatal(i18n('please-enable-bluetooth'), code=ExitCodes.GeneralError)
        else:
            raise
    except PrinterError as e:
        fatal(e.message_localized, code=ExitCodes.PrinterError)
    except RuntimeError as e:
        if 'no running event loop' in str(e):
            pass    # ignore this
        else:
            raise
    except KeyboardInterrupt:
        fatal(i18n('stopping'), code=ExitCodes.UserInterrupt)

if __name__ == '__main__':
    main()
