package xyz.nexpid.catprinter

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Build
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

data class ScannedPrinter(
    val name: String,
    val address: String,
    val rssi: Int,
    val device: BluetoothDevice
)

data class ConnectResult(
    val name: String,
    val address: String,
    val mtu: Int
)

data class WriteResult(
    val bytes: Int,
    val chunks: Int,
    val mtu: Int
)

@SuppressLint("MissingPermission")
class BlePrinterManager(
    private val context: Context,
    private val onLog: (String) -> Unit,
    private val onNotifyHex: (String) -> Unit,
    private val onDisconnected: () -> Unit
) {
    companion object {
        val SERVICE_AE30: UUID = UUID.fromString("0000ae30-0000-1000-8000-00805f9b34fb")
        val SERVICE_AF30: UUID = UUID.fromString("0000af30-0000-1000-8000-00805f9b34fb")
        val CHAR_TX: UUID = UUID.fromString("0000ae01-0000-1000-8000-00805f9b34fb")
        val CHAR_RX: UUID = UUID.fromString("0000ae02-0000-1000-8000-00805f9b34fb")
        val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

        val MODEL_PREFIXES = listOf(
            "GB01", "GB02", "GB03", "GT01",
            "MX05", "MX06", "MX08", "MX09", "MX10", "MX11",
            "PD01", "YT01", "SC03h", "MXTP"
        )
    }

    private val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
    val adapter: BluetoothAdapter? get() = btManager.adapter

    private val ioExecutor = Executors.newSingleThreadExecutor()

    @Volatile private var gatt: BluetoothGatt? = null
    @Volatile private var txChar: BluetoothGattCharacteristic? = null
    @Volatile private var rxChar: BluetoothGattCharacteristic? = null
    @Volatile private var connected = false
    @Volatile private var negotiatedMtu = 23
    @Volatile private var paused = false
    @Volatile private var lastStatusFlags = 0
    @Volatile private var lastStatusText = ""
    @Volatile private var writeCallbacksWork: Boolean? = null

    private val connectLatchRef = AtomicReference<CountDownLatch?>(null)
    private val connectStatus = AtomicInteger(-1)
    private val servicesLatchRef = AtomicReference<CountDownLatch?>(null)
    private val servicesStatus = AtomicInteger(-1)
    private val mtuLatchRef = AtomicReference<CountDownLatch?>(null)
    private val descLatchRef = AtomicReference<CountDownLatch?>(null)
    private val writeLatchRef = AtomicReference<CountDownLatch?>(null)
    private val writeStatus = AtomicInteger(BluetoothGatt.GATT_SUCCESS)

    private var activeScanCallback: ScanCallback? = null
    private val scanning = AtomicBoolean(false)

    fun isBluetoothEnabled(): Boolean = adapter?.isEnabled == true

    fun startScan(acceptAll: Boolean, onFound: (ScannedPrinter) -> Unit, onError: (String) -> Unit) {
        stopScan()
        val btAdapter = adapter
        if (btAdapter == null || !btAdapter.isEnabled) {
            onError("Bluetooth is turned off")
            return
        }
        val scanner: BluetoothLeScanner = btAdapter.bluetoothLeScanner ?: run {
            onError("BLE scanner unavailable")
            return
        }
        val seen = LinkedHashMap<String, ScannedPrinter>()
        val cb = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                val dev = result.device ?: return
                val devName = result.scanRecord?.deviceName ?: dev.name ?: ""
                val uuids = result.scanRecord?.serviceUuids?.map { it.uuid } ?: emptyList()
                val matchesService = uuids.any { it == SERVICE_AE30 || it == SERVICE_AF30 }
                val matchesPrefix = MODEL_PREFIXES.any { devName.startsWith(it, ignoreCase = false) }
                if (!acceptAll && !matchesService && !matchesPrefix) return
                if (acceptAll && devName.isBlank() && !matchesService) return

                val label = devName.ifBlank { dev.address }
                val item = ScannedPrinter(label, dev.address, result.rssi, dev)
                val existing = seen[dev.address]
                if (existing == null || existing.name != item.name) {
                    seen[dev.address] = item
                    onFound(item)
                }
            }

            override fun onScanFailed(errorCode: Int) {
                scanning.set(false)
                onError("BLE scan failed (code=$errorCode)")
            }
        }
        activeScanCallback = cb
        scanning.set(true)
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()
        try {
            scanner.startScan(null, settings, cb)
            onLog("BLE scan started (acceptAll=$acceptAll)")
        } catch (e: Exception) {
            scanning.set(false)
            activeScanCallback = null
            onError("Scan start failed: ${e.message}")
        }
    }

    fun stopScan() {
        if (!scanning.compareAndSet(true, false)) return
        val cb = activeScanCallback ?: return
        activeScanCallback = null
        try {
            adapter?.bluetoothLeScanner?.stopScan(cb)
        } catch (_: Exception) {}
    }

    fun connectByAddressAsync(
        address: String,
        skipNotify: Boolean,
        onSuccess: (ConnectResult) -> Unit,
        onError: (String) -> Unit
    ) {
        val dev = try {
            adapter?.getRemoteDevice(address)
        } catch (e: Exception) {
            onError("Invalid BLE address: $address")
            return
        }
        if (dev == null) {
            onError("Bluetooth adapter unavailable")
            return
        }
        connectAsync(dev, skipNotify, onSuccess, onError)
    }

    fun connectAsync(
        device: BluetoothDevice,
        skipNotify: Boolean,
        onSuccess: (ConnectResult) -> Unit,
        onError: (String) -> Unit
    ) {
        ioExecutor.execute {
            try {
                val res = connectBlocking(device, skipNotify)
                onSuccess(res)
            } catch (e: Exception) {
                onError(e.message ?: e.toString())
            }
        }
    }

    private fun connectBlocking(device: BluetoothDevice, skipNotify: Boolean, attempt: Int = 1): ConnectResult {
        stopScan()
        closeGattInternal(notifyJs = false)
        // Brief settling pause after stopping BLE scan avoids transient Android GATT status=133
        Thread.sleep(if (attempt == 1) 200 else 450)

        val devName = device.name ?: device.address
        onLog("Connecting (TRANSPORT_LE, try #$attempt) to $devName (${device.address})...")

        paused = false
        lastStatusFlags = 0
        lastStatusText = ""
        negotiatedMtu = 23
        writeCallbacksWork = null

        val cLatch = CountDownLatch(1)
        connectStatus.set(-1)
        connectLatchRef.set(cLatch)

        val newGatt = device.connectGatt(context, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
            ?: throw IllegalStateException("connectGatt returned null")
        gatt = newGatt

        if (!cLatch.await(10, TimeUnit.SECONDS)) {
            closeGattInternal(notifyJs = false)
            throw IllegalStateException("GATT connect timeout (10s)")
        }
        if (!connected || connectStatus.get() != BluetoothGatt.GATT_SUCCESS) {
            val st = connectStatus.get()
            closeGattInternal(notifyJs = false)
            if (st == 133 && attempt < 2) {
                onLog("Transient GATT status=133, retrying once...")
                return connectBlocking(device, skipNotify, attempt + 1)
            }
            throw IllegalStateException("GATT connect failed (status=$st)")
        }

        // Negotiate higher ATT MTU (best-effort; 1.2s cap so we never hang)
        val mLatch = CountDownLatch(1)
        mtuLatchRef.set(mLatch)
        if (newGatt.requestMtu(247)) {
            if (!mLatch.await(1200, TimeUnit.MILLISECONDS)) {
                onLog("requestMtu(247) no callback within 1.2s, keeping mtu=$negotiatedMtu")
            }
        }
        mtuLatchRef.set(null)

        // Small settling delay before service discovery
        Thread.sleep(150)

        val sLatch = CountDownLatch(1)
        servicesStatus.set(-1)
        servicesLatchRef.set(sLatch)
        if (!newGatt.discoverServices()) {
            closeGattInternal(notifyJs = false)
            throw IllegalStateException("discoverServices() returned false")
        }
        if (!sLatch.await(8, TimeUnit.SECONDS) || servicesStatus.get() != BluetoothGatt.GATT_SUCCESS) {
            val st = servicesStatus.get()
            closeGattInternal(notifyJs = false)
            throw IllegalStateException("Service discovery failed (status=$st)")
        }
        servicesLatchRef.set(null)

        val service = newGatt.getService(SERVICE_AE30) ?: newGatt.getService(SERVICE_AF30)
            ?: run {
                closeGattInternal(notifyJs = false)
                throw IllegalStateException("Printer service ae30/af30 not found")
            }

        val tx = service.getCharacteristic(CHAR_TX) ?: run {
            closeGattInternal(notifyJs = false)
            throw IllegalStateException("TX characteristic ae01 not found")
        }
        txChar = tx

        val props = tx.properties
        val hasWnr = (props and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0
        val hasWrite = (props and BluetoothGattCharacteristic.PROPERTY_WRITE) != 0
        onLog("ae01 props: write=$hasWrite writeNoResp=$hasWnr mtu=$negotiatedMtu")

        rxChar = service.getCharacteristic(CHAR_RX)
        if (rxChar != null && !skipNotify) {
            subscribeRxBestEffort(newGatt, rxChar!!)
        } else if (rxChar != null) {
            onLog("ae02 notify skipped (safeMode)")
        }

        val effectivePayloadMtu = (negotiatedMtu - 3).coerceIn(20, 180)
        onLog("Connected native GATT! payloadMtu=$effectivePayloadMtu")
        return ConnectResult(devName, device.address, effectivePayloadMtu)
    }

    private fun subscribeRxBestEffort(g: BluetoothGatt, rx: BluetoothGattCharacteristic) {
        try {
            g.setCharacteristicNotification(rx, true)
            val cccd = rx.getDescriptor(CCCD_UUID)
            if (cccd == null) {
                onLog("ae02 has no CCCD descriptor")
                return
            }
            val dLatch = CountDownLatch(1)
            descLatchRef.set(dLatch)
            val initiated = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val rc = g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
                onLog("ae02 writeDescriptor(CCCD) rc=$rc")
                rc == BluetoothStatusCodes.SUCCESS
            } else {
                @Suppress("DEPRECATION")
                cccd.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                @Suppress("DEPRECATION")
                g.writeDescriptor(cccd)
            }
            if (initiated) {
                if (dLatch.await(1500, TimeUnit.MILLISECONDS)) {
                    onLog("Subscribed to ae02 notify")
                } else {
                    onLog("ae02 CCCD callback timeout (1.5s) - continuing anyway")
                }
            }
            descLatchRef.set(null)
        } catch (e: Exception) {
            descLatchRef.set(null)
            onLog("ae02 notify error: ${e.message}")
        }
    }

    fun writeDataAsync(
        data: ByteArray,
        requestedMtu: Int,
        delayMs: Int,
        checkFaults: Boolean,
        onSuccess: (WriteResult) -> Unit,
        onError: (String) -> Unit
    ) {
        ioExecutor.execute {
            try {
                val res = writeDataBlocking(data, requestedMtu, delayMs, checkFaults)
                onSuccess(res)
            } catch (e: Exception) {
                onError(e.message ?: e.toString())
            }
        }
    }

    private fun writeDataBlocking(
        data: ByteArray,
        requestedMtu: Int,
        delayMs: Int,
        checkFaults: Boolean
    ): WriteResult {
        val g = gatt ?: throw IllegalStateException("Printer disconnected")
        val tx = txChar ?: throw IllegalStateException("Printer disconnected")
        if (!connected) throw IllegalStateException("Printer disconnected")

        var chunkSize = requestedMtu.coerceIn(20, (negotiatedMtu - 3).coerceAtLeast(20).coerceAtMost(180))
        var offset = 0
        var chunks = 0

        while (offset < data.size) {
            if (!connected) throw IllegalStateException("Printer disconnected during transfer")
            if (checkFaults && lastStatusFlags != 0) {
                throw IllegalStateException("Printer fault: $lastStatusText")
            }

            // Respect printer 0xae PAUSE/RESUME flow control
            var pauseStart = 0L
            while (paused) {
                if (!connected) throw IllegalStateException("Printer disconnected while paused")
                if (pauseStart == 0L) pauseStart = System.currentTimeMillis()
                if (System.currentTimeMillis() - pauseStart > 15_000L) {
                    paused = false
                    onLog("Flow-control pause timeout (15s), forcing resume")
                    break
                }
                Thread.sleep(40)
            }

            val end = minOf(data.size, offset + chunkSize)
            val slice = data.copyOfRange(offset, end)
            val rc = sendSingleChunk(g, tx, slice)

            if (rc == BluetoothStatusCodes.SUCCESS) {
                offset = end
                chunks++
                val effectiveDelay = if (writeCallbacksWork == false) maxOf(delayMs, 8) else delayMs
                if (effectiveDelay > 0) Thread.sleep(effectiveDelay.toLong())
            } else if (rc == 201) { // ERROR_GATT_WRITE_REQUEST_BUSY
                Thread.sleep(25)
            } else if (chunkSize > 20) {
                chunkSize = if (chunkSize > 60) 60 else 20
                onLog("Write rc=$rc -> stepping chunk down to ${chunkSize}B")
                Thread.sleep(20)
            } else {
                throw IllegalStateException("Native BLE write failed (rc=$rc)")
            }
        }

        return WriteResult(data.size, chunks, chunkSize)
    }

    private fun sendSingleChunk(
        g: BluetoothGatt,
        tx: BluetoothGattCharacteristic,
        payload: ByteArray
    ): Int {
        val useCallbackWait = writeCallbacksWork != false
        val wLatch = if (useCallbackWait) CountDownLatch(1) else null
        if (wLatch != null) {
            writeStatus.set(BluetoothGatt.GATT_SUCCESS)
            writeLatchRef.set(wLatch)
        }

        val rc: Int = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            g.writeCharacteristic(tx, payload, BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE)
        } else {
            @Suppress("DEPRECATION")
            tx.writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
            @Suppress("DEPRECATION")
            tx.value = payload
            @Suppress("DEPRECATION")
            if (g.writeCharacteristic(tx)) BluetoothStatusCodes.SUCCESS else 201
        }

        if (rc != BluetoothStatusCodes.SUCCESS) {
            writeLatchRef.set(null)
            return rc
        }

        if (wLatch != null) {
            val done = wLatch.await(150, TimeUnit.MILLISECONDS)
            writeLatchRef.set(null)
            if (done) {
                if (writeCallbacksWork == null) {
                    writeCallbacksWork = true
                    onLog("onCharacteristicWrite callback active (fast native mode)")
                }
            } else {
                if (writeCallbacksWork == null) {
                    writeCallbacksWork = false
                    onLog("No onCharacteristicWrite callback within 150ms -> using paced native WNR mode")
                }
            }
        }
        return BluetoothStatusCodes.SUCCESS
    }

    fun runDiagnosticsAsync(onDone: () -> Unit, onError: (String) -> Unit) {
        ioExecutor.execute {
            try {
                val g = gatt ?: throw IllegalStateException("Not connected")
                val tx = txChar ?: throw IllegalStateException("TX char missing")
                val svc = g.getService(SERVICE_AE30) ?: g.getService(SERVICE_AF30)
                onLog("Native diag: sdk=${Build.VERSION.SDK_INT} mtu=$negotiatedMtu cbWorks=$writeCallbacksWork")
                svc?.characteristics?.forEach { ch ->
                    val p = ch.properties
                    val flags = buildList {
                        if ((p and BluetoothGattCharacteristic.PROPERTY_READ) != 0) add("R")
                        if ((p and BluetoothGattCharacteristic.PROPERTY_WRITE) != 0) add("W")
                        if ((p and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0) add("WNR")
                        if ((p and BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0) add("N")
                        if ((p and BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0) add("I")
                    }.joinToString(",")
                    onLog("  ${ch.uuid.toString().substring(4, 8)}: [$flags]")
                }

                // Test 2 consecutive native writes: setEnergy(0) + feedPaper(32)
                val cmd1 = byteArrayOf(0x51, 0x78, 0xaf.toByte(), 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0xff.toByte())
                val cmd2 = byteArrayOf(0x51, 0x78, 0xa1.toByte(), 0x00, 0x02, 0x00, 0x20, 0x00, 0x5c, 0xff.toByte())
                val t0 = System.currentTimeMillis()
                val rc1 = sendSingleChunk(g, tx, cmd1)
                val dt1 = System.currentTimeMillis() - t0
                onLog("Native T1 (setEnergy 0) rc=$rc1 dt=${dt1}ms cbWorks=$writeCallbacksWork")
                Thread.sleep(15)
                val t1 = System.currentTimeMillis()
                val rc2 = sendSingleChunk(g, tx, cmd2)
                val dt2 = System.currentTimeMillis() - t1
                onLog("Native T2 (feed 32) rc=$rc2 dt=${dt2}ms cbWorks=$writeCallbacksWork")
                onDone()
            } catch (e: Exception) {
                onError(e.message ?: e.toString())
            }
        }
    }

    fun disconnect() {
        ioExecutor.execute {
            closeGattInternal(notifyJs = true)
        }
    }

    fun shutdown() {
        stopScan()
        closeGattInternal(notifyJs = false)
        ioExecutor.shutdownNow()
    }

    private fun closeGattInternal(notifyJs: Boolean) {
        val wasConnected = connected
        connected = false
        paused = false
        txChar = null
        rxChar = null
        val old = gatt
        gatt = null
        if (old != null) {
            try { old.disconnect() } catch (_: Exception) {}
            try { old.close() } catch (_: Exception) {}
        }
        connectLatchRef.getAndSet(null)?.countDown()
        servicesLatchRef.getAndSet(null)?.countDown()
        mtuLatchRef.getAndSet(null)?.countDown()
        descLatchRef.getAndSet(null)?.countDown()
        writeLatchRef.getAndSet(null)?.countDown()
        if (notifyJs && wasConnected) {
            onDisconnected()
        }
    }

    private fun handleRxBytes(raw: ByteArray) {
        if (raw.isEmpty()) return
        val hex = raw.joinToString("") { "%02x".format(it) }
        var idx = 0
        while (idx + 8 <= raw.size) {
            var pos = -1
            for (i in idx until raw.size - 1) {
                if (raw[i] == 0x51.toByte() && raw[i + 1] == 0x78.toByte()) {
                    pos = i
                    break
                }
            }
            if (pos == -1 || pos + 6 > raw.size) break
            val cmd = raw[pos + 2].toInt() and 0xff
            val dir = raw[pos + 3].toInt() and 0xff
            val len = (raw[pos + 4].toInt() and 0xff) or ((raw[pos + 5].toInt() and 0xff) shl 8)
            val frameEnd = pos + 6 + len + 2
            if (frameEnd > raw.size) break
            if (cmd == 0xae && dir == 0x01 && len >= 1) {
                paused = raw[pos + 6].toInt() != 0
            } else if (cmd == 0xa3 && dir == 0x01 && len >= 1) {
                val flags = raw[pos + 6].toInt() and 0xff
                val bits = buildList {
                    if ((flags and 0x01) != 0) add("NO_PAPER")
                    if ((flags and 0x02) != 0) add("COVER_OPEN")
                    if ((flags and 0x04) != 0) add("OVERHEAT")
                    if ((flags and 0x08) != 0) add("LOW_BATTERY")
                }
                lastStatusFlags = flags
                lastStatusText = if (bits.isEmpty()) "OK" else bits.joinToString(",")
            }
            idx = frameEnd
        }
        onNotifyHex(hex)
    }

    private val gattCallback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                connected = true
                connectStatus.set(status)
                connectLatchRef.getAndSet(null)?.countDown()
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                val wasConnected = connected
                connected = false
                paused = false
                connectStatus.set(status)
                connectLatchRef.getAndSet(null)?.countDown()
                servicesLatchRef.getAndSet(null)?.countDown()
                mtuLatchRef.getAndSet(null)?.countDown()
                descLatchRef.getAndSet(null)?.countDown()
                writeLatchRef.getAndSet(null)?.countDown()
                if (g === gatt) {
                    txChar = null
                    rxChar = null
                    gatt = null
                    try { g.close() } catch (_: Exception) {}
                    if (wasConnected) {
                        onLog("GATT disconnected (status=$status)")
                        onDisconnected()
                    }
                }
            }
        }

        override fun onMtuChanged(g: BluetoothGatt, mtu: Int, status: Int) {
            if (status == BluetoothGatt.GATT_SUCCESS && mtu >= 23) {
                negotiatedMtu = mtu
                onLog("MTU negotiated: $mtu (payload=${mtu - 3}B)")
            } else {
                onLog("MTU change status=$status mtu=$mtu")
            }
            mtuLatchRef.getAndSet(null)?.countDown()
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            servicesStatus.set(status)
            servicesLatchRef.getAndSet(null)?.countDown()
        }

        override fun onDescriptorWrite(g: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
            descLatchRef.getAndSet(null)?.countDown()
        }

        override fun onCharacteristicWrite(
            g: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            status: Int
        ) {
            writeStatus.set(status)
            writeLatchRef.getAndSet(null)?.countDown()
        }

        override fun onCharacteristicChanged(
            g: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray
        ) {
            handleRxBytes(value)
        }

        @Deprecated("Deprecated in API 33")
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(
            g: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic
        ) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                characteristic.value?.let { handleRxBytes(it) }
            }
        }
    }
}
