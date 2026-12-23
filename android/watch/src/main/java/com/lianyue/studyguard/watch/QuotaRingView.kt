package com.lianyue.studyguard.watch

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import android.view.animation.DecelerateInterpolator

class QuotaRingView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    private val track = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(context, 4).toFloat()
        color = HAIR
        strokeCap = Paint.Cap.ROUND
    }
    private val progressPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(context, 4).toFloat()
        color = INK
        strokeCap = Paint.Cap.ROUND
    }
    private val dot = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = INK
    }

    private val glow = Paint(Paint.ANTI_ALIAS_FLAG)

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        val blue = android.graphics.Color.rgb(67, 95, 228)
        val lavender = android.graphics.Color.rgb(150, 108, 222)
        progressPaint.shader = android.graphics.SweepGradient(w / 2f, h / 2f, intArrayOf(blue, lavender, blue), null)
        glow.shader = android.graphics.RadialGradient(
            0f, 0f, dp(context, 8).toFloat(),
            intArrayOf(android.graphics.Color.WHITE, blue, android.graphics.Color.TRANSPARENT),
            floatArrayOf(0f, 0.45f, 1f), android.graphics.Shader.TileMode.CLAMP
        )
        dot.color = android.graphics.Color.WHITE
    }

    private val startAngle = 135f
    private val sweepAngle = 270f
    private val oval = RectF()
    private var fraction = 0f
    private var animator: ValueAnimator? = null

    fun setValues(remainMin: Double, totalMin: Double, animate: Boolean = true) {
        val target = if (totalMin > 0.0) {
            (remainMin / totalMin).coerceIn(0.0, 1.0).toFloat()
        } else {
            0f
        }
        animator?.cancel()
        if (!animate) {
            fraction = target
            invalidate()
            return
        }
        animator = ValueAnimator.ofFloat(fraction, target).apply {
            duration = 700L
            interpolator = DecelerateInterpolator()
            addUpdateListener {
                fraction = it.animatedValue as Float
                invalidate()
            }
            start()
        }
    }

    override fun onDetachedFromWindow() {
        animator?.cancel()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val inset = dp(context, 9).toFloat()
        val size = minOf(width, height).toFloat()
        val left = (width - size) / 2f + inset
        val top = (height - size) / 2f + inset
        oval.set(left, top, left + size - inset * 2f, top + size - inset * 2f)

        canvas.drawArc(oval, startAngle, sweepAngle, false, track)
        if (fraction > 0.001f) {
            val sweep = sweepAngle * fraction
            canvas.drawArc(oval, startAngle, sweep, false, progressPaint)
            val rad = Math.toRadians((startAngle + sweep).toDouble())
            val r = oval.width() / 2f
            val cx = oval.centerX() + r * Math.cos(rad).toFloat()
            val cy = oval.centerY() + r * Math.sin(rad).toFloat()
            canvas.save()
            canvas.translate(cx, cy)
            canvas.drawCircle(0f, 0f, dp(context, 8).toFloat(), glow)
            canvas.drawCircle(0f, 0f, dp(context, 2).toFloat(), dot)
            canvas.restore()
        }
    }
}
