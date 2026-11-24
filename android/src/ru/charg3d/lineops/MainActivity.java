package ru.charg3d.lineops;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.content.res.AssetFileDescriptor;
import java.util.Locale;
import android.text.InputType;
import android.view.WindowManager;
import android.webkit.HttpAuthHandler;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.LinearLayout;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;

/**
 * Приложение инженера LineOps: WebView со страницей `#/engineer`.
 *
 * Страница открывается по адресу сервера (assets/server.txt), но сам интерфейс
 * отдаётся из APK: по сети ходят только api/ и ws. Поэтому приложение
 * запускается мгновенно и без сети, а на слабом мобильном интернете передаются
 * лишь вход и вызовы. Адрес сервера общий со страницей, так что запросы к API
 * идут с того же источника, что и сайт: ни CORS, ни настройки сервера не нужны.
 */
public class MainActivity extends Activity {
    private static final String ASSET_ROOT = "www/";
    /** Подряд столько автоматических повторов сохранённого пароля сайта — дальше спросим заново */
    private static final int AUTH_RETRIES = 3;

    private static MainActivity instance;

    public static MainActivity getInstance() {
        return instance;
    }

    private WebView web;
    private Uri base;
    private int authAttempts;
    private long authAttemptsAt;
    private AlertDialog authDialog;
    private final List<HttpAuthHandler> authWaiting = new ArrayList<>();
    private TextToSpeech tts;

