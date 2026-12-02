package com.gueni.noti

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewAssetLoader
import com.google.android.gms.auth.GoogleAuthUtil
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.Scope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import org.json.JSONObject
import java.io.File

/**
 * Hosts the Noti web app (bundled in assets/web) in a WebView and gives it native powers:
 * Google Drive sign-in through Google Play services (no keys in the app), saving and sharing
 * files, the file picker and the microphone.
 */
class MainActivity : ComponentActivity() {

    private lateinit var web: WebView
    private val assetLoader by lazy {
        WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()
    }

    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingPermission: PermissionRequest? = null
    private var pendingAuthCallback: String? = null

    private lateinit var pickFiles: ActivityResultLauncher<Intent>
    private lateinit var askMic: ActivityResultLauncher<String>
    private lateinit var consent: ActivityResultLauncher<IntentSenderRequest>

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
            val data = r.data
            val uris: Array<Uri>? = when {
                r.resultCode != RESULT_OK || data == null -> null
                data.clipData != null -> Array(data.clipData!!.itemCount) { data.clipData!!.getItemAt(it).uri }
                data.data != null -> arrayOf(data.data!!)
                else -> null
            }
            fileCallback?.onReceiveValue(uris)
            fileCallback = null
        }
        askMic = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
            val p = pendingPermission ?: return@registerForActivityResult
            if (ok) p.grant(p.resources) else p.deny()
            pendingPermission = null
        }
        consent = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { r ->
            val cb = pendingAuthCallback ?: return@registerForActivityResult
            pendingAuthCallback = null
            try {
                val res = Identity.getAuthorizationClient(this).getAuthorizationResultFromIntent(r.data)
                deliverToken(cb, res.accessToken, null)
            } catch (e: Exception) {
                deliverToken(cb, null, explain(e))
            }
        }

        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web = WebView(this)
        web.setBackgroundColor(0xFFF6F7F9.toInt())
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            setSupportZoom(false)
            builtInZoomControls = false
            textZoom = 100
        }
        web.overScrollMode = View.OVER_SCROLL_NEVER
        web.addJavascriptInterface(Bridge(), "NotiAndroid")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assetLoader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.host == "appassets.androidplatform.net") return false
                // Links such as "Open Noti folder in Google Drive" open outside the app.
                startActivity(Intent(Intent.ACTION_VIEW, u))
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                val types = params.acceptTypes.filter { it.isNotBlank() }.ifEmpty { listOf("*/*") }
                val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (types.size == 1) types[0] else "*/*"
                    if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                }
                return try {
                    pickFiles.launch(i); true
                } catch (_: Exception) {
                    fileCallback = null; false
                }
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE !in request.resources) {
                        request.deny(); return@runOnUiThread
                    }
                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(request.resources)
                    } else {
                        pendingPermission = request
                        askMic.launch(Manifest.permission.RECORD_AUDIO)
                    }
                }
            }
        }

        setContentView(web)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else finish()
            }
        })

        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl("https://appassets.androidplatform.net/assets/web/index.html")
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    // ---------------- Google Drive sign-in ----------------

    private fun authRequest() = AuthorizationRequest.builder()
        .setRequestedScopes(listOf(Scope("https://www.googleapis.com/auth/drive.file")))
        .build()

    private fun requestToken(interactive: Boolean, cb: String) {
        lifecycleScope.launch {
            try {
                val r = Identity.getAuthorizationClient(this@MainActivity).authorize(authRequest()).await()
                when {
                    !r.hasResolution() -> deliverToken(cb, r.accessToken, null)
                    interactive -> {
                        pendingAuthCallback = cb
                        consent.launch(IntentSenderRequest.Builder(r.pendingIntent!!.intentSender).build())
                    }
                    else -> deliverToken(cb, null, "AUTH_NEEDED")
                }
            } catch (e: Exception) {
                deliverToken(cb, null, explain(e))
            }
        }
    }

    private fun explain(e: Throwable): String =
        // microG and Play services both report an unregistered app as "cancelled" (16 / 12501).
        if (e.message?.contains("UNREGISTERED_ON_API_CONSOLE") == true || (e as? ApiException)?.statusCode in setOf(10, 16, 12501))
            "Google Drive isn't set up for this app yet. In Google Cloud Console → Credentials, create an OAuth client ID of type Android with package name $packageName and SHA-1 ${signingSha1()}, then try again (it can take a few minutes to start working)."
        else when ((e as? ApiException)?.statusCode) {
            7 -> "No internet connection"
            else -> e.message ?: e.javaClass.simpleName
        }

    private fun signingSha1(): String = try {
        val info = packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        val sig = info.signingInfo?.apkContentsSigners?.firstOrNull()
        java.security.MessageDigest.getInstance("SHA-1").digest(sig!!.toByteArray()).joinToString(":") { "%02X".format(it) }
    } catch (_: Exception) {
        "unknown"
    }

    private fun deliverToken(cb: String, token: String?, error: String?) {
        val js = "window.__notiNative && window.__notiNative(${JSONObject.quote(cb)}, ${token?.let { JSONObject.quote(it) } ?: "null"}, ${error?.let { JSONObject.quote(it) } ?: "null"})"
        runOnUiThread { web.evaluateJavascript(js, null) }
    }

    // ---------------- files ----------------

    private fun saveToDownloads(name: String, mime: String, bytes: ByteArray): Boolean = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, mime)
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Noti")
            }
            val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
            contentResolver.openOutputStream(uri)!!.use { it.write(bytes) }
        } else {
            @Suppress("DEPRECATION")
            val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Noti").apply { mkdirs() }
            File(dir, name).writeBytes(bytes)
        }
        true
    } catch (_: Exception) {
        false
    }

    private fun share(name: String, mime: String, bytes: ByteArray) {
        val dir = File(cacheDir, "shared").apply { mkdirs() }
        val f = File(dir, name).apply { writeBytes(bytes) }
        val uri = FileProvider.getUriForFile(this, "$packageName.files", f)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(Intent.createChooser(send, name))
    }

    inner class Bridge {
        @JavascriptInterface
        fun requestToken(interactive: Boolean, cb: String) = runOnUiThread { this@MainActivity.requestToken(interactive, cb) }

        @JavascriptInterface
        fun clearToken(token: String) {
            lifecycleScope.launch(Dispatchers.IO) {
                try { GoogleAuthUtil.clearToken(this@MainActivity, token) } catch (_: Exception) {}
            }
        }

        @JavascriptInterface
        fun saveFile(name: String, mime: String, base64: String): Boolean {
            val ok = saveToDownloads(name, mime, Base64.decode(base64, Base64.DEFAULT))
            runOnUiThread {
                Toast.makeText(this@MainActivity, if (ok) "Saved to Downloads/Noti/$name" else "Could not save $name", Toast.LENGTH_LONG).show()
            }
            return ok
        }

        @JavascriptInterface
        fun shareFile(name: String, mime: String, base64: String) {
            val bytes = Base64.decode(base64, Base64.DEFAULT)
            runOnUiThread { share(name, mime, bytes) }
        }

        @JavascriptInterface
        fun platform(): String = "android"
    }

}
