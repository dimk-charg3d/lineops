package ru.charg3d.lineops;

import android.content.Context;
import android.webkit.JavascriptInterface;

/**
 * Объект `window.LineOpsNative` для страницы инженера (src/services/nativeShell.ts).
 * Методы вызываются из JavaScript в служебном потоке WebView.
 */
public class NativeBridge {
    private final Context ctx;

    private final MainActivity activity;

    NativeBridge(MainActivity activity) {
        this.activity = activity;
        this.ctx = activity.getApplicationContext();
    }

    /** Инженер вошёл в смену или вышел из неё */
    @JavascriptInterface
    public void shift(boolean active, String title) {
        if (active) ShiftService.start(ctx, title);
        else ShiftService.stop(ctx);
    }

    /** Новый вызов ждёт ответа: уведомление с вибрацией, у AOG — тревожное */
    @JavascriptInterface
    public void call(String id, String title, String text, boolean aog) {
        ShiftService.showCall(ctx, id, title, text, aog);
    }

    /** На вызов ответили — уведомление больше не нужно */
    @JavascriptInterface
    public void clearCall() {
        ShiftService.clearCall(ctx);
    }

    /** Новое сообщение в мессенджере: минималистичное уведомление */
    @JavascriptInterface
    public void chatNotice(String id, String title, String text) {
        ShiftService.showChat(ctx, id, title, text);
    }

    /** Сайт идёт по HTTP, WebView геопозицию ему не отдаст: точки берутся здесь и передаются странице */
    @JavascriptInterface
    public void startGps() {
        activity.runOnUiThread(activity::startGps);
    }

    @JavascriptInterface
    public void stopGps() {
        activity.runOnUiThread(activity::stopGps);
    }

    /** Диктовка заявки: распознавание речи системой Android (WebView сам не умеет) */
    @JavascriptInterface
    public boolean canListen() {
        return activity.canListen();
    }

    @JavascriptInterface
    public void listen() {
        activity.runOnUiThread(activity::listen);
    }

    @JavascriptInterface
    public void stopListening() {
        activity.runOnUiThread(activity::stopListening);
    }

    /** Озвучка навигационных указаний маршрута через синтезатор речи Android */
    @JavascriptInterface
    public void speak(String text) {
        activity.runOnUiThread(() -> activity.speak(text));
    }

    /** Воспроизведение звука пасхалки на максимальной громкости */
    @JavascriptInterface
    public void playEasterEgg() {
        activity.runOnUiThread(activity::playEasterEgg);
    }

    @JavascriptInterface
    public String version() {
        try {
            return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }
}
