package com.lianyue.studyguard.mobile

import android.animation.ObjectAnimator
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.widget.ProgressBar

// StudyGuard 5.0 · Aurora 轻量原生设计系统（零第三方 UI 库）
object UiTokens {
    val BG = Color.parseColor("#ECF1FF")
    val SURFACE = Color.parseColor("#FFFFFF")
    val SURFACE_SOFT = Color.parseColor("#F1F4FF")
    val INK = Color.parseColor("#202133")
    val INK_SOFT = Color.parseColor("#34374B")
    val ON_DARK = Color.parseColor("#FAFBFF")
    val ON_DARK_MUTED = Color.parseColor("#A1A1AA")
    val MUTED = Color.parseColor("#586581")
    val BORDER = Color.parseColor("#DAE2F8")

    val SAGE = Color.parseColor("#4058CA")
    val SAGE_SOFT = Color.parseColor("#E4EAFF")
    val AMBER = Color.parseColor("#B47B32")
    val AMBER_SOFT = Color.parseColor("#F8EFE2")
    val DANGER = Color.parseColor("#C2410C")
    val DANGER_SOFT = Color.parseColor("#FCECE7")

    val SANS_MED: Typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    val SANS_BOLD: Typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
    val MONO: Typeface = Typeface.MONOSPACE
}

fun roundedSurface(
    context: Context,
    fill: Int,
    radiusDp: Int = 24,
    strokeColor: Int? = null,
    strokeDp: Float = 1f,
    ripple: Boolean = false,
): Drawable {
    val d = context.resources.displayMetrics.density
    val shape = GradientDrawable().apply {
        if (fill == UiTokens.SURFACE) {
            orientation = GradientDrawable.Orientation.TL_BR
            colors = intArrayOf(Color.WHITE, Color.parseColor("#EAF4F6FF"))
        } else {
            setColor(fill)
        }
        cornerRadius = radiusDp * d
        if (strokeColor != null) {
            setStroke(maxOf(1, (strokeDp * d).toInt()), strokeColor)
        }
    }
    if (!ripple) return shape
    val rippleColor = if (fill == UiTokens.INK || fill == UiTokens.SAGE) {
        Color.argb(48, 255, 255, 255)
    } else {
        Color.argb(26, 23, 23, 26)
    }
    return RippleDrawable(ColorStateList.valueOf(rippleColor), shape, shape)
}

fun View.tapHaptic() {
    performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
    if (!android.animation.ValueAnimator.areAnimatorsEnabled()) return
    animate().cancel()
    scaleX = 0.96f
    scaleY = 0.96f
    animate()
        .scaleX(1f)
        .scaleY(1f)
        .setDuration(220L)
        .setInterpolator(OvershootInterpolator(1.6f))
        .start()
}

fun View.animateTabEnter() {
    animate().cancel()
    alpha = 0.55f
    translationY = dp(context, 10).toFloat()
    animate()
        .alpha(1f)
        .translationY(0f)
        .setDuration(200L)
        .setInterpolator(DecelerateInterpolator())
        .start()
}

fun ProgressBar.animateProgressTo(target: Int) {
    val safe = target.coerceIn(0, max)
    if (progress == safe) return
    ObjectAnimator.ofInt(this, "progress", progress, safe).apply {
        duration = 420L
        interpolator = DecelerateInterpolator()
        start()
    }
}

/** Only the visible tab owns a running animation. */
class AuroraMark(context: Context) : android.widget.ImageView(context) {
    private val drift = ObjectAnimator.ofPropertyValuesHolder(
        this,
        android.animation.PropertyValuesHolder.ofFloat(View.ROTATION, -14f, 18f),
        android.animation.PropertyValuesHolder.ofFloat(View.TRANSLATION_Y, 0f, -dp(context, 4).toFloat()),
        android.animation.PropertyValuesHolder.ofFloat(View.SCALE_X, 0.97f, 1.035f),
        android.animation.PropertyValuesHolder.ofFloat(View.SCALE_Y, 0.97f, 1.035f),
    ).apply {
        duration = 5200L
        repeatCount = android.animation.ValueAnimator.INFINITE
        repeatMode = android.animation.ValueAnimator.REVERSE
    }

    init {
        setImageResource(R.drawable.sg_aurora)
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        if (!isVisible || !android.animation.ValueAnimator.areAnimatorsEnabled()) drift.cancel() else if (!drift.isStarted) drift.start()
    }

    override fun onDetachedFromWindow() {
        drift.cancel()
        super.onDetachedFromWindow()
    }
}
