package com.lianyue.studyguard.watch

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable

val INK = Color.rgb(32, 33, 51)
val BG = Color.rgb(238, 242, 255)
val MUTED = Color.rgb(76, 88, 124)
val DIM = Color.rgb(88, 98, 129)
val HAIR = Color.rgb(184, 197, 226)
val PANEL = Color.rgb(252, 253, 255)

fun dp(context: Context, value: Int): Int =
    (value * context.resources.displayMetrics.density).toInt()

fun serif(): Typeface = Typeface.create("sans-serif", Typeface.NORMAL)

fun serifBold(): Typeface = Typeface.create("sans-serif", Typeface.BOLD)

fun mono(): Typeface = Typeface.create("monospace", Typeface.NORMAL)

fun pill(context: Context, fill: Int = Color.TRANSPARENT, stroke: Int = HAIR, width: Float = 1f): GradientDrawable =
    GradientDrawable().apply {
        setColor(fill)
        setStroke(maxOf(1, (width * context.resources.displayMetrics.density).toInt()), stroke)
        cornerRadius = dp(context, 18).toFloat()
    }

fun auroraSky() = GradientDrawable(
    GradientDrawable.Orientation.TL_BR,
    intArrayOf(Color.rgb(217, 228, 255), Color.rgb(255, 246, 252), Color.rgb(212, 235, 255))
)

fun android.widget.Button.enablePressFeedback() {
    val highlight = android.content.res.ColorStateList.valueOf(Color.argb(90, 142, 162, 255))
    background = android.graphics.drawable.RippleDrawable(highlight, background, pill(context, Color.WHITE))
    stateListAnimator = null
}
