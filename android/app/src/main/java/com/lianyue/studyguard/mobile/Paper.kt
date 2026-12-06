package com.lianyue.studyguard.mobile

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.view.View

val INK = Color.rgb(22, 22, 22)
val PAPER = Color.rgb(242, 238, 228)
val PANEL = Color.argb(232, 251, 248, 241)
val MUTED = Color.rgb(90, 85, 76)
val DIM = Color.rgb(120, 114, 103)
val HAIR = Color.rgb(201, 194, 180)

fun dp(context: Context, value: Int): Int =
    (value * context.resources.displayMetrics.density).toInt()

fun sketchBackground(context: Context, fill: Int, strokeWidthDp: Float = 1.3f): GradientDrawable {
    val d = context.resources.displayMetrics.density
    return GradientDrawable().apply {
        setColor(fill)
        setStroke(
            maxOf(1, (strokeWidthDp * d).toInt()),
            Color.argb(190, 35, 31, 25)
        )
        cornerRadii = floatArrayOf(
            18f * d, 18f * d,
            10f * d, 10f * d,
            20f * d, 20f * d,
            7f * d, 7f * d
        )
    }
}

class PaperDrawable(private val density: Float) : Drawable() {
    private val bg = Paint().apply { color = PAPER }
    private val dot = Paint().apply {
        color = Color.rgb(214, 207, 192)
        style = Paint.Style.FILL
        isAntiAlias = true
    }

    override fun draw(canvas: Canvas) {
        val b = bounds
        canvas.drawRect(b.left.toFloat(), b.top.toFloat(), b.right.toFloat(), b.bottom.toFloat(), bg)
        val step = 18f * density
        val radius = 1.2f * density
        var y = step / 2f
        while (y < b.bottom) {
            var x = step / 2f
            while (x < b.right) {
                canvas.drawCircle(x, y, radius, dot)
                x += step
            }
            y += step
        }
    }

    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(colorFilter: ColorFilter?) {}
    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.OPAQUE
}

class WavyLine(context: Context) : View(context) {
    private val paint = Paint().apply {
        color = Color.argb(210, 35, 31, 25)
        style = Paint.Style.STROKE
        strokeWidth = 1.4f * resources.displayMetrics.density
        isAntiAlias = true
        strokeCap = Paint.Cap.ROUND
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        val d = resources.displayMetrics.density
        val path = Path()
        path.moveTo(0f, h / 2)
        var x = 0f
        var up = true
        while (x < w) {
            x += 7f * d
            path.lineTo(x, if (up) h / 2 - 2f * d else h / 2 + 2f * d)
            up = !up
        }
        canvas.drawPath(path, paint)
    }
}
