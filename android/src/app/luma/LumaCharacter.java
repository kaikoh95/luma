package app.luma;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.view.View;
import android.view.animation.LinearInterpolator;

/** Luma's glass sphere with a native animated face, in a 120-unit square. */
final class LumaCharacter extends View {
    private final Bitmap glass;
    private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final RectF body = new RectF(9, 7, 111, 109);
    private final Path smile = new Path();
    private final Path spark = new Path();
    private final RadialGradient paw = new RadialGradient(-2, -3, 12,
            new int[]{0xffeffffa, 0xffa8f3e7, 0xff3db7b0}, null, Shader.TileMode.CLAMP);
    private final ValueAnimator idle = ValueAnimator.ofFloat(0, 1);
    private final ValueAnimator reaction = ValueAnimator.ofFloat(0, 1, 0);
    private float phase, delight;
    private boolean busy, visible;

    LumaCharacter(Context context) {
        super(context);
        glass = BitmapFactory.decodeResource(getResources(), R.drawable.orb);
        spark.moveTo(0, -9);
        spark.quadTo(1, -1, 7, 0);
        spark.quadTo(1, 1, 0, 9);
        spark.quadTo(-1, 1, -7, 0);
        spark.quadTo(-1, -1, 0, -9);
        spark.close();
        setContentDescription("Greet Luma");
        idle.setDuration(8400);
        idle.setInterpolator(new LinearInterpolator());
        idle.setRepeatCount(ValueAnimator.INFINITE);
        idle.addUpdateListener(a -> { phase = a.getAnimatedFraction(); invalidate(); });
        reaction.setDuration(920);
        reaction.addUpdateListener(a -> { delight = (float)a.getAnimatedValue(); invalidate(); });
        setOnClickListener(v -> greet());
    }

    void setBusy(boolean value) {
        boolean completed = busy && !value;
        busy = value;
        invalidate();
        if (completed) greet();
    }

    void greet() {
        if (visible && ValueAnimator.areAnimatorsEnabled()) reaction.start();
    }

    @Override public void onVisibilityAggregated(boolean visible) {
        super.onVisibilityAggregated(visible);
        this.visible = visible;
        if (visible && ValueAnimator.areAnimatorsEnabled()) {
            if (!idle.isStarted()) idle.start();
        } else stop();
    }

    @Override protected void onDetachedFromWindow() {
        stop();
        super.onDetachedFromWindow();
    }

    private void stop() {
        idle.cancel();
        reaction.cancel();
        phase = delight = 0;
        invalidate();
    }

    private float wave(float cycles) { return (float)Math.sin(cycles * Math.PI * 2 * phase); }
    private float blink(float at) { return Math.max(0f, 1f - Math.abs(phase - at) * 75f); }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        canvas.save();
        canvas.scale(getWidth() / 120f, getHeight() / 120f);
        float rise = wave(2) * 3f + 4f * delight;
        p.setStyle(Paint.Style.FILL);
        p.setColor(0x17085d57);
        canvas.drawOval(30 + rise, 109, 90 - rise, 115, p);
        canvas.translate(0, -rise);
        canvas.rotate(1.8f * wave(1) + 7 * delight, 60, 54);
        p.setColor(0xffffffff);
        canvas.drawBitmap(glass, null, body, p);

        float glance = busy ? wave(6) * 4 : wave(1) * 1.6f;
        float blink = Math.max(blink(.32f), blink(.83f));
        float eye = Math.max(1.1f, 7.5f * (1 - blink) * (1 - .8f * delight));
        canvas.translate(glance, busy ? -2f : 0);
        for (int side = -1; side <= 1; side += 2) {
            float x = 60 + side * 15;
            p.setColor(0x74ffad90);
            canvas.drawOval(x + side * 8 - 6, 61, x + side * 8 + 6, 67, p);
            p.setColor(0xff073f41);
            canvas.drawOval(x - 4.4f, 54 - eye, x + 4.4f, 54 + eye, p);
            if (eye > 3) {
                p.setColor(0xfff1fffb);
                canvas.drawCircle(x - 1, 54 - eye * .42f, 1.65f, p);
            }
        }
        p.setColor(0xff084949);
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeWidth(2.4f);
        p.setStrokeCap(Paint.Cap.ROUND);
        smile.rewind();
        smile.moveTo(54, 65);
        smile.quadTo(60, 72 + 4 * delight, 66, 65);
        canvas.drawPath(smile, p);
        canvas.translate(-glance, busy ? 2f : 0);
        p.setStyle(Paint.Style.FILL);
        p.setColor(0xffffffff);
        p.setShader(paw);
        for (int side = -1; side <= 1; side += 2) {
            canvas.save();
            canvas.translate(60 + 23 * side, 95 - delight * (side > 0 ? 12 : 4));
            canvas.rotate(-side * 28f);
            canvas.drawOval(-10, -8, 10, 8, p);
            canvas.restore();
        }
        p.setShader(null);
        p.setColor(0xffce8833);
        canvas.translate(99, 20);
        float glow = .87f + wave(3) * .12f + delight * .15f;
        canvas.scale(glow, glow);
        canvas.drawPath(spark, p);
        canvas.restore();
    }
}
