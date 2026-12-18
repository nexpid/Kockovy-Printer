`
Cat-Printer: Pure-JS Web Bluetooth Driver (for standalone PWA / Android Chrome)
Implements the 0x51 0x78 Cat-Printer protocol directly over navigator.bluetooth,
with Android 15/16 (Pixel) GATT queue / MTU / reconnect hardening.
`;

'use strict';

class WebBlePrinter {
    static VERSION = 'v11';
    static SERVICE_AE30 = '0000ae30-0000-1000-8000-00805f9b34fb';
    static SERVICE_AF30 = '0000af30-0000-1000-8000-00805f9b34fb';
    static CHAR_TX = '0000ae01-0000-1000-8000-00805f9b34fb';
    static CHAR_RX = '0000ae02-0000-1000-8000-00805f9b34fb';

    static MODEL_PREFIXES = [
        'GB01', 'GB02', 'GB03', 'GT01',
        'MX05', 'MX06', 'MX08', 'MX09', 'MX10', 'MX11',
        'PD01', 'YT01', 'SC03h', 'MXTP'
    ];
    static NEW_KIND_MODELS = new Set(['GB03']);
    static PROBLEM_FEEDING_MODELS = new Set(['MX05', 'MX06', 'MX08', 'MX09', 'MX10']);

    static CRC8_TABLE = new Uint8Array([
        0x00, 0x07, 0x0e, 0x09, 0x1c, 0x1b, 0x12, 0x15, 0x38, 0x3f, 0x36, 0x31,
        0x24, 0x23, 0x2a, 0x2d, 0x70, 0x77, 0x7e, 0x79, 0x6c, 0x6b, 0x62, 0x65,
        0x48, 0x4f, 0x46, 0x41, 0x54, 0x53, 0x5a, 0x5d, 0xe0, 0xe7, 0xee, 0xe9,
        0xfc, 0xfb, 0xf2, 0xf5, 0xd8, 0xdf, 0xd6, 0xd1, 0xc4, 0xc3, 0xca, 0xcd,
        0x90, 0x97, 0x9e, 0x99, 0x8c, 0x8b, 0x82, 0x85, 0xa8, 0xaf, 0xa6, 0xa1,
        0xb4, 0xb3, 0xba, 0xbd, 0xc7, 0xc0, 0xc9, 0xce, 0xdb, 0xdc, 0xd5, 0xd2,
        0xff, 0xf8, 0xf1, 0xf6, 0xe3, 0xe4, 0xed, 0xea, 0xb7, 0xb0, 0xb9, 0xbe,
        0xab, 0xac, 0xa5, 0xa2, 0x8f, 0x88, 0x81, 0x86, 0x93, 0x94, 0x9d, 0x9a,
        0x27, 0x20, 0x29, 0x2e, 0x3b, 0x3c, 0x35, 0x32, 0x1f, 0x18, 0x11, 0x16,
        0x03, 0x04, 0x0d, 0x0a, 0x57, 0x50, 0x59, 0x5e, 0x4b, 0x4c, 0x45, 0x42,
        0x6f, 0x68, 0x61, 0x66, 0x73, 0x74, 0x7d, 0x7a, 0x89, 0x8e, 0x87, 0x80,
        0x95, 0x92, 0x9b, 0x9c, 0xb1, 0xb6, 0xbf, 0xb8, 0xad, 0xaa, 0xa3, 0xa4,
        0xf9, 0xfe, 0xf7, 0xf0, 0xe5, 0xe2, 0xeb, 0xec, 0xc1, 0xc6, 0xcf, 0xc8,
        0xdd, 0xda, 0xd3, 0xd4, 0x69, 0x6e, 0x67, 0x60, 0x75, 0x72, 0x7b, 0x7c,
        0x51, 0x56, 0x5f, 0x58, 0x4d, 0x4a, 0x43, 0x44, 0x19, 0x1e, 0x17, 0x10,
        0x05, 0x02, 0x0b, 0x0c, 0x21, 0x26, 0x2f, 0x28, 0x3d, 0x3a, 0x33, 0x34,
        0x4e, 0x49, 0x40, 0x47, 0x52, 0x55, 0x5c, 0x5b, 0x76, 0x71, 0x78, 0x7f,
        0x6a, 0x6d, 0x64, 0x63, 0x3e, 0x39, 0x30, 0x37, 0x22, 0x25, 0x2c, 0x2b,
        0x06, 0x01, 0x08, 0x0f, 0x1a, 0x1d, 0x14, 0x13, 0xae, 0xa9, 0xa0, 0xa7,
        0xb2, 0xb5, 0xbc, 0xbb, 0x96, 0x91, 0x98, 0x9f, 0x8a, 0x8d, 0x84, 0x83,
        0xde, 0xd9, 0xd0, 0xd7, 0xc2, 0xc5, 0xcc, 0xcb, 0xe6, 0xe1, 0xe8, 0xef,
        0xfa, 0xfd, 0xf4, 0xf3
    ]);

    static hasNativeAndroidBle() {
        return typeof window !== 'undefined' && Boolean(window.AndroidBle);
    }

    static isSupported() {
        return WebBlePrinter.hasNativeAndroidBle() || (typeof navigator !== 'undefined' && Boolean(navigator.bluetooth));
    }

    static isAndroidBrowser() {
        return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');
    }

