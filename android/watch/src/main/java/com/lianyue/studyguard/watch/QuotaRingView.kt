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
            canvas.drawCircle(cx, cy, dp(context, 2).toFloat(), dot)
        }
    }
}
