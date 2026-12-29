package com.lianyue.studyguard.watch

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.os.SystemClock
import android.util.AttributeSet
import android.view.View
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

// Native 3D Aurora filament orb matching StudyGuard desktop Home and floating HUD.
class AuroraOrbView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    private val coreBitmap: Bitmap? = BitmapFactory.decodeResource(resources, R.drawable.aurora_orb)
    private val bitmapPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val filamentPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    private val path = Path()
    private val coreRect = RectF()
    private val sampleCount = 64
    private val sampleX = FloatArray(sampleCount + 1)
    private val sampleY = FloatArray(sampleCount + 1)
    private val sampleS = FloatArray(sampleCount + 1)
    private val sampleC = FloatArray(sampleCount + 1)
    private val sampleW = FloatArray(sampleCount + 1)

    private var mode: WatchOrbMode = WatchOrbMode.IDLE
    private var running = false
    private var phase = 0.0
    private var lastFrameMs = 0L
    private var targetTilt = 0.0
    private var tilt = 0.0
    private var pulseScale = 1f
    private var pulseAnim: ValueAnimator? = null

    private val frameRunnable = object : Runnable {
        override fun run() {
            if (!running || !isAttachedToWindow || visibility != VISIBLE) return
            val now = SystemClock.uptimeMillis()
            if (lastFrameMs == 0L) lastFrameMs = now
            val dt = (now - lastFrameMs).coerceIn(0L, 80L)
            if (dt >= 30L) {
                phase += dt.toDouble() * mode.speed.toDouble()
                tilt += (targetTilt - tilt) * 0.14
                lastFrameMs = now
                invalidate()
            }
            postOnAnimation(this)
        }
    }

    fun setMode(next: WatchOrbMode) {
        if (mode == next) return
        mode = next
        rebuildGlowShader()
        invalidate()
    }

    fun setPointerTilt(normalizedX: Float) {
        targetTilt = normalizedX.coerceIn(-0.6f, 0.6f).toDouble()
    }

    fun triggerPulse() {
        if (!ValueAnimator.areAnimatorsEnabled()) return
        pulseAnim?.cancel()
        pulseAnim = ValueAnimator.ofFloat(1f, 0.91f, 1.07f, 1f).apply {
            duration = 520L
            addUpdateListener {
                pulseScale = it.animatedValue as Float
                invalidate()
            }
            start()
        }
    }

    fun setRunning(active: Boolean) {
        if (running == active) return
        running = active
        removeCallbacks(frameRunnable)
        if (running && isAttachedToWindow && visibility == VISIBLE) {
            if (ValueAnimator.areAnimatorsEnabled()) {
                lastFrameMs = SystemClock.uptimeMillis()
                postOnAnimation(frameRunnable)
            } else {
                invalidate()
            }
        }
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        rebuildGlowShader()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (running && visibility == VISIBLE && ValueAnimator.areAnimatorsEnabled()) {
            lastFrameMs = SystemClock.uptimeMillis()
            postOnAnimation(frameRunnable)
        }
    }

    override fun onDetachedFromWindow() {
        removeCallbacks(frameRunnable)
        pulseAnim?.cancel()
        super.onDetachedFromWindow()
    }

    override fun onVisibilityChanged(changedView: View, visibility: Int) {
        super.onVisibilityChanged(changedView, visibility)
        removeCallbacks(frameRunnable)
        if (running && visibility == VISIBLE && isAttachedToWindow && ValueAnimator.areAnimatorsEnabled()) {
            lastFrameMs = SystemClock.uptimeMillis()
            postOnAnimation(frameRunnable)
        }
    }

    private fun rebuildGlowShader() {
        val size = minOf(width, height).toFloat()
        if (size <= 0f) return
        val cx = width / 2f
        val cy = height / 2f
        val radius = size * 0.5f
        val c1 = Color.argb(128, mode.glowR, mode.glowG, mode.glowB)
        val c2 = Color.argb(46, mode.glowR, mode.glowG, mode.glowB)
        glowPaint.shader = RadialGradient(
            cx, cy, radius,
            intArrayOf(c1, c2, Color.TRANSPARENT),
            floatArrayOf(0.28f, 0.68f, 1f),
            Shader.TileMode.CLAMP,
        )
        bitmapPaint.colorFilter = if (mode == WatchOrbMode.IDLE) {
            null
        } else {
            PorterDuffColorFilter(Color.argb(48, mode.glowR, mode.glowG, mode.glowB), PorterDuff.Mode.SRC_ATOP)
        }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val size = minOf(width, height).toFloat()
        if (size <= 0f) return
        val cx = width / 2f
        val cy = height / 2f
        val breath = (1.0 + 0.025 * sin(phase * 0.7)).toFloat() * pulseScale

        // 1. Soft state-tinted Aurora ambient halo
        canvas.save()
        canvas.scale(breath, breath, cx, cy)
        canvas.drawCircle(cx, cy, size * 0.5f, glowPaint)

        // 2. Luminous Aurora core bitmap matching desktop .desk-core
        val bmp = coreBitmap
        if (bmp != null) {
            val halfCore = size * 0.43f
            coreRect.set(cx - halfCore, cy - halfCore, cx + halfCore, cy + halfCore)
            bitmapPaint.alpha = 224
            canvas.save()
            canvas.rotate((sin(phase * 0.35) * 9.0).toFloat(), cx, cy)
            canvas.drawBitmap(bmp, null, coreRect, bitmapPaint)
            canvas.restore()
        }

        // 3. Live 3D rippling latitude ribbon filaments (same projection as orb-state.mjs)
        val scale = (size * 0.90f) / 800f
        canvas.translate(cx, cy)
        canvas.scale(scale, scale)
        drawFilaments(canvas, phase, tilt, mode.hueShift)
        canvas.restore()
    }

    private fun drawFilaments(canvas: Canvas, time: Double, curTilt: Double, hueShift: Float) {
        val angle = 0.52 + 0.34 * sin(time * 0.53) + curTilt
        val ca = cos(angle).toFloat()
        val sa = sin(angle).toFloat()
        val twoPi = 2.0 * PI
        for (j in 0..sampleCount) {
            val a = twoPi * j / sampleCount
            sampleX[j] = cos(a).toFloat()
            sampleY[j] = sin(a).toFloat()
            sampleS[j] = sin(3.0 * a + time).toFloat()
            sampleC[j] = cos(3.0 * a + time).toFloat()
            sampleW[j] = sin(5.0 * a - time * 1.4).toFloat()
        }
        var i = -132
        while (i <= 132) {
            val b = i * PI / 266.0
            val r = cos(b).toFloat()
            val z = sin(b).toFloat()
            val fold = 4.0 * b + 0.8 * sin(2.0 * b - time)
            val u = sin(fold).toFloat()
            val v = cos(fold).toFloat()
            val light = (0.5 + 0.5 * cos(12.0 * b + time * 2.0)).toFloat()
            val hue = filamentHue(hueShift, b, time)
            filamentPaint.color = hslToArgb(hue, 0.98f, 0.68f + 0.30f * light, 0.66f)
            filamentPaint.strokeWidth = (1.4f + light) * 1.9f
            path.rewind()
            for (j in 0..sampleCount) {
                val wave = sampleS[j] * v + sampleC[j] * u
                val radius = 334f * r * (1f + r * (0.116f * wave + 0.055f * sampleW[j]))
                val depth = 332f * z + 77f * r * wave
                val px = radius * sampleX[j] * ca - depth * sa
                val py = radius * sampleY[j] + 32f * r * sampleC[j]
                if (j == 0) path.moveTo(px, py) else path.lineTo(px, py)
            }
            path.close()
            canvas.drawPath(path, filamentPaint)
            i += 6
        }
    }
}