    static bytesToBase64(bytes) {
        let bin = '';
        const step = 0x8000;
        for (let i = 0; i < bytes.length; i += step) {
            const slice = bytes.subarray(i, i + step);
            bin += String.fromCharCode.apply(null, slice);
        }
        return btoa(bin);
    }

    static hexToBytes(hex) {
        const clean = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
        const out = new Uint8Array(clean.length >> 1);
        for (let i = 0; i < out.length; i++) {
            out[i] = parseInt(clean.substr(i * 2, 2), 16);
        }
        return out;
    }

    static crc8(data) {
        let crc = 0;
        const tbl = WebBlePrinter.CRC8_TABLE;
        for (let i = 0; i < data.length; i++) {
            crc = tbl[(crc ^ data[i]) & 0xff];
        }
        return crc & 0xff;
    }

    static reverseBits(b) {
        b = ((b & 0b10101010) >> 1) | ((b & 0b01010101) << 1);
        b = ((b & 0b11001100) >> 2) | ((b & 0b00110011) << 2);
        return ((b & 0b11110000) >> 4) | ((b & 0b00001111) << 4);
    }

    static makeCommand(cmdByte, payload) {
        const len = payload.length;
        const out = new Uint8Array(6 + len + 2);
        out[0] = 0x51;
        out[1] = 0x78;
        out[2] = cmdByte & 0xff;
        out[3] = 0x00;
        out[4] = len & 0xff;
        out[5] = (len >> 8) & 0xff;
        out.set(payload, 6);
        out[6 + len] = WebBlePrinter.crc8(payload);
        out[7 + len] = 0xff;
        return out;
    }

    static resolveModel(deviceName) {
        const name = deviceName || '';
        let matched = '';
        for (const prefix of WebBlePrinter.MODEL_PREFIXES) {
            if (name.startsWith(prefix) && prefix.length > matched.length) {
                matched = prefix;
            }
        }
        return {
            name: matched || '_ZZ00',
            paperWidth: 384,
            isNewKind: WebBlePrinter.NEW_KIND_MODELS.has(matched),
            problemFeeding: WebBlePrinter.PROBLEM_FEEDING_MODELS.has(matched)
        };
    }

