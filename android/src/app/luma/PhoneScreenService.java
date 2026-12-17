package app.luma;

import android.app.Activity;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** A single Android screen grant. No service restart, audio, input path or disk cache. */
public final class PhoneScreenService extends Service {
    private static final String CHANNEL = "luma.phone.screen";
    private static final ExecutorService NETWORK = Executors.newSingleThreadExecutor();
    // All state other than a single bounded upload belongs to the main thread.
    private static Hub source;
    private static ScreenRequest request;
    private static PhoneScreenService live;
    private static Intent consent;
    private final Handler main = new Handler(Looper.getMainLooper());
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private PinnedHttps.Cancellation pending;
    private boolean registered;
    private final Runnable timeout = this::end;
    private final BroadcastReceiver locked = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { end(); }
    };
    private final MediaProjection.Callback callback = new MediaProjection.Callback() {
        @Override public void onStop() { end(); }
        @Override public void onCapturedContentResize(int width, int height) {
            if (live == PhoneScreenService.this && display != null) resize(width, height);
        }
    };

    static boolean running(Hub owner) { return owner != null && source == owner; }
    static String viewer() { return request.viewer; }

    static boolean begin(Activity activity, Hub owner, ScreenRequest offer, Intent grant) {
        if (source != null || offer.expiry <= System.currentTimeMillis()) return false;
        source = owner;
        request = offer;
        consent = grant;
        try {
            activity.startForegroundService(new Intent(activity, PhoneScreenService.class).setAction(offer.id));
            return true;
        } catch (RuntimeException unavailable) {
            clear();
            return false;
        }
    }

    static void decline(Hub owner, String id) {
        NETWORK.execute(() -> {
            try { owner.phoneScreen(id, null, new PinnedHttps.Cancellation()); }
            catch (Exception unavailable) { /* The viewer also expires disconnected sessions. */ }
        });
    }

    static void stop(Hub owner) {
        if (!running(owner)) return;
        if (live != null) live.end();
        else {
            decline(owner, request.id);
            clear();
        }
    }

    private static void clear() {
        consent = null;
        source = null;
        request = null;
        live = null;
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (request != null && ("stop." + request.id).equals(action)) stop(source);
        else if (request != null && consent != null && request.id.equals(action)) {
            live = this;
            try { start(); }
            catch (RuntimeException unavailable) { end(); }
        } else if (live == null) stopSelf(startId);
        return START_NOT_STICKY;
    }

    private boolean unlocked() {
        return getSystemService(PowerManager.class).isInteractive() && !getSystemService(KeyguardManager.class).isKeyguardLocked();
    }

    private void start() {
        NotificationManager alerts = getSystemService(NotificationManager.class);
        alerts.createNotificationChannel(new NotificationChannel(CHANNEL, "Screen sharing", NotificationManager.IMPORTANCE_LOW));
        if (!alerts.areNotificationsEnabled() || alerts.getNotificationChannel(CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE
                || !unlocked() || request.expiry <= System.currentTimeMillis()) { end(); return; }
        Intent halt = new Intent(this, PhoneScreenService.class).setAction("stop." + request.id);
        PendingIntent stop = PendingIntent.getService(this, 0, halt, PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.monochrome).setContentTitle("Sharing your screen with Luma")
                .setContentText("Tap to stop sharing").setContentIntent(stop).setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "Stop sharing", stop).build());
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        if (Build.VERSION.SDK_INT >= 29) startForeground(7163, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        else startForeground(7163, builder.build());

        IntentFilter off = new IntentFilter(Intent.ACTION_SCREEN_OFF);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(locked, off, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(locked, off);
        registered = true;
        Intent grant = consent;
        consent = null;
        projection = getSystemService(MediaProjectionManager.class).getMediaProjection(Activity.RESULT_OK, grant);
        projection.registerCallback(callback, main);
        WindowManager windows = getSystemService(WindowManager.class);
        if (Build.VERSION.SDK_INT >= 30) {
            Rect bounds = windows.getMaximumWindowMetrics().getBounds();
            resize(bounds.width(), bounds.height());
        } else {
            DisplayMetrics metrics = new DisplayMetrics();
            windows.getDefaultDisplay().getRealMetrics(metrics);
            resize(metrics.widthPixels, metrics.heightPixels);
        }
    }

    private void resize(int w, int h) {
        try {
            int[] size = ScreenRequest.frameSize(w, h);
            if (reader != null && reader.getWidth() == size[0] && reader.getHeight() == size[1]) return;
            if (display != null) display.setSurface(null);
            if (reader != null) reader.close();
            reader = ImageReader.newInstance(size[0], size[1], PixelFormat.RGBA_8888, 2);
            reader.setOnImageAvailableListener(this::frame, main);
            int density = getResources().getConfiguration().densityDpi;
            if (display == null) {
                display = projection.createVirtualDisplay("Luma screen", size[0], size[1], density,
                        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, main);
                if (display == null) { end(); return; }
                main.postDelayed(timeout, 6000);
            } else {
                display.resize(size[0], size[1], density);
                if (pending == null) display.setSurface(reader.getSurface());
            }
        } catch (RuntimeException invalid) { end(); }
    }

    private void next() {
        if (live != this || !unlocked()) { end(); return; }
        try {
            display.setSurface(reader.getSurface());
            main.postDelayed(timeout, 6000);
        } catch (RuntimeException stopped) { end(); }
    }

    private void frame(ImageReader from) {
        if (live != this || reader != from) return;
        if (!unlocked()) { end(); return; }
        try (Image image = from.acquireLatestImage()) {
            if (image == null || pending != null) return;
            // Detach between samples so an idle display is not continuously captured.
            display.setSurface(null);
            main.removeCallbacks(timeout);
            main.postDelayed(timeout, 12000);
            Image.Plane plane = image.getPlanes()[0];
            if (plane.getPixelStride() != 4) { end(); return; }
            int width = image.getWidth(), height = image.getHeight();
            ByteBuffer pixels = plane.getBuffer();
            if (plane.getRowStride() != width * 4) {
                // Some devices omit padding from the last row. Copy just the visible pixels.
                ByteBuffer packed = ByteBuffer.allocate(width * height * 4);
                int offset = pixels.position();
                for (int row = 0; row < height; row++) {
                    int start = offset + row * plane.getRowStride();
                    pixels.limit(start + width * 4).position(start);
                    packed.put(pixels);
                }
                packed.rewind();
                pixels = packed;
            }
            Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            bitmap.copyPixelsFromBuffer(pixels);
            long started = SystemClock.elapsedRealtime();
            Hub owner = source;
            String id = request.id;
            Bitmap frame = bitmap;
            PinnedHttps.Cancellation call = pending = new PinnedHttps.Cancellation();
            NETWORK.execute(() -> upload(owner, id, frame, started, call));
        } catch (RuntimeException invalid) { end(); }
    }

    private void upload(Hub owner, String id, Bitmap bitmap, long at, PinnedHttps.Cancellation call) {
        boolean ok = false;
        try {
            call.check();
            byte[] jpeg = encode(bitmap);
            call.check();
            ok = jpeg != null && owner.phoneScreen(id, jpeg, call);
        } catch (Exception unavailable) { /* Fail closed when the viewer or network disappears. */ }
        finally { bitmap.recycle(); }
        boolean accepted = ok;
        main.post(() -> {
            if (live != this || call != pending) return;
            main.removeCallbacks(timeout);
            if (!accepted) { end(); return; }
            main.postDelayed(() -> {
                if (pending != call) return;
                pending = null;
                next();
            }, Math.max(0, 1050 - (SystemClock.elapsedRealtime() - at)));
        });
    }

    private static byte[] encode(Bitmap full) {
        Bitmap bitmap = full;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            while (bitmap.getWidth() > 0 && bitmap.getHeight() > 0) {
                for (int quality : new int[]{76, 48, 30}) {
                    out.reset();
                    if (bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out) && out.size() <= 15000)
                        return out.toByteArray();
                }
                if (bitmap.getWidth() < 192 || bitmap.getHeight() < 192) break;
                Bitmap smaller = Bitmap.createScaledBitmap(bitmap, bitmap.getWidth() * 3 / 4, bitmap.getHeight() * 3 / 4, true);
                if (bitmap != full) bitmap.recycle();
                bitmap = smaller;
            }
            return null;
        } finally { if (bitmap != full) bitmap.recycle(); }
    }

    private void end() {
        if (live != this) return;
        main.removeCallbacksAndMessages(null);
        if (pending != null) pending.cancel();
        pending = null;
        decline(source, request.id);
        clear();
        if (registered) unregisterReceiver(locked);
        if (display != null) display.release();
        if (reader != null) reader.close();
        if (projection != null) {
            projection.unregisterCallback(callback);
            projection.stop();
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        end();
        super.onDestroy();
    }
}