    private void initTts() {
        try {
            tts = new TextToSpeech(getApplicationContext(), status -> {
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    tts.setLanguage(new Locale("ru", "RU"));
                    tts.setPitch(0.75f);
                }
            });
        } catch (Exception ignored) {}
    }

    public void speak(String text) {
        if (tts != null && text != null && !text.isEmpty()) {
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "nav_" + System.currentTimeMillis());
        }
    }

    public void playEasterEgg() {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                am.setStreamVolume(AudioManager.STREAM_MUSIC, max, 0);
            }
            MediaPlayer mp = new MediaPlayer();
            AssetFileDescriptor afd = null;
            for (String path : new String[]{"www/sounds/aleksey.mp3", "web/sounds/aleksey.mp3", "sounds/aleksey.mp3"}) {
                try {
                    afd = getAssets().openFd(path);
                    if (afd != null) break;
                } catch (Exception ignored) {}
            }
            if (afd == null) return;
            mp.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
            afd.close();
            mp.setAudioStreamType(AudioManager.STREAM_MUSIC);
            mp.setVolume(1.0f, 1.0f);
            mp.prepare();
            mp.start();
            mp.setOnCompletionListener(MediaPlayer::release);
        } catch (Exception e) {
            e.printStackTrace();
        }
    }

    public void pingWebView() {
        if (web == null) return;
        web.resumeTimers();
        web.evaluateJavascript("window.__lineopsKeepalive && window.__lineopsKeepalive()", null);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = this;
        WebView.setWebContentsDebuggingEnabled(true);
        // Экран смены не гаснет, пока приложение открыто
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        requestBatteryExemption();
        initTts();
        base = Uri.parse(serverUrl());

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        // Сирена AOG звучит без нажатия: на телефоне инженера это и есть смысл тревоги
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        // Разрешаем подключение к локальным узлам LineProxy (ws://) и HTTP-серверам в локальной сети
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        web.setBackgroundColor(0xFF0B1220);
        web.addJavascriptInterface(new NativeBridge(this), "LineOpsNative");
        web.setWebViewClient(new Client());
        // Выбор файлов (фото, видео, документы) и разрешения камеры/микрофона для WebRTC/LineTime
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (uploadMessage != null) {
                    uploadMessage.onReceiveValue(null);
                    uploadMessage = null;
                }
                uploadMessage = filePathCallback;

                boolean isCapture = fileChooserParams.isCaptureEnabled();
                String[] acceptTypes = fileChooserParams.getAcceptTypes();
                boolean isImage = false;
                if (acceptTypes != null) {
                    for (String t : acceptTypes) {
                        if (t != null && (t.startsWith("image/") || t.equals("*/*"))) {
                            isImage = true;
                            break;
                        }
                    }
                }

                if (isCapture && isImage) {
                    if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, REQUEST_CAMERA_PHOTO);
                        return true;
                    }
                    return launchCamera();
                }

                try {
                    Intent intent = fileChooserParams.createIntent();
                    startActivityForResult(intent, REQUEST_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    try {
                        Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                        fallback.addCategory(Intent.CATEGORY_OPENABLE);
                        fallback.setType("*/*");
                        startActivityForResult(Intent.createChooser(fallback, "Выбрать файл"), REQUEST_FILE_CHOOSER);
                        return true;
                    } catch (Exception ex) {
                        uploadMessage = null;
                        return false;
                    }
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    if (request.getOrigin() != null && base.getHost() != null && !base.getHost().equalsIgnoreCase(request.getOrigin().getHost())) {
                        request.deny();
                        return;
                    }
                    List<String> granted = new ArrayList<>();
                    List<String> toAsk = new ArrayList<>();
                    for (String r : request.getResources()) {
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                                granted.add(r);
                            } else {
                                toAsk.add(Manifest.permission.CAMERA);
                            }
                        } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                                granted.add(r);
                            } else {
                                toAsk.add(Manifest.permission.RECORD_AUDIO);
                            }
                        }
                    }
                    if (toAsk.isEmpty()) {
                        if (!granted.isEmpty()) request.grant(granted.toArray(new String[0]));
                        else request.deny();
                    } else {
                        pendingWebPermission = request;
                        requestPermissions(toAsk.toArray(new String[0]), REQUEST_WEB_PERMISSIONS);
                    }
                });
            }
        });
        setContentView(web);

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            Uri intentData = getIntent() != null ? getIntent().getData() : null;
            Uri sanitized = sanitizeTargetUri(intentData);
            String rawBase = serverUrl().replaceAll("/+$", "");
            Uri target = sanitized != null
                ? sanitized
                : Uri.parse(rawBase + "/index.html#/engineer");
            web.loadUrl(target.toString());
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    private Uri sanitizeTargetUri(Uri raw) {
        if (raw == null) return null;
        String s = raw.getScheme();
        if (s == null || (!s.equalsIgnoreCase("http") && !s.equalsIgnoreCase("https"))) return null;
        if (base != null && base.getHost() != null && !base.getHost().equalsIgnoreCase(raw.getHost())) {
            return null;
        }
        return raw;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getData() != null && web != null) {
            Uri target = sanitizeTargetUri(intent.getData());
            if (target != null) {
                web.loadUrl(target.toString());
            }
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    /** «Назад» сворачивает, а не закрывает: смена и связь с диспетчерской продолжаются */
    @Override
    public void onBackPressed() {
        moveTaskToBack(true);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) {
            web.resumeTimers();
            pingWebView();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (web != null) {
            web.resumeTimers();
        }
    }

    private void requestBatteryExemption() {
        if (Build.VERSION.SDK_INT >= 23) {
            android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
                try {
                    Intent intent = new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception ignored) {
                }
            }
        }
    }

    @Override
    protected void onDestroy() {
        if (instance == this) instance = null;
        if (authDialog != null) authDialog.dismiss();
        if (recognizer != null) { recognizer.destroy(); recognizer = null; }
        if (tts != null) {
            try { tts.stop(); tts.shutdown(); } catch (Exception ignored) {}
            tts = null;
        }
        if (isFinishing()) ShiftService.stop(this);
        web.destroy();
        super.onDestroy();
    }

    private String serverUrl() {
        String url = "https://charg3d.ru/lineops/";
        try (BufferedReader r = new BufferedReader(new InputStreamReader(getAssets().open("server.txt"), "UTF-8"))) {
            String line = r.readLine();
            if (line != null && !line.trim().isEmpty()) url = line.trim();
        } catch (IOException ignored) {
            // без файла — адрес по умолчанию
        }
        return url.endsWith("/") ? url : url + "/";
    }

    /** Путь внутри приложения (index.html, assets/…) или null, если запрос должен уйти в сеть */
    private String localPath(Uri u) {
        if (!eq(u.getScheme(), base.getScheme()) || !eq(u.getHost(), base.getHost()) || u.getPort() != base.getPort()) return null;
        String path = u.getPath() == null ? "/" : u.getPath();
        String root = base.getPath() == null ? "/" : base.getPath();
        if (!path.startsWith(root)) return null;
        String rel = path.substring(root.length());
        while (rel.startsWith("/")) rel = rel.substring(1);
        if (rel.isEmpty()) rel = "index.html";
        if (rel.startsWith("api/") || rel.equals("ws") || rel.contains("..")) return null;
        return rel;
    }

    private static boolean eq(String a, String b) {
        return a == null ? b == null : a.equalsIgnoreCase(b);
    }

    private static String mime(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        if (p.endsWith(".mp3")) return "audio/mpeg";
        if (p.endsWith(".wav")) return "audio/wav";
        if (p.endsWith(".mp4")) return "video/mp4";
        return "application/octet-stream";
    }

    private static final int REQUEST_GPS = 2;
    /**
     * Точки грубее этого порога не показываем: это уже не позиция, а «где-то в районе».
     * Порог согласован с gpsTracker.ts и сервером (350 м): в помещении и у окна
     * Wi-Fi/сеть дают 30–150 м, и такие точки нужны, иначе экран навсегда остаётся
     * в «поиске позиции».
     */
    private static final float MAX_FIX_ACCURACY_M = 350.0f;
    private LocationListener gpsListener;
    private boolean gpsWanted;

    void startGps() {
        gpsWanted = true;
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQUEST_GPS);
            return;
        }
        if (gpsListener != null) return;
        LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        gpsListener = new LocationListener() {
            private Location lastLoc = null;

            @Override public void onLocationChanged(Location l) {
                if (l == null || web == null) return;
                // Грубые точки от сотовых вышек отсекаем, но Wi-Fi/сеть в помещении (30–150 м) пропускаем:
                // иначе при включённом GPS-провайдере без спутников экран навсегда в «поиске»
                if (l.hasAccuracy() && l.getAccuracy() > MAX_FIX_ACCURACY_M) return;
                // Защита от дребезга между провайдерами: если недавно была качественная точка,
                // не перебиваем её менее точной точкой другого провайдера
                long now = System.currentTimeMillis();
                if (lastLoc != null && (now - lastLoc.getTime() < 4000)) {
                    if (l.hasAccuracy() && lastLoc.hasAccuracy() && l.getAccuracy() > lastLoc.getAccuracy() * 1.5f) {
                        return;
                    }
                }
                lastLoc = l;
                float spd = l.hasSpeed() ? l.getSpeed() : 0.0f;
                float brg = l.hasBearing() ? l.getBearing() : 0.0f;
                long tMs = l.getTime();
                web.post(() -> web.evaluateJavascript("window.__lineopsGps&&window.__lineopsGps(" + l.getLatitude() + "," + l.getLongitude() + "," + l.getAccuracy() + "," + spd + "," + brg + "," + tMs + ")", null));
            }
            @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
            @Override public void onProviderEnabled(String provider) { }
            @Override public void onProviderDisabled(String provider) { checkLocationProviders(); }
        };

        // Мгновенная выдача последней известной геопозиции (fused/gps/network/passive)
        Location best = null;
        for (String p : lm.getAllProviders()) {
            try {
                Location loc = lm.getLastKnownLocation(p);
                if (loc != null && (best == null || loc.getTime() > best.getTime())) {
                    best = loc;
                }
            } catch (SecurityException ignored) {}
        }
        if (best != null && (!best.hasAccuracy() || best.getAccuracy() <= MAX_FIX_ACCURACY_M)) {
            gpsListener.onLocationChanged(best);
        }

        boolean anyRegistered = false;
        // Регистрируем высокоточные провайдеры (fused, GPS) без порога по дистанции, чтобы не глушить телефон на столе
        String[] highAccProviders = { "fused", LocationManager.GPS_PROVIDER };
        for (String p : highAccProviders) {
            try {
                if (lm.getProvider(p) != null && lm.isProviderEnabled(p)) {
                    lm.requestLocationUpdates(p, 1000, 0, gpsListener);
                    anyRegistered = true;
                }
            } catch (Exception ignored) {}
        }
        // Всегда регистрируем NETWORK_PROVIDER параллельно: в помещении спутников нет, а Wi-Fi/сеть дает надежный фикс
        try {
            if (lm.getProvider(LocationManager.NETWORK_PROVIDER) != null && lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 1000, 0, gpsListener);
                anyRegistered = true;
            }
        } catch (Exception ignored) {}
        if (!anyRegistered) {
            gpsProblem("off");
        }
    }

    private void checkLocationProviders() {
        LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) return;
        boolean any = false;
        String[] providers = { "fused", LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER };
        for (String p : providers) {
            try {
                if (lm.getProvider(p) != null && lm.isProviderEnabled(p)) any = true;
            } catch (Exception ignored) {}
        }
        if (!any) gpsProblem("off");
    }

    void stopGps() {
        gpsWanted = false;
        if (gpsListener == null) return;
        ((LocationManager) getSystemService(Context.LOCATION_SERVICE)).removeUpdates(gpsListener);
        gpsListener = null;
    }

    private void gpsProblem(String code) {
        web.evaluateJavascript("window.__lineopsGpsProblem&&window.__lineopsGpsProblem('" + code + "')", null);
    }

    // --- Диктовка: WebView не умеет распознавать речь, поэтому её распознаёт система Android ---
    private static final int REQUEST_MIC = 3;
    private static final int REQUEST_CAMERA = 4;
    private static final int REQUEST_FILE_CHOOSER = 5;
    private static final int REQUEST_WEB_PERMISSIONS = 6;
    private static final int REQUEST_CAMERA_PHOTO = 7;
    private ValueCallback<Uri[]> uploadMessage;
    private Uri cameraPhotoUri;
    private PermissionRequest pendingWebPermission;
    private PermissionRequest pendingCamera;
    private SpeechRecognizer recognizer;
    private boolean micWanted;

    private boolean launchCamera() {
        try {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.TITLE, "LineOps_" + System.currentTimeMillis());
            values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
            cameraPhotoUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            Intent takePictureIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            takePictureIntent.putExtra(MediaStore.EXTRA_OUTPUT, cameraPhotoUri);
            startActivityForResult(takePictureIntent, REQUEST_FILE_CHOOSER);
            return true;
        } catch (Exception e) {
            cameraPhotoUri = null;
            if (uploadMessage != null) {
                uploadMessage.onReceiveValue(null);
                uploadMessage = null;
            }
            return false;
        }
    }

    /** Есть ли на телефоне служба распознавания речи */
    boolean canListen() {
        return SpeechRecognizer.isRecognitionAvailable(this);
    }

    /** Начать диктовку: итог — в window.__lineopsDictation(текст), ошибка — в window.__lineopsDictationError(код) */
    void listen() {
        micWanted = true;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQUEST_MIC);
            return;
        }
        if (!canListen()) { dictationEvent("__lineopsDictationError", "unavailable"); return; }
        if (recognizer == null) {
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) { dictationEvent("__lineopsDictationState", "listening"); }
                @Override public void onBeginningOfSpeech() { }
                @Override public void onRmsChanged(float rmsdB) { }
                @Override public void onBufferReceived(byte[] buffer) { }
                @Override public void onEndOfSpeech() { dictationEvent("__lineopsDictationState", "processing"); }
                @Override public void onError(int error) {
                    dictationEvent("__lineopsDictationError", error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ? "no_match"
                        : error == SpeechRecognizer.ERROR_NETWORK || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT ? "network"
                        : error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "denied" : "error");
                }
                @Override public void onResults(Bundle results) {
                    ArrayList<String> list = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    dictationEvent("__lineopsDictation", list != null && !list.isEmpty() ? list.get(0) : "");
                }
                @Override public void onPartialResults(Bundle partial) {
                    ArrayList<String> list = partial.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (list != null && !list.isEmpty()) dictationEvent("__lineopsDictationPartial", list.get(0));
                }
                @Override public void onEvent(int eventType, Bundle params) { }
            });
        }
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU");
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        try {
            recognizer.startListening(intent);
        } catch (RuntimeException e) {
            dictationEvent("__lineopsDictationError", "error");
        }
    }

    void stopListening() {
        micWanted = false;
        if (recognizer != null) recognizer.stopListening();
    }

    private void dictationEvent(String fn, String value) {
        web.evaluateJavascript("window." + fn + "&&window." + fn + "(" + org.json.JSONObject.quote(value) + ")", null);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_FILE_CHOOSER) {
            if (uploadMessage != null) {
                Uri[] results = null;
                if (resultCode == Activity.RESULT_OK) {
                    if (cameraPhotoUri != null) {
                        results = new Uri[]{cameraPhotoUri};
                        cameraPhotoUri = null;
                    } else if (data != null) {
                        if (data.getData() != null) {
                            results = new Uri[]{data.getData()};
                        } else if (data.getClipData() != null) {
                            int count = data.getClipData().getItemCount();
                            results = new Uri[count];
                            for (int i = 0; i < count; i++) {
                                results[i] = data.getClipData().getItemAt(i).getUri();
                            }
                        }
                    }
                } else {
                    if (cameraPhotoUri != null) {
                        try {
                            getContentResolver().delete(cameraPhotoUri, null, null);
                        } catch (Exception ignored) {}
                        cameraPhotoUri = null;
                    }
                }
                uploadMessage.onReceiveValue(results);
                uploadMessage = null;
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == REQUEST_CAMERA_PHOTO) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
                launchCamera();
            } else {
                if (uploadMessage != null) {
                    uploadMessage.onReceiveValue(null);
                    uploadMessage = null;
                }
            }
            return;
        }
        if (requestCode == REQUEST_WEB_PERMISSIONS) {
            PermissionRequest r = pendingWebPermission;
            pendingWebPermission = null;
            if (r == null) return;
            List<String> granted = new ArrayList<>();
            for (String res : r.getResources()) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res) && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    granted.add(res);
                } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res) && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    granted.add(res);
                }
            }
            if (!granted.isEmpty()) r.grant(granted.toArray(new String[0]));
            else r.deny();
            return;
        }
        if (requestCode == REQUEST_CAMERA) {
            PermissionRequest r = pendingCamera;
            pendingCamera = null;
            if (r == null) return;
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) r.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            else r.deny();
            return;
        }
        if (requestCode == REQUEST_MIC) {
            if (!micWanted) return;
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) listen();
            else dictationEvent("__lineopsDictationError", "denied");
            return;
        }
        if (requestCode != REQUEST_GPS || !gpsWanted) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) startGps();
        else gpsProblem("denied");
    }

    private class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            if (!"GET".equalsIgnoreCase(req.getMethod())) return null;
            String rel = localPath(req.getUrl());
            if (rel == null) return null;
            try {
                InputStream in = getAssets().open(ASSET_ROOT + rel);
                String type = mime(rel);
                boolean text = type.startsWith("text/") || type.equals("application/json") || type.equals("image/svg+xml");
                return new WebResourceResponse(type, text ? "UTF-8" : null, in);
            } catch (IOException e) {
                return null; // файла нет в APK — пусть сервер ответит сам
            }
        }

        @Override
        public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
            super.onReceivedError(view, errorCode, description, failingUrl);
            if (failingUrl != null && (failingUrl.contains("index.html") || failingUrl.endsWith("/lineops/") || failingUrl.endsWith("/lineops"))) {
                try {
                    InputStream in = getAssets().open(ASSET_ROOT + "index.html");
                    BufferedReader reader = new BufferedReader(new InputStreamReader(in, "UTF-8"));
                    StringBuilder sb = new StringBuilder();
                    String line;
                    while ((line = reader.readLine()) != null) sb.append(line).append("\n");
                    view.loadDataWithBaseURL(base.toString(), sb.toString(), "text/html", "UTF-8", base.toString() + "index.html#/engineer");
                } catch (Exception ignored) {}
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            // Чужие ссылки (карты, Telegram) — во внешний браузер, своё — внутри приложения
            if (localPath(req.getUrl()) != null) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, req.getUrl()));
            } catch (Exception ignored) {
                // нечем открыть
            }
            return true;
        }

        /** Сайт до сдачи закрыт паролем nginx: спросим его один раз и запомним */
        @Override
        public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler handler, String host, String realm) {
            if (host == null || base == null || base.getHost() == null || !base.getHost().equalsIgnoreCase(host)) {
                handler.cancel();
                return;
            }
            SharedPreferences p = getSharedPreferences("lineops", Context.MODE_PRIVATE);
            String user = p.getString("authUser", null);
            String pass = Vault.open(p.getString("authPassEnc", null));
            // Пароль, сохранённый прежней версией открытым текстом: перекладываем в шифрованный вид и стираем
            String legacy = p.getString("authPass", null);
            if (pass == null && legacy != null) {
                pass = legacy;
                String enc = Vault.seal(legacy);
                SharedPreferences.Editor ed = p.edit().remove("authPass");
                if (enc != null) ed.putString("authPassEnc", enc);
                ed.apply();
            }
            long now = System.currentTimeMillis();
            if (now - authAttemptsAt > 15_000) authAttempts = 0;
            if (user != null && pass != null && authAttempts < AUTH_RETRIES && authDialog == null) {
                authAttempts++;
                authAttemptsAt = now;
                handler.proceed(user, pass);
                return;
            }
            askAuth(handler, user);
        }
    }

    private void askAuth(HttpAuthHandler handler, String lastUser) {
        authWaiting.add(handler);
        if (authDialog != null) return;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (20 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad / 2, pad, 0);
        final EditText user = new EditText(this);
        user.setHint("Логин");
        user.setSingleLine();
        if (lastUser != null) user.setText(lastUser);
        final EditText pass = new EditText(this);
        pass.setHint("Пароль");
        pass.setSingleLine();
        pass.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(user);
        box.addView(pass);
        authDialog = new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setTitle("Вход на сервер LineOps")
                .setMessage(base.getHost() + " закрыт паролем. Введите логин и пароль сайта.")
                .setView(box)
                .setCancelable(false)
                .setPositiveButton("Войти", (d, w) -> {
                    String u = user.getText().toString().trim();
                    String pw = pass.getText().toString();
                    // Пароль хранится только зашифрованным; не удалось зашифровать — не сохраняем, спросим снова
                    String enc = Vault.seal(pw);
                    SharedPreferences.Editor ed = getSharedPreferences("lineops", Context.MODE_PRIVATE).edit().putString("authUser", u).remove("authPass");
                    if (enc != null) ed.putString("authPassEnc", enc); else ed.remove("authPassEnc");
                    ed.apply();
                    authAttempts = 1;
                    authAttemptsAt = System.currentTimeMillis();
                    authDialog = null;
                    for (HttpAuthHandler h : authWaiting) h.proceed(u, pw);
                    authWaiting.clear();
                })
                .setNegativeButton("Отмена", (d, w) -> {
                    authDialog = null;
                    for (HttpAuthHandler h : authWaiting) h.cancel();
                    authWaiting.clear();
                })
                .create();
        authDialog.show();
    }
}