    static sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    static withTimeout(promise, ms, label) {
        let timer = null;
        return Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`BLE timeout (${label}, ${ms}ms)`)), ms);
            })
        ]).finally(() => {
            if (timer !== null) clearTimeout(timer);
        });
    }

    constructor() {
        this.isNativeAndroid = WebBlePrinter.hasNativeAndroidBle();
        this._nativeConnected = false;
        this._nativeName = '';
        this._nativeAddress = '';
        this._nativeReqSeq = 1;
        this._nativePending = new Map();
        this.device = null;
        this.server = null;
        this.txChar = null;
        this.rxChar = null;
        this.model = WebBlePrinter.resolveModel('');
        // Default safeMode=true on Android (skips ae02 notify which can stall/133 on Android 15-18;
        // native APK still negotiates full 180B/8ms MTU speed).
        this.safeMode = WebBlePrinter.isAndroidBrowser();
        this.mtu = this.safeMode ? 120 : 180;
        this.writeDelayMs = this.safeMode ? 12 : 8;
        this._paused = false;
        this._lastStatusFlags = 0;
        this._lastStatusText = '';
        this._noiseDir = true;
        this._pending = [];
        this._pendingBytes = 0;
        this._onDisconnectCallback = null;
        this._onLogCallback = null;
        this.logs = [];
        this._boundNotify = (event) => this._handleNotify(event);
        this._boundDisconnect = () => this._handleDisconnected();
        if (this.isNativeAndroid) {
            this._installNativeBridge();
        }
        this.log(`WebBlePrinter ${WebBlePrinter.VERSION} ready (nativeApk=${this.isNativeAndroid}, android=${WebBlePrinter.isAndroidBrowser()})`);
    }

    _installNativeBridge() {
        window.__androidBleResolve = (reqId, jsonStr) => {
            const entry = this._nativePending.get(reqId);
            if (!entry) return;
            this._nativePending.delete(reqId);
            try {
                entry.resolve(jsonStr ? JSON.parse(jsonStr) : {});
            } catch (_) {
                entry.resolve(jsonStr);
            }
        };
        window.__androidBleReject = (reqId, msg) => {
            const entry = this._nativePending.get(reqId);
            if (!entry) return;
            this._nativePending.delete(reqId);
            const err = new Error(msg || 'Native BLE error');
            if (msg === 'USER_CANCELLED') err.name = 'NotFoundError';
            entry.reject(err);
        };
        window.__androidBleNotify = (hex) => {
            this._handleNotifyBytes(WebBlePrinter.hexToBytes(hex));
        };
        window.__androidBleLog = (msg) => {
            this.log(`[APK] ${msg}`);
        };
        window.__androidBleDisconnected = () => {
            this._nativeConnected = false;
            this._handleDisconnected();
        };
    }

    _callNative(method, ...args) {
        return new Promise((resolve, reject) => {
            const reqId = this._nativeReqSeq++;
            this._nativePending.set(reqId, { resolve, reject });
            try {
                window.AndroidBle[method](reqId, ...args);
            } catch (err) {
                this._nativePending.delete(reqId);
                reject(err);
            }
        });
    }

    get isConnected() {
        if (this.isNativeAndroid) return Boolean(this._nativeConnected);
        return Boolean(this.device && this.device.gatt && this.device.gatt.connected && this.txChar);
    }

    get deviceLabel() {
        if (this.isNativeAndroid) {
            return this._nativeName || this._nativeAddress || 'BLE Printer';
        }
        if (!this.device) return '';
        return this.device.name || this.device.id || 'BLE Printer';
    }

    setSafeMode(enabled) {
        this.safeMode = Boolean(enabled);
        this._applyMtuDefaults();
        this.log(`Safe BLE mode=${this.safeMode} (mtu=${this.mtu}, delay=${this.writeDelayMs}ms)`);
    }

    _applyMtuDefaults() {
        const nativeMax = (
            (this.server && typeof this.server.maxWriteWithoutResponseSize === 'number' && this.server.maxWriteWithoutResponseSize) ||
            (this.txChar && typeof this.txChar.maxWriteWithoutResponseSize === 'number' && this.txChar.maxWriteWithoutResponseSize) ||
            0
        );
        if (this.safeMode) {
            this.mtu = nativeMax >= 20 ? Math.min(120, nativeMax) : 120;
            this.writeDelayMs = this.mtu <= 20 ? 4 : 12;
            return;
        }
        if (nativeMax >= 20) {
            this.mtu = Math.min(180, nativeMax);
        } else {
            this.mtu = 180;
        }
        this.writeDelayMs = this.mtu <= 20 ? 4 : 8;
    }

    onDisconnect(cb) {
        this._onDisconnectCallback = cb;
    }

    onLog(cb) {
        this._onLogCallback = cb;
    }

    log(msg) {
        const now = new Date();
        const ts = now.toTimeString().slice(0, 8) + '.' + String(now.getMilliseconds()).padStart(3, '0');
        const line = `[${ts}] ${msg}`;
        this.logs.push(line);
        if (this.logs.length > 100) this.logs.shift();
        try { console.log('[WebBLE]', line); } catch (_) {}
        if (this._onLogCallback) this._onLogCallback(line, this.logs);
    }

    _handleDisconnected() {
        this.log(`Disconnected: ${this.deviceLabel}`);
        this._paused = false;
        this.txChar = null;
        this.rxChar = null;
        this.server = null;
        if (this._onDisconnectCallback) this._onDisconnectCallback();
    }

    _handleNotify(event) {
        const dv = event.target?.value;
        if (!dv) return;
        const raw = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
        this._handleNotifyBytes(raw);
    }

    _handleNotifyBytes(raw) {
        if (!raw || !raw.length) return;
        const hex = Array.from(raw, (b) => b.toString(16).padStart(2, '0')).join('');
        this.log(`RX ae02 (${raw.length}B): ${hex}`);
        let idx = 0;
        while (idx + 8 <= raw.length) {
            let pos = -1;
            for (let i = idx; i + 1 < raw.length; i++) {
                if (raw[i] === 0x51 && raw[i + 1] === 0x78) {
                    pos = i;
                    break;
                }
            }
            if (pos === -1 || pos + 6 > raw.length) break;
            const cmd = raw[pos + 2];
            const dir = raw[pos + 3];
            const payloadLen = raw[pos + 4] | (raw[pos + 5] << 8);
            const frameEnd = pos + 6 + payloadLen + 2;
            if (frameEnd > raw.length) break;
            const payload = raw.subarray(pos + 6, pos + 6 + payloadLen);

            if (cmd === 0xae && dir === 0x01 && payloadLen >= 1) {
                this._paused = payload[0] !== 0x00;
                this.log(`FLOW ${this._paused ? 'PAUSE' : 'RESUME'}`);
            } else if (cmd === 0xa3 && dir === 0x01 && payloadLen >= 1) {
                const flags = payload[0];
                const bits = [];
                if (flags & 0x01) bits.push('NO_PAPER');
                if (flags & 0x02) bits.push('COVER_OPEN');
                if (flags & 0x04) bits.push('OVERHEAT');
                if (flags & 0x08) bits.push('LOW_BATTERY');
                this._lastStatusFlags = flags;
                this._lastStatusText = bits.length ? bits.join(',') : 'OK';
                this.log(`STATUS ${this._lastStatusText} (0x${flags.toString(16)})`);
            }
            idx = frameEnd;
        }
    }

    async requestAndConnect(acceptAll = false) {
        if (!WebBlePrinter.isSupported()) {
            throw new Error('Web Bluetooth is not supported in this browser. Use Chrome/Edge/Brave over HTTPS.');
        }
        if (this.isNativeAndroid) {
            this.log(`native requestAndConnect(acceptAll=${acceptAll})...`);
            const res = await this._callNative('requestAndConnect', Boolean(acceptAll), Boolean(this.safeMode));
            this._nativeName = res.name || 'BLE Printer';
            this._nativeAddress = res.address || '';
            this._nativeConnected = true;
            this.model = WebBlePrinter.resolveModel(this._nativeName);
            this._paused = false;
            this._lastStatusFlags = 0;
            this._lastStatusText = '';
            if (typeof res.mtu === 'number' && res.mtu >= 20) {
                this.mtu = Math.min(180, res.mtu);
            } else {
                this._applyMtuDefaults();
            }
            this.writeDelayMs = this.mtu <= 20 ? 4 : 8;
            this.log(`Connected (APK)! ver=${WebBlePrinter.VERSION} model=${this.model.name} mtu=${this.mtu} delay=${this.writeDelayMs}ms`);
            return { name: this._nativeName, address: this._nativeAddress };
        }
        const optionalServices = [WebBlePrinter.SERVICE_AE30, WebBlePrinter.SERVICE_AF30];
        let options;
        if (acceptAll) {
            options = { acceptAllDevices: true, optionalServices };
        } else {
            const filters = [
                { services: [WebBlePrinter.SERVICE_AF30] },
                { services: [WebBlePrinter.SERVICE_AE30] },
                ...WebBlePrinter.MODEL_PREFIXES.map((namePrefix) => ({ namePrefix }))
            ];
            options = { filters, optionalServices };
        }

        this.log(`requestDevice(acceptAll=${acceptAll})...`);
        const device = await navigator.bluetooth.requestDevice(options);
        await this.connectDevice(device);
        return {
            name: device.name || 'BLE Printer',
            address: device.id
        };
    }

    async connectDevice(device, { skipNotify = false } = {}) {
        if (this.device && this.device !== device) {
            await this.disconnect();
        }
        this.device = device;
        this.model = WebBlePrinter.resolveModel(device.name);
        device.removeEventListener('gattserverdisconnected', this._boundDisconnect);
        device.addEventListener('gattserverdisconnected', this._boundDisconnect);

        // If Android/Pixel kept a stale GATT link open across refresh, force-reset it first
        if (device.gatt && device.gatt.connected) {
            this.log('Resetting existing GATT connection...');
            try { device.gatt.disconnect(); } catch (_) {}
            await WebBlePrinter.sleep(250);
        }

        this.log(`Connecting to ${device.name || device.id}...`);
        this.server = await WebBlePrinter.withTimeout(device.gatt.connect(), 10000, 'gatt.connect');
        // Android 15-18 settling delay before service discovery
        await WebBlePrinter.sleep(200);

        let service = null;
        try {
            service = await WebBlePrinter.withTimeout(
                this.server.getPrimaryService(WebBlePrinter.SERVICE_AE30), 6000, 'service ae30'
            );
        } catch (_) {
            service = await WebBlePrinter.withTimeout(
                this.server.getPrimaryService(WebBlePrinter.SERVICE_AF30), 6000, 'service af30'
            );
        }

        this.txChar = await WebBlePrinter.withTimeout(
            service.getCharacteristic(WebBlePrinter.CHAR_TX), 5000, 'char ae01'
        );
        const txProps = this.txChar.properties || {};
        this.log(`ae01 props: write=${Boolean(txProps.write)} writeNoResp=${Boolean(txProps.writeWithoutResponse)}`);

        // On Pixel / Android 15-18 Chrome, startNotifications() (CCCD 0x2902 writeDescriptor)
        // can hang forever; Promise.race does NOT cancel the in-flight Android GATT op, which
        // permanently blocks every subsequent write on ae01. Skip it in safeMode, and if it
        // ever times out in normal mode, reset GATT and reconnect cleanly without notifications.
        this.rxChar = null;
        if (this.safeMode || skipNotify) {
            this.log(`ae02 notify skipped (${this.safeMode ? 'safeMode' : 'fallback'})`);
        } else {
            try {
                const ch = await WebBlePrinter.withTimeout(
                    service.getCharacteristic(WebBlePrinter.CHAR_RX), 4000, 'char ae02'
                );
                ch.removeEventListener('characteristicvaluechanged', this._boundNotify);
                ch.addEventListener('characteristicvaluechanged', this._boundNotify);
                await WebBlePrinter.withTimeout(ch.startNotifications(), 2500, 'startNotifications ae02');
                this.rxChar = ch;
                this.log('Subscribed to ae02 notify');
            } catch (err) {
                const msg = String(err?.message || err);
                this.log(`ae02 notify failed: ${msg}`);
                if (msg.includes('BLE timeout')) {
                    this.log('Resetting GATT to clear stuck startNotifications and reconnecting without notify...');
                    this.disconnectSync();
                    await WebBlePrinter.sleep(300);
                    return await this.connectDevice(device, { skipNotify: true });
                }
            }
        }

        this._paused = false;
        this._lastStatusFlags = 0;
        this._lastStatusText = '';
        this._applyMtuDefaults();
        this.log(`Connected! ver=${WebBlePrinter.VERSION} model=${this.model.name} mtu=${this.mtu} delay=${this.writeDelayMs}ms safe=${this.safeMode}`);
    }

    async ensureConnected(acceptAll = false) {
        if (this.isConnected) return true;
        if (this.isNativeAndroid) {
            if (this._nativeAddress) {
                try {
                    const res = await this._callNative('reconnect', this._nativeAddress, Boolean(this.safeMode));
                    this._nativeName = res.name || this._nativeName || 'BLE Printer';
                    this._nativeConnected = true;
                    this.model = WebBlePrinter.resolveModel(this._nativeName);
                    if (typeof res.mtu === 'number' && res.mtu >= 20) {
                        this.mtu = Math.min(180, res.mtu);
                    }
                    return true;
                } catch (err) {
                    this.log(`Native reconnect failed: ${err?.message || err}`);
                }
            }
            await this.requestAndConnect(acceptAll);
            return this.isConnected;
        }
        if (this.device) {
            try {
                await this.connectDevice(this.device);
                return true;
            } catch (err) {
                this.log(`Reconnect failed: ${err?.message || err}`);
            }
        }
        await this.requestAndConnect(acceptAll);
        return this.isConnected;
    }

    disconnectSync() {
        if (this.isNativeAndroid) {
            this._nativeConnected = false;
            this._paused = false;
            try { window.AndroidBle.disconnect(); } catch (_) {}
            return;
        }
        try {
            if (this.device && this.device.gatt && this.device.gatt.connected) {
                this.device.gatt.disconnect();
            }
        } catch (_) {}
        this.txChar = null;
        this.rxChar = null;
        this.server = null;
        this._paused = false;
    }

    async disconnect() {
        this.log('Disconnecting...');
        if (this.rxChar) {
            try {
                this.rxChar.removeEventListener('characteristicvaluechanged', this._boundNotify);
                await WebBlePrinter.withTimeout(this.rxChar.stopNotifications(), 1000, 'stopNotifications');
            } catch (_) {}
        }
        this.rxChar = null;
        this.disconnectSync();
    }

    _queue(bytes) {
        this._pending.push(bytes);
        this._pendingBytes += bytes.length;
    }

    _drainPending() {
        const merged = new Uint8Array(this._pendingBytes);
        let offset = 0;
        for (const arr of this._pending) {
            merged.set(arr, offset);
            offset += arr.length;
        }
        this._pending = [];
        this._pendingBytes = 0;
        return merged;
    }

    async _writeChunk(chunk) {
        if (!this.txChar || !this.isConnected) {
            throw new Error('Printer disconnected');
        }
        // Always pass an exact tightly-sized ArrayBuffer copy (some Android Chrome builds misbehave on subarray views)
        const payload = new Uint8Array(chunk);
        const props = this.txChar.properties || {};
        let op;
        if (props.writeWithoutResponse !== false && typeof this.txChar.writeValueWithoutResponse === 'function') {
            op = this.txChar.writeValueWithoutResponse(payload);
        } else if (typeof this.txChar.writeValueWithResponse === 'function') {
            op = this.txChar.writeValueWithResponse(payload);
        } else {
            op = this.txChar.writeValue(payload);
        }
        try {
            await WebBlePrinter.withTimeout(op, 4000, `write ${payload.length}B`);
        } catch (err) {
            if (String(err?.message || '').includes('BLE timeout')) {
                this.log(`Write timed out (${payload.length}B), resetting GATT connection`);
                this.disconnectSync();
            }
            throw err;
        }
    }

    async flush(checkFaults = true) {
        const data = this._drainPending();
        if (!data.length) return;
        if (this.isNativeAndroid) {
            if (!this.isConnected) throw new Error('Printer disconnected during transfer');
            const b64 = WebBlePrinter.bytesToBase64(data);
            const res = await this._callNative('writeData', b64, this.mtu, this.writeDelayMs, Boolean(checkFaults));
            if (res && typeof res.mtu === 'number' && res.mtu >= 20) {
                this.mtu = Math.min(180, res.mtu);
            }
            this.log(`TX ${data.length}B in ${res?.chunks ?? '?'} chunks (native mtu=${this.mtu})`);
            return;
        }
        let offset = 0;
        let chunks = 0;
        while (offset < data.length) {
            if (!this.isConnected) throw new Error('Printer disconnected during transfer');
            if (checkFaults && this._lastStatusFlags) {
                throw new Error(`Printer fault: ${this._lastStatusText}`);
            }

            let pauseStart = null;
            while (this._paused) {
                if (!this.isConnected) throw new Error('Printer disconnected while paused');
                if (pauseStart === null) pauseStart = Date.now();
                if (Date.now() - pauseStart > 15000) {
                    this._paused = false;
                    this.log('Flow-control pause timeout (15s), forcing resume');
                    break;
                }
                await WebBlePrinter.sleep(50);
            }

            const end = Math.min(data.length, offset + this.mtu);
            const chunk = data.subarray(offset, end);
            try {
                await this._writeChunk(chunk);
                offset = end;
                chunks++;
            } catch (err) {
                const msg = String(err?.message || err);
                // Retry once on transient Android "GATT operation already in progress"
                if (/in progress/i.test(msg)) {
                    this.log('GATT busy, backing off 60ms...');
                    await WebBlePrinter.sleep(60);
                    continue;
                }
                // Step down MTU if larger packet rejected (not on timeout/disconnect)
                if (!/timeout|disconnected/i.test(msg)) {
                    if (this.mtu > 100) {
                        this.mtu = 100;
                        this.log('Stepped down MTU to 100B');
                        continue;
                    } else if (this.mtu > 60) {
                        this.mtu = 60;
                        this.writeDelayMs = 8;
                        this.log('Stepped down MTU to 60B');
                        continue;
                    } else if (this.mtu > 20) {
                        this.mtu = 20;
                        this.writeDelayMs = 4;
                        this.log('Stepped down MTU to 20B (delay=4ms)');
                        continue;
                    }
                }
                throw err;
            }
            if (this.writeDelayMs > 0) {
                await WebBlePrinter.sleep(this.writeDelayMs);
            }
        }
        this.log(`TX ${data.length}B in ${chunks} chunks (mtu=${this.mtu})`);
    }

    async _send(bytes, checkFaults = true) {
        this._queue(bytes);
        if (this._pendingBytes >= this.mtu * 12) {
            await this.flush(checkFaults);
        }
    }

    // --- Protocol command helpers ---
    _cmdGetState() { return WebBlePrinter.makeCommand(0xa3, new Uint8Array([0x00])); }
    _cmdStartPrinting() { return new Uint8Array([0x51, 0x78, 0xa3, 0x00, 0x01, 0x00, 0x00, 0x00, 0xff]); }
    _cmdStartPrintingNew() { return new Uint8Array([0x12, 0x51, 0x78, 0xa3, 0x00, 0x01, 0x00, 0x00, 0x00, 0xff]); }
    _cmdApplyEnergy(isText = true) { return WebBlePrinter.makeCommand(0xbe, new Uint8Array([isText ? 0x01 : 0x00])); }
    _cmdUpdateDevice() { return WebBlePrinter.makeCommand(0xa9, new Uint8Array([0x00])); }
    _cmdSetDpi200() { return WebBlePrinter.makeCommand(0xa4, new Uint8Array([50])); }
    _cmdStartLattice() {
        return WebBlePrinter.makeCommand(0xa6, new Uint8Array([
            0xaa, 0x55, 0x17, 0x38, 0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c
        ]));
    }
    _cmdEndLattice() {
        return WebBlePrinter.makeCommand(0xa6, new Uint8Array([
            0xaa, 0x55, 0x17, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x17
        ]));
    }
    _cmdSetSpeed(val) {
        return WebBlePrinter.makeCommand(0xbd, new Uint8Array([Math.max(4, Math.min(255, val | 0))]));
    }
    _cmdSetEnergy(amount) {
        const clamped = Math.max(0, Math.min(0xffff, amount | 0));
        return WebBlePrinter.makeCommand(0xaf, new Uint8Array([clamped & 0xff, (clamped >> 8) & 0xff]));
    }
    _cmdFeedPaper(pixels) {
        const clamped = Math.max(0, Math.min(0xffff, pixels | 0));
        return WebBlePrinter.makeCommand(0xa1, new Uint8Array([clamped & 0xff, (clamped >> 8) & 0xff]));
    }
    _cmdRetractPaper(pixels) {
        const clamped = Math.max(0, Math.min(0xffff, pixels | 0));
        return WebBlePrinter.makeCommand(0xa0, new Uint8Array([clamped & 0xff, (clamped >> 8) & 0xff]));
    }
    _cmdDrawBitmap(row) {
        const rev = new Uint8Array(row.length);
        for (let i = 0; i < row.length; i++) rev[i] = WebBlePrinter.reverseBits(row[i]);
        return WebBlePrinter.makeCommand(0xa2, rev);
    }

    async printBitmap(rawPbmBytes, width, height, opts = {}) {
        const rowBytes = width >> 3;
        const flipH = Boolean(opts.flipH || opts.flip);
        const flipV = Boolean(opts.flipV || opts.flip);
        const dryRun = Boolean(opts.dryRun);
        const energy = Math.round((opts.energy ?? 64) * 0x100);
        const speed = Math.round(opts.quality ?? 20);
        const textMode = Boolean(opts.textMode);

        let rows = new Array(height);
        for (let r = 0; r < height; r++) {
            const srcRow = rawPbmBytes.subarray(r * rowBytes, (r + 1) * rowBytes);
            if (flipH) {
                const flipped = new Uint8Array(rowBytes);
                for (let c = 0; c < rowBytes; c++) {
                    flipped[rowBytes - 1 - c] = WebBlePrinter.reverseBits(srcRow[c]);
                }
                rows[r] = flipped;
            } else {
                rows[r] = srcRow;
            }
        }
        if (flipV) rows.reverse();

        let lastInk = rows.length;
        while (lastInk > 0) {
            const row = rows[lastInk - 1];
            let hasInk = false;
            for (let i = 0; i < row.length; i++) {
                if (row[i] !== 0) { hasInk = true; break; }
            }
            if (hasInk) break;
            lastInk--;
        }
        if (lastInk === 0 && !dryRun) return;
        const sendRows = dryRun ? rows : rows.slice(0, lastInk);

        this._pending = [];
        this._pendingBytes = 0;
        this._paused = false;
        this._lastStatusFlags = 0;
        this._lastStatusText = '';

        const prevDelay = this.writeDelayMs;
        if (speed && speed <= 10) {
            this.writeDelayMs = Math.min(this.writeDelayMs, 4);
        }
        try {
            this.log(`printBitmap ${width}x${sendRows.length}/${height} mode=${textMode ? 'text' : 'image'} energy=0x${energy.toString(16)} speed=${speed} delay=${this.writeDelayMs}ms`);
            if (this.rxChar) {
                this._queue(this._cmdGetState());
                await this.flush(true);
                await WebBlePrinter.sleep(150);
                if (this._lastStatusFlags) {
                    throw new Error(`Printer fault: ${this._lastStatusText}`);
                }
            }

            this._queue(this.model.isNewKind ? this._cmdStartPrintingNew() : this._cmdStartPrinting());
            this._queue(this._cmdSetDpi200());
            if (speed) this._queue(this._cmdSetSpeed(speed));
            this._queue(this._cmdSetEnergy(energy));
            this._queue(this._cmdApplyEnergy(textMode));
            this._queue(this._cmdUpdateDevice());
            await this.flush(true);

            this._queue(this._cmdStartLattice());
            const blankRow = new Uint8Array(rowBytes);
            for (let i = 0; i < sendRows.length; i++) {
                await this._send(this._cmdDrawBitmap(dryRun ? blankRow : sendRows[i]), true);
            }

            this._queue(this._cmdEndLattice());
            this._queue(this._cmdSetSpeed(8));
            if (this.model.problemFeeding) {
                for (let i = 0; i < 128; i++) {
                    await this._send(this._cmdDrawBitmap(blankRow), true);
                }
            } else {
                this._queue(this._cmdFeedPaper(128));
            }
            this._queue(this._cmdGetState());
            await this.flush(true);
            await WebBlePrinter.sleep(200);
        } finally {
            this.writeDelayMs = prevDelay;
        }
    }

    async playNoise({ pattern = 'buzz', speed = 8, steps = 48, oscillate = true } = {}) {
        this._pending = [];
        this._pendingBytes = 0;
        this._paused = false;
        this._lastStatusFlags = 0;

        speed = Math.max(4, Math.min(60, speed | 0));
        steps = Math.max(8, Math.min(256, steps | 0));

        const move = (spd, st, forward) => {
            this._queue(this._cmdSetSpeed(Math.max(4, Math.min(60, spd | 0))));
            const clampedSt = Math.max(4, Math.min(256, st | 0));
            this._queue((forward || !oscillate) ? this._cmdFeedPaper(clampedSt) : this._cmdRetractPaper(clampedSt));
        };

        this._queue(this._cmdGetState());
        this._queue(this._cmdSetEnergy(0));
        this._queue(this._cmdApplyEnergy());

        if (pattern === 'calibrate') {
            const scale = [40, 30, 22, 16, 12, 9, 7, 5];
            scale.forEach((spd, idx) => move(spd, Math.max(24, Math.min(96, Math.round(1200 / spd))), idx % 2 === 0));
        } else if (pattern === 'siren') {
            const sweep = [6, 8, 11, 15, 20, 26, 20, 15, 11, 8];
            sweep.forEach((spd, idx) => move(spd, Math.max(16, steps >> 1), idx % 2 === 0));
        } else if (pattern === 'rattle') {
            const shortSteps = Math.max(8, Math.min(24, steps >> 1));
            for (let i = 0; i < 10; i++) move(speed, shortSteps, i % 2 === 0);
        } else if (pattern === 'melody') {
            const notes = [
                [24, 24], [18, 24], [14, 24], [10, 32],
                [14, 24], [10, 24], [7, 40], [12, 28]
            ];
            notes.forEach(([spd, st], idx) => move(spd, st, idx % 2 === 0));
        } else {
            for (let i = 0; i < 4; i++) move(speed, steps, i % 2 === 0);
        }

        this._queue(this._cmdGetState());
        await this.flush(false);
        await WebBlePrinter.sleep(150);
    }

    async playSequence(notes, { oscillate = true, init = false } = {}) {
        this._pending = [];
        this._pendingBytes = 0;
        this._paused = false;

        if (init) {
            this._noiseDir = true;
            this._queue(this._cmdGetState());
            this._queue(this._cmdSetEnergy(0));
            this._queue(this._cmdApplyEnergy());
        }

        let lastSpeed = null;
        for (const item of notes) {
            const pauseMs = parseInt(item.pause_ms || 0, 10) || 0;
            if (pauseMs > 0) {
                if (this._pendingBytes > 0) await this.flush(false);
                await WebBlePrinter.sleep(Math.min(5000, pauseMs));
                continue;
            }
            const spd = Math.max(4, Math.min(60, parseInt(item.speed || 12, 10) || 12));
            let totalSteps = Math.max(4, Math.min(2000, parseInt(item.steps || 24, 10) || 24));
            if (spd !== lastSpeed) {
                this._queue(this._cmdSetSpeed(spd));
                lastSpeed = spd;
            }
            while (totalSteps > 0) {
                const chunkSteps = Math.min(totalSteps, oscillate ? 128 : 200);
                this._queue((this._noiseDir || !oscillate) ? this._cmdFeedPaper(chunkSteps) : this._cmdRetractPaper(chunkSteps));
                if (oscillate) this._noiseDir = !this._noiseDir;
                totalSteps -= chunkSteps;
                if (this._pendingBytes >= this.mtu * 12) {
                    await this.flush(false);
                }
            }
        }
        if (this._pendingBytes > 0) {
            await this.flush(false);
        }
    }

    async movePaper({ direction = 'retract', steps = 80, speed = 12 } = {}) {
        this._pending = [];
        this._pendingBytes = 0;
        this._paused = false;

        steps = Math.max(8, Math.min(512, steps | 0));
        speed = Math.max(4, Math.min(40, speed | 0));
        this.log(`movePaper ${direction} steps=${steps} speed=${speed}`);
        // Send each short control frame cleanly so 20B safeMode never splits a 9-10B command across packets
        const cmds = [
            this._cmdSetEnergy(0),
            this._cmdApplyEnergy(),
            this._cmdSetSpeed(speed),
            direction === 'feed' ? this._cmdFeedPaper(steps) : this._cmdRetractPaper(steps)
        ];
        if (this.mtu < 40) {
            for (const c of cmds) {
                this._queue(c);
                await this.flush(false);
            }
        } else {
            for (const c of cmds) this._queue(c);
            await this.flush(false);
        }
    }

    async runDiagnostics() {
        this.log(`=== BLE DIAGNOSTICS (${WebBlePrinter.VERSION}) ===`);
        if (this.isNativeAndroid) {
            if (!this.isConnected) {
                await this.ensureConnected(false);
            }
            await this._callNative('runDiagnostics');
            this.log('=== NATIVE DIAGNOSTICS DONE ===');
            return;
        }
        if (!this.isConnected) {
            await this.ensureConnected(false);
        }
        // 1. Dump all characteristics & properties on ae30
        try {
            const svc = await this.server.getPrimaryService(WebBlePrinter.SERVICE_AE30);
            const chars = await svc.getCharacteristics();
            this.log(`ae30 chars (${chars.length}):`);
            for (const ch of chars) {
                const p = ch.properties || {};
                const flags = [
                    p.read && 'R',
                    p.write && 'W',
                    p.writeWithoutResponse && 'WNR',
                    p.notify && 'N',
                    p.indicate && 'I'
                ].filter(Boolean).join(',');
                const maxW = typeof ch.maxWriteWithoutResponseSize === 'number' ? ` maxWNR=${ch.maxWriteWithoutResponseSize}` : '';
                this.log(`  ${ch.uuid.slice(4, 8)}: [${flags}]${maxW}`);
            }
        } catch (err) {
            this.log(`char dump err: ${err?.name || ''} ${err?.message || err}`);
        }

        // 2. Test writeValueWithoutResponse #1 and (if hung) concurrent #2
        const t1 = performance.now();
        const p1 = this.txChar.writeValueWithoutResponse(new Uint8Array(this._cmdSetEnergy(0)));
        p1.then(
            () => this.log(`T1 writeNoResp #1 RESOLVED in ${Math.round(performance.now() - t1)}ms`),
            (e) => this.log(`T1 writeNoResp #1 REJECTED in ${Math.round(performance.now() - t1)}ms: ${e?.name || ''} ${e?.message || e}`)
        );
        const r1 = await Promise.race([
            p1.then(() => 'ok', () => 'err'),
            WebBlePrinter.sleep(900).then(() => 'pending')
        ]);
        if (r1 === 'pending') {
            this.log('T1 writeNoResp #1 STILL PENDING after 900ms -> firing #2 (feed 32) without awaiting #1...');
            const t2 = performance.now();
            try {
                const p2 = this.txChar.writeValueWithoutResponse(new Uint8Array(this._cmdFeedPaper(32)));
                p2.then(
                    () => this.log(`T2 writeNoResp #2 RESOLVED in ${Math.round(performance.now() - t2)}ms`),
                    (e) => this.log(`T2 writeNoResp #2 REJECTED in ${Math.round(performance.now() - t2)}ms: ${e?.name || ''} ${e?.message || e}`)
                );
                const r2 = await Promise.race([
                    p2.then(() => 'ok', () => 'err'),
                    WebBlePrinter.sleep(900).then(() => 'pending')
                ]);
                if (r2 === 'pending') this.log('T2 writeNoResp #2 ALSO PENDING after 900ms');
            } catch (e) {
                this.log(`T2 sync throw: ${e?.name || ''} ${e?.message || e}`);
            }
        } else if (r1 === 'ok') {
            this.log('T1 succeeded! Testing #2 sequential writeNoResp (feed 32)...');
            const t2 = performance.now();
            try {
                await WebBlePrinter.withTimeout(
                    this.txChar.writeValueWithoutResponse(new Uint8Array(this._cmdFeedPaper(32))),
                    1500, 'T2 seq'
                );
                this.log(`T2 sequential RESOLVED in ${Math.round(performance.now() - t2)}ms`);
            } catch (e) {
                this.log(`T2 sequential FAILED: ${e?.name || ''} ${e?.message || e}`);
            }
        }

        // 3. Fresh reconnect & test legacy writeValue()
        this.log('Reconnecting for T3 legacy writeValue()...');
        this.disconnectSync();
        await WebBlePrinter.sleep(400);
        await this.connectDevice(this.device, { skipNotify: true });
        if (typeof this.txChar.writeValue === 'function') {
            const t3 = performance.now();
            const p3 = this.txChar.writeValue(new Uint8Array(this._cmdFeedPaper(32)));
            p3.then(
                () => this.log(`T3 legacy writeValue RESOLVED in ${Math.round(performance.now() - t3)}ms`),
                (e) => this.log(`T3 legacy writeValue REJECTED in ${Math.round(performance.now() - t3)}ms: ${e?.name || ''} ${e?.message || e}`)
            );
            const r3 = await Promise.race([
                p3.then(() => 'ok', () => 'err'),
                WebBlePrinter.sleep(1000).then(() => 'pending')
            ]);
            if (r3 === 'pending') this.log('T3 legacy writeValue STILL PENDING after 1000ms');
        } else {
            this.log('T3 legacy writeValue not available');
        }

        this.disconnectSync();
        this.log('=== DIAGNOSTICS DONE (watch if paper moved during T2 / T3!) ===');
    }
}
