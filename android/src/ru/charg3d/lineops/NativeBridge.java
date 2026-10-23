package ru.charg3d.lineops;

import android.content.Context;
import android.webkit.JavascriptInterface;

/**
 * Объект `window.LineOpsNative` для страницы инженера (src/services/nativeShell.ts).
 * Методы вызываются из JavaScript в служебном потоке WebView.
 */
public class NativeBridge {
    private final Context ctx;

    NativeBridge(Context ctx) {
        this.ctx = ctx.getApplicationContext();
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

    @JavascriptInterface
    public String version() {
        try {
            return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }
}
