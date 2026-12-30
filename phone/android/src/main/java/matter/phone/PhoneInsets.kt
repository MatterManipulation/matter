package matter.phone

import org.json.JSONObject
import kotlin.math.ceil

internal data class EdgeInsets(
    val left: Int = 0,
    val top: Int = 0,
    val right: Int = 0,
    val bottom: Int = 0,
) {
    fun json(): JSONObject = JSONObject()
        .put("top", top)
        .put("right", right)
        .put("bottom", bottom)
        .put("left", left)
}

internal data class RawInsets(
    /** System bars and display cutouts in physical pixels. */
    val bars: EdgeInsets,
    /** Software keyboard (IME) in physical pixels. */
    val ime: EdgeInsets,
    val density: Float,
)

internal data class InsetLayout(
    /** Physical-pixel padding on the host frame. */
    val padding: EdgeInsets,
    /** CSS-pixel bar and display-cutout insets passed via --matter-inset-*, or null when the app pads bars. */
    val css: EdgeInsets?,
)

private const val INSETS_HEADER = "matter-insets"
private const val CSS_INSETS = "css"

/** Only the kept page's own document (`/`) opts the page into CSS insets. */
internal fun pageAcceptsCssInsets(page: KeptPage): Boolean =
    page.file("/")?.headers?.get(INSETS_HEADER) == CSS_INSETS

/** The room the page gives the keyboard, `next` tall: all of it, but while a keyboard comes up under a
 * page that moves its field with it (`followed`), only what it gave before (`given`). */
internal fun keyboardRoom(given: Int, next: Int, followed: Boolean): Int = if (followed) minOf(given, next) else next

/** Tells the page how high the keyboard's top is over its foot, and how tall the page is without it, in CSS pixels. */
internal fun keyboardAt(heights: List<Int>, page: Int, density: Float, motion: String = ""): String =
    "window.matterKeyboard?.(${heights.map { it / density }}, ${page / density}$motion)"

/** The heights a keyboard goes through on its way, evenly spread over the time it takes. */
internal fun keyboardWay(from: Int, to: Int, curve: (Float) -> Float): List<Int> =
    (0..KEYBOARD_STEPS).map { from + ((to - from) * curve(it / KEYBOARD_STEPS.toFloat())).toInt() }

private const val KEYBOARD_STEPS = 24

/** Android's own line between a phone and a tablet, in dp of the smaller side. */
private const val TABLET_WIDTH_DP = 600

/** A page clears the bars itself in its phone layout alone: a tablet's is the app's to pad. */
internal fun pageClearsBars(page: Boolean, smallestWidthDp: Int): Boolean =
    page && smallestWidthDp < TABLET_WIDTH_DP

/**
 * When `pageTakesInsets` is true (the pairing screen, or a Matter page whose kept `/` carries the
 * `matter-insets: css` response header), pad the host frame for the keyboard alone and pass
 * remaining bar/cutout insets to CSS. Otherwise (an older Matter page that does not read
 * `--matter-inset-*`), pad the host frame by bars, cutout and keyboard together and pass no CSS
 * insets.
 */
internal fun resolveInsets(raw: RawInsets, pageTakesInsets: Boolean): InsetLayout {
    val bars = EdgeInsets(
        left = raw.bars.left.coerceAtLeast(0),
        top = raw.bars.top.coerceAtLeast(0),
        right = raw.bars.right.coerceAtLeast(0),
        bottom = raw.bars.bottom.coerceAtLeast(0),
    )
    val ime = EdgeInsets(
        left = raw.ime.left.coerceAtLeast(0),
        top = raw.ime.top.coerceAtLeast(0),
        right = raw.ime.right.coerceAtLeast(0),
        bottom = raw.ime.bottom.coerceAtLeast(0),
    )
    if (!pageTakesInsets) {
        return InsetLayout(
            padding = EdgeInsets(
                left = maxOf(bars.left, ime.left),
                top = maxOf(bars.top, ime.top),
                right = maxOf(bars.right, ime.right),
                bottom = maxOf(bars.bottom, ime.bottom),
            ),
            css = null,
        )
    }
    return InsetLayout(
        padding = ime,
        css = EdgeInsets(
            left = toCssPx(bars.left - ime.left, raw.density),
            top = toCssPx(bars.top - ime.top, raw.density),
            right = toCssPx(bars.right - ime.right, raw.density),
            bottom = toCssPx(bars.bottom - ime.bottom, raw.density),
        ),
    )
}

/**
 * API 26–29 (Android 8–10): WindowInsets.Type.ime() is unavailable. systemWindowInsets merges
 * system bars with the keyboard on the bottom edge, while stableInsets holds system bars alone.
 */
internal fun legacyRawInsets(
    system: EdgeInsets,
    stable: EdgeInsets,
    cutout: EdgeInsets,
    density: Float,
): RawInsets {
    val barsBottom = maxOf(stable.bottom.coerceAtLeast(0), cutout.bottom.coerceAtLeast(0))
    val sysBottom = system.bottom.coerceAtLeast(0)
    val keyboardBottom = if (sysBottom > barsBottom) sysBottom else 0
    val bars = EdgeInsets(
        left = maxOf(system.left.coerceAtLeast(0), cutout.left.coerceAtLeast(0)),
        top = maxOf(system.top.coerceAtLeast(0), cutout.top.coerceAtLeast(0)),
        right = maxOf(system.right.coerceAtLeast(0), cutout.right.coerceAtLeast(0)),
        bottom = if (keyboardBottom > 0) barsBottom else maxOf(sysBottom, cutout.bottom.coerceAtLeast(0)),
    )
    return RawInsets(bars = bars, ime = EdgeInsets(bottom = keyboardBottom), density = density)
}

private fun toCssPx(px: Int, density: Float): Int {
    if (px <= 0) return 0
    val scale = if (density > 0f) density else 1f
    return ceil(px / scale).toInt()
}
