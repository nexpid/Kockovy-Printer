package xyz.nexpid.catprinter

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ArrayAdapter
import android.widget.FrameLayout
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var bleManager: BlePrinterManager

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingPermissionAction: (() -> Unit)? = null
    private var pendingPermissionReject: ((String) -> Unit)? = null
    private var pendingBtEnableAction: (() -> Unit)? = null
    private var pendingBtEnableReject: ((String) -> Unit)? = null
    private var activePickerDialog: AlertDialog? = null

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = filePathCallback
        filePathCallback = null
        if (cb == null) return@registerForActivityResult
        if (result.resultCode == Activity.RESULT_OK) {
            val data = result.data
            val uris = mutableListOf<Uri>()
            val clip = data?.clipData
            if (clip != null) {
                for (i in 0 until clip.itemCount) {
                    clip.getItemAt(i)?.uri?.let { uris.add(it) }
                }
            } else {
                data?.data?.let { uris.add(it) }
            }
            cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
        } else {
            cb.onReceiveValue(null)
        }
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val onOk = pendingPermissionAction
        val onErr = pendingPermissionReject
        pendingPermissionAction = null
        pendingPermissionReject = null
        if (grants.values.all { it }) {
            onOk?.invoke()
        } else {
            onErr?.invoke("Bluetooth permission denied")
        }
    }

    private val enableBtLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        val onOk = pendingBtEnableAction
        val onErr = pendingBtEnableReject
        pendingBtEnableAction = null
        pendingBtEnableReject = null
        if (bleManager.isBluetoothEnabled()) {
            onOk?.invoke()
        } else {
            onErr?.invoke("Bluetooth is turned off")
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        bleManager = BlePrinterManager(
            context = this,
            onLog = { msg -> evalJs("window.__androidBleLog && window.__androidBleLog(${JSONObject.quote(msg)})") },
            onNotifyHex = { hex -> evalJs("window.__androidBleNotify && window.__androidBleNotify(${JSONObject.quote(hex)})") },
            onDisconnected = { evalJs("window.__androidBleDisconnected && window.__androidBleDisconnected()") }
        )

        WebView.setWebContentsDebuggingEnabled(true)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val initialDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val initialBg = if (initialDark) Color.parseColor("#121214") else Color.parseColor("#f6f6f7")

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(initialBg)
            overScrollMode = View.OVER_SCROLL_NEVER
            isHorizontalScrollBarEnabled = false
            isVerticalScrollBarEnabled = false
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.cacheMode = WebSettings.LOAD_DEFAULT

            addJavascriptInterface(AndroidBleBridge(), "AndroidBle")

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    return assetLoader.shouldInterceptRequest(request.url)
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView,
                    callback: ValueCallback<Array<Uri>>,
                    params: FileChooserParams
                ): Boolean {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = callback
                    val accept = params.acceptTypes?.filter { it.isNotBlank() } ?: emptyList()
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = if (accept.size == 1 && accept[0].startsWith("image/")) {
                            "image/*"
                        } else {
                            "*/*"
                        }
                    }
                    return try {
                        fileChooserLauncher.launch(intent)
                        true
                    } catch (_: Exception) {
                        filePathCallback = null
                        false
                    }
                }
            }
        }

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(initialBg)
            addView(webView)
        }
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { v, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            v.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            WindowInsetsCompat.CONSUMED
        }

        setContentView(rootContainer)
        applySystemBarTheme(initialDark)
        webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
    }

    private fun applySystemBarTheme(isDark: Boolean) {
        val bg = if (isDark) Color.parseColor("#121214") else Color.parseColor("#f6f6f7")
        rootContainer.setBackgroundColor(bg)
        webView.setBackgroundColor(bg)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
    }

    override fun onDestroy() {
        activePickerDialog?.dismiss()
        activePickerDialog = null
        bleManager.shutdown()
        super.onDestroy()
    }

    private fun evalJs(script: String) {
        runOnUiThread {
            if (!isDestroyed) {
                webView.evaluateJavascript(script, null)
            }
        }
    }

    private fun resolveReq(reqId: Int, json: JSONObject = JSONObject()) {
        evalJs("window.__androidBleResolve && window.__androidBleResolve($reqId, ${JSONObject.quote(json.toString())})")
    }

    private fun rejectReq(reqId: Int, message: String) {
        evalJs("window.__androidBleReject && window.__androidBleReject($reqId, ${JSONObject.quote(message)})")
    }

    private fun requiredBlePermissions(): Array<String> {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
        }
    }

    private fun ensureBleReady(onReady: () -> Unit, onError: (String) -> Unit) {
        runOnUiThread {
            val missing = requiredBlePermissions().filter {
                ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
            }
            if (missing.isNotEmpty()) {
                pendingPermissionAction = { ensureBleReady(onReady, onError) }
                pendingPermissionReject = onError
                permissionLauncher.launch(missing.toTypedArray())
                return@runOnUiThread
            }
            if (!bleManager.isBluetoothEnabled()) {
                pendingBtEnableAction = onReady
                pendingBtEnableReject = onError
                try {
                    enableBtLauncher.launch(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE))
                } catch (e: Exception) {
                    pendingBtEnableAction = null
                    pendingBtEnableReject = null
                    onError("Enable Bluetooth first: ${e.message}")
                }
                return@runOnUiThread
            }
            onReady()
        }
    }

    private fun showDevicePickerAndConnect(reqId: Int, acceptAll: Boolean, skipNotify: Boolean) {
        runOnUiThread {
            activePickerDialog?.dismiss()
            val devices = mutableListOf<ScannedPrinter>()
            val labels = mutableListOf<String>()
            val listAdapter = ArrayAdapter(this, android.R.layout.simple_list_item_1, labels)
            var resolved = false

            val dialog = AlertDialog.Builder(this)
                .setTitle(if (acceptAll) "Vyber BLE zařízení…" else "Hledám tiskárnu…")
                .setAdapter(listAdapter) { d, which ->
                    val chosen = devices.getOrNull(which) ?: return@setAdapter
                    resolved = true
                    bleManager.stopScan()
                    d.dismiss()
                    bleManager.connectAsync(
                        device = chosen.device,
                        skipNotify = skipNotify,
                        onSuccess = { res ->
                            resolveReq(
                                reqId,
                                JSONObject()
                                    .put("name", res.name)
                                    .put("address", res.address)
                                    .put("mtu", res.mtu)
                            )
                        },
                        onError = { err -> rejectReq(reqId, err) }
                    )
                }
                .setNegativeButton(android.R.string.cancel) { d, _ ->
                    if (!resolved) {
                        resolved = true
                        bleManager.stopScan()
                        rejectReq(reqId, "USER_CANCELLED")
                    }
                    d.dismiss()
                }
                .setOnCancelListener {
                    if (!resolved) {
                        resolved = true
                        bleManager.stopScan()
                        rejectReq(reqId, "USER_CANCELLED")
                    }
                }
                .create()

            activePickerDialog = dialog
            dialog.show()

            bleManager.startScan(
                acceptAll = acceptAll,
                onFound = { printer ->
                    runOnUiThread {
                        if (resolved || !dialog.isShowing) return@runOnUiThread
                        val existingIdx = devices.indexOfFirst { it.address == printer.address }
                        val label = "${printer.name}\n${printer.address}  (${printer.rssi} dBm)"
                        if (existingIdx >= 0) {
                            devices[existingIdx] = printer
                            labels[existingIdx] = label
                        } else {
                            devices.add(printer)
                            labels.add(label)
                        }
                        listAdapter.notifyDataSetChanged()
                    }
                },
                onError = { err ->
                    runOnUiThread {
                        if (!resolved) {
                            resolved = true
                            dialog.dismiss()
                            rejectReq(reqId, err)
                        }
                    }
                }
            )
        }
    }

    private inner class AndroidBleBridge {
        @JavascriptInterface
        fun requestAndConnect(reqId: Int, acceptAll: Boolean, skipNotify: Boolean) {
            ensureBleReady(
                onReady = { showDevicePickerAndConnect(reqId, acceptAll, skipNotify) },
                onError = { err -> rejectReq(reqId, err) }
            )
        }

        @JavascriptInterface
        fun reconnect(reqId: Int, address: String, skipNotify: Boolean) {
            ensureBleReady(
                onReady = {
                    bleManager.connectByAddressAsync(
                        address = address,
                        skipNotify = skipNotify,
                        onSuccess = { res ->
                            resolveReq(
                                reqId,
                                JSONObject()
                                    .put("name", res.name)
                                    .put("address", res.address)
                                    .put("mtu", res.mtu)
                            )
                        },
                        onError = { err -> rejectReq(reqId, err) }
                    )
                },
                onError = { err -> rejectReq(reqId, err) }
            )
        }

        @JavascriptInterface
        fun disconnect() {
            bleManager.disconnect()
        }

        @JavascriptInterface
        fun writeData(reqId: Int, base64Data: String, mtu: Int, delayMs: Int, checkFaults: Boolean) {
            val bytes = try {
                Base64.decode(base64Data, Base64.DEFAULT)
            } catch (e: Exception) {
                rejectReq(reqId, "Base64 decode error: ${e.message}")
                return
            }
            bleManager.writeDataAsync(
                data = bytes,
                requestedMtu = mtu,
                delayMs = delayMs,
                checkFaults = checkFaults,
                onSuccess = { res ->
                    resolveReq(
                        reqId,
                        JSONObject()
                            .put("bytes", res.bytes)
                            .put("chunks", res.chunks)
                            .put("mtu", res.mtu)
                    )
                },
                onError = { err -> rejectReq(reqId, err) }
            )
        }

        @JavascriptInterface
        fun runDiagnostics(reqId: Int) {
            bleManager.runDiagnosticsAsync(
                onDone = { resolveReq(reqId, JSONObject().put("ok", true)) },
                onError = { err -> rejectReq(reqId, err) }
            )
        }

        @JavascriptInterface
        fun setSystemBarTheme(isDark: Boolean) {
            runOnUiThread {
                if (!isDestroyed) applySystemBarTheme(isDark)
            }
        }
    }
}
