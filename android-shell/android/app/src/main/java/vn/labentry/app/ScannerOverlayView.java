package vn.labentry.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.View;

/**
 * Lớp vẽ khung ngắm + vòng lấy nét đè lên PreviewView của CameraX.
 * Dùng 4 hình chữ nhật phủ mờ xung quanh vùng ngắm (không cần PorterDuff.CLEAR)
 * để chạy mượt ở 60fps trên mọi dòng máy Android.
 */
public class ScannerOverlayView extends View {
    private final Paint scrimPaint = new Paint();
    private final Paint borderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint cornerPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint linePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint textBgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint focusPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

    private final RectF reticle = new RectF();
    private float focusX = -1f;
    private float focusY = -1f;
    private long focusUntilMs = 0L;

    public ScannerOverlayView(Context context) {
        super(context);
        scrimPaint.setColor(0x88020617);
        scrimPaint.setStyle(Paint.Style.FILL);

        borderPaint.setColor(0xCC38BDF8);
        borderPaint.setStyle(Paint.Style.STROKE);
        borderPaint.setStrokeWidth(dp(2f));

        cornerPaint.setColor(0xFF38BDF8);
        cornerPaint.setStyle(Paint.Style.STROKE);
        cornerPaint.setStrokeWidth(dp(3.5f));
        cornerPaint.setStrokeCap(Paint.Cap.ROUND);

        linePaint.setColor(0x8838BDF8);
        linePaint.setStyle(Paint.Style.STROKE);
        linePaint.setStrokeWidth(dp(1.5f));

        textPaint.setColor(0xFFE0F2FE);
        textPaint.setTextSize(dp(12.5f));
        textPaint.setTextAlign(Paint.Align.CENTER);

        textBgPaint.setColor(0x99020617);
        textBgPaint.setStyle(Paint.Style.FILL);

        focusPaint.setColor(0xFFFACC15);
        focusPaint.setStyle(Paint.Style.STROKE);
        focusPaint.setStrokeWidth(dp(2.5f));
    }

    private float dp(float v) {
        return v * getResources().getDisplayMetrics().density;
    }

    private void computeReticle(int w, int h) {
        if (w <= 0 || h <= 0) {
            reticle.set(0f, 0f, 0f, 0f);
            return;
        }
        float boxW = w * 0.88f;
        float boxH = Math.max(dp(92f), Math.min(dp(156f), h * 0.22f));
        float left = (w - boxW) / 2f;
        float top = (h - boxH) * 0.47f;
        reticle.set(left, top, left + boxW, top + boxH);
    }

    public RectF getReticleNormalizedRect() {
        int w = getWidth();
        int h = getHeight();
        if (w <= 0 || h <= 0) {
            return new RectF(0.06f, 0.36f, 0.94f, 0.58f);
        }
        computeReticle(w, h);
        return new RectF(
                reticle.left / w,
                reticle.top / h,
                reticle.right / w,
                reticle.bottom / h
        );
    }

    public void showFocusRing(float x, float y) {
        focusX = x;
        focusY = y;
        focusUntilMs = System.currentTimeMillis() + 750L;
        invalidate();
        postDelayed(this::invalidate, 780L);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        int w = getWidth();
        int h = getHeight();
        if (w <= 0 || h <= 0) return;
        computeReticle(w, h);

        /* Phủ tối 4 phía quanh dải ngắm */
        canvas.drawRect(0f, 0f, w, reticle.top, scrimPaint);
        canvas.drawRect(0f, reticle.bottom, w, h, scrimPaint);
        canvas.drawRect(0f, reticle.top, reticle.left, reticle.bottom, scrimPaint);
        canvas.drawRect(reticle.right, reticle.top, w, reticle.bottom, scrimPaint);

        float r = dp(10f);
        canvas.drawRoundRect(reticle, r, r, borderPaint);

        /* Vẽ 4 góc nổi bật */
        float cLen = dp(20f);
        canvas.drawLine(reticle.left, reticle.top + cLen, reticle.left, reticle.top, cornerPaint);
        canvas.drawLine(reticle.left, reticle.top, reticle.left + cLen, reticle.top, cornerPaint);
        canvas.drawLine(reticle.right - cLen, reticle.top, reticle.right, reticle.top, cornerPaint);
        canvas.drawLine(reticle.right, reticle.top, reticle.right, reticle.top + cLen, cornerPaint);
        canvas.drawLine(reticle.left, reticle.bottom - cLen, reticle.left, reticle.bottom, cornerPaint);
        canvas.drawLine(reticle.left, reticle.bottom, reticle.left + cLen, reticle.bottom, cornerPaint);
        canvas.drawLine(reticle.right - cLen, reticle.bottom, reticle.right, reticle.bottom, cornerPaint);
        canvas.drawLine(reticle.right, reticle.bottom, reticle.right, reticle.bottom - cLen, cornerPaint);

        /* Đường ngắm giữa */
        float midY = reticle.centerY();
        canvas.drawLine(reticle.left + dp(12f), midY, reticle.right - dp(12f), midY, linePaint);

        /* Nhãn gợi ý phía trên khung */
        String hint = "Đưa mã vạch hoặc dòng số vào khung · Chạm để lấy nét";
        float tw = textPaint.measureText(hint) + dp(18f);
        float th = dp(24f);
        float tx = w / 2f;
        float ty = Math.max(dp(12f), reticle.top - dp(12f));
        RectF pill = new RectF(tx - tw / 2f, ty - th, tx + tw / 2f, ty);
        canvas.drawRoundRect(pill, dp(12f), dp(12f), textBgPaint);
        Paint.FontMetrics fm = textPaint.getFontMetrics();
        float textBaseline = pill.centerY() - (fm.ascent + fm.descent) / 2f;
        canvas.drawText(hint, tx, textBaseline, textPaint);

        /* Vòng lấy nét khi chạm tay */
        if (focusX >= 0f && System.currentTimeMillis() < focusUntilMs) {
            canvas.drawCircle(focusX, focusY, dp(26f), focusPaint);
        }
    }
}
