package com.lianyue.studyguard.watch

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable

val INK = Color.rgb(242, 238, 228)
val BG = Color.BLACK
val MUTED = Color.rgb(154, 148, 138)
val DIM = Color.rgb(96, 93, 87)
val HAIR = Color.rgb(44, 44, 42)
val PANEL = Color.rgb(14, 14, 14)

fun dp(context: Context, value: Int): Int =
    (value * context.resources.displayMetrics.density).toInt()

fun serif(): Typeface = Typeface.create("serif", Typeface.NORMAL)

fun serifBold(): Typeface = Typeface.create("serif", Typeface.BOLD)

fun mono(): Typeface = Typeface.create("monospace", Typeface.NORMAL)

fun pill(context: Context, fill: Int = Color.TRANSPARENT, stroke: Int = HAIR, width: Float = 1f): GradientDrawable =
    GradientDrawable().apply {
        setColor(fill)
        setStroke(maxOf(1, (width * context.resources.displayMetrics.density).toInt()), stroke)
        cornerRadius = dp(context, 18).toFloat()
    }
