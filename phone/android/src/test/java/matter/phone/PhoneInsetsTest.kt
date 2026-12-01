package matter.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class PhoneInsetsTest {
    private val origin = pairLink("https://100.64.2.3/pair#link").origin

    private fun keptPage(files: Map<String, Map<String, String>>) = KeptPage(
        build = "compatible",
        page = "page-fingerprint",
        files = files.mapValues { (_, headers) -> KeptFile(File("stub"), headers) },
    )

    @Test fun documentHeaderDetectsPagesThatReadCssInsets() {
        assertTrue(pageAcceptsCssInsets(keptPage(mapOf("/" to mapOf("matter-insets" to "css")))))
        assertTrue(
            pageAcceptsCssInsets(
                keptPage(mapOf("/" to asThisPage(mapOf("Matter-Insets" to listOf("css")), origin))),
            ),
        )
        assertFalse(pageAcceptsCssInsets(keptPage(mapOf("/" to emptyMap()))))
        for (other in listOf("", "none", "CSS", "css, other", " css ")) {
            assertFalse(other, pageAcceptsCssInsets(keptPage(mapOf("/" to mapOf("matter-insets" to other)))))
        }
        assertFalse(
            pageAcceptsCssInsets(
                keptPage(
                    mapOf(
                        "/" to emptyMap(),
                        "/index.html" to mapOf("matter-insets" to "css"),
                        "/assets/app.js" to mapOf("matter-insets" to "css"),
                    ),
                ),
            ),
        )
    }

    @Test fun newAppWithOldPagePadsBarsCutoutAndKeyboardAndHandsNoCssInsets() {
        val rest = resolveInsets(
            RawInsets(bars = EdgeInsets(left = 78, top = 72, right = 144, bottom = 144), ime = EdgeInsets.ZERO, density = 3f),
            pageTakesInsets = false,
        )
        assertEquals(EdgeInsets(left = 78, top = 72, right = 144, bottom = 144), rest.padding)
        assertNull(rest.css)

        val keyboard = resolveInsets(
            RawInsets(bars = EdgeInsets(top = 78, bottom = 144), ime = EdgeInsets(bottom = 1008), density = 3f),
            pageTakesInsets = false,
        )
        assertEquals(EdgeInsets(top = 78, bottom = 1008), keyboard.padding)
        assertNull(keyboard.css)
    }

    @Test fun newAppWithNewPagePadsKeyboardAloneAndHandsBarsToCss() {
        val rest = resolveInsets(
            RawInsets(bars = EdgeInsets(top = 78, bottom = 144), ime = EdgeInsets.ZERO, density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets.ZERO, rest.padding)
        assertEquals(EdgeInsets(top = 26, bottom = 48), rest.css)

        val keyboard = resolveInsets(
            RawInsets(bars = EdgeInsets(top = 78, bottom = 144), ime = EdgeInsets(bottom = 1008), density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(bottom = 1008), keyboard.padding)
        assertEquals(EdgeInsets(top = 26, bottom = 0), keyboard.css)
    }

    @Test fun aTabletsBarsAreTheAppsToPadWhateverThePageTakes() {
        assertTrue(pageClearsBars(page = true, smallestWidthDp = 412))
        assertFalse(pageClearsBars(page = true, smallestWidthDp = 600))
        assertFalse(pageClearsBars(page = false, smallestWidthDp = 412))
    }

    @Test fun switchingBetweenComputersOfDifferentVersionsFlipsPaddingAndCss() {
        val raw = RawInsets(bars = EdgeInsets(top = 78, bottom = 144), ime = EdgeInsets.ZERO, density = 3f)
        val newerPage = keptPage(mapOf("/" to mapOf("matter-insets" to "css")))
        val olderPage = keptPage(mapOf("/" to emptyMap()))
        val otherValuePage = keptPage(mapOf("/" to mapOf("matter-insets" to "other")))

        val onNew = resolveInsets(raw, pageTakesInsets = pageAcceptsCssInsets(newerPage))
        assertEquals(EdgeInsets.ZERO, onNew.padding)
        assertEquals(EdgeInsets(top = 26, bottom = 48), onNew.css)

        val switchedToOld = resolveInsets(raw, pageTakesInsets = pageAcceptsCssInsets(olderPage))
        assertEquals(EdgeInsets(top = 78, bottom = 144), switchedToOld.padding)
        assertNull(switchedToOld.css)

        val switchedToOther = resolveInsets(raw, pageTakesInsets = pageAcceptsCssInsets(otherValuePage))
        assertEquals(EdgeInsets(top = 78, bottom = 144), switchedToOther.padding)
        assertNull(switchedToOther.css)

        val backToNew = resolveInsets(raw, pageTakesInsets = pageAcceptsCssInsets(newerPage))
        assertEquals(EdgeInsets.ZERO, backToNew.padding)
        assertEquals(EdgeInsets(top = 26, bottom = 48), backToNew.css)
    }

    @Test fun portraitGesturesRestAndKeyboard() {
        val rest = resolveInsets(
            RawInsets(bars = EdgeInsets(top = 78, bottom = 45), ime = EdgeInsets.ZERO, density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets.ZERO, rest.padding)
        assertEquals(EdgeInsets(top = 26, bottom = 15), rest.css)

        val keyboard = resolveInsets(
            RawInsets(bars = EdgeInsets(top = 78, bottom = 45), ime = EdgeInsets(bottom = 1008), density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(bottom = 1008), keyboard.padding)
        assertEquals(EdgeInsets(top = 26, bottom = 0), keyboard.css)
    }

    @Test fun landscapeBothOrientationsPassCutoutAndNavSidesToCss() {
        val left = resolveInsets(
            RawInsets(bars = EdgeInsets(left = 78, top = 72, right = 144, bottom = 0), ime = EdgeInsets.ZERO, density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets.ZERO, left.padding)
        assertEquals(EdgeInsets(left = 26, top = 24, right = 48, bottom = 0), left.css)

        val rightWithKeyboard = resolveInsets(
            RawInsets(bars = EdgeInsets(left = 144, top = 72, right = 78, bottom = 0), ime = EdgeInsets(bottom = 612), density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(bottom = 612), rightWithKeyboard.padding)
        assertEquals(EdgeInsets(left = 48, top = 24, right = 26, bottom = 0), rightWithKeyboard.css)
    }

    @Test fun landscapeGesturesRestAndKeyboard() {
        val rest = resolveInsets(
            RawInsets(bars = EdgeInsets(left = 78, top = 72, right = 0, bottom = 45), ime = EdgeInsets.ZERO, density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets.ZERO, rest.padding)
        assertEquals(EdgeInsets(left = 26, top = 24, right = 0, bottom = 15), rest.css)

        val keyboard = resolveInsets(
            RawInsets(bars = EdgeInsets(left = 78, top = 72, right = 0, bottom = 45), ime = EdgeInsets(bottom = 612), density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(bottom = 612), keyboard.padding)
        assertEquals(EdgeInsets(left = 26, top = 24, right = 0, bottom = 0), keyboard.css)
    }

    @Test fun fractionalDensityRoundsUpSoNothingDrawsUnderABar() {
        val layout = resolveInsets(
            RawInsets(bars = EdgeInsets(top = 79, bottom = 132), ime = EdgeInsets.ZERO, density = 2.625f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(top = 31, bottom = 51), layout.css)
    }

    @Test fun partialImeLeavesOnlyUncoveredBottomBarForCss() {
        val layout = resolveInsets(
            RawInsets(bars = EdgeInsets(top = 78, bottom = 144), ime = EdgeInsets(bottom = 60), density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(bottom = 60), layout.padding)
        assertEquals(EdgeInsets(top = 26, bottom = 28), layout.css)
    }

    @Test fun legacyApi26To29SeparatesKeyboardFromSystemBarsAndCutouts() {
        val rest = resolveInsets(
            legacyRawInsets(
                system = EdgeInsets(top = 72, bottom = 144),
                stable = EdgeInsets(top = 72, bottom = 144),
                cutout = EdgeInsets.ZERO,
                density = 3f,
            ),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets.ZERO, rest.padding)
        assertEquals(EdgeInsets(top = 24, bottom = 48), rest.css)

        val oldPageRest = resolveInsets(
            legacyRawInsets(
                system = EdgeInsets(top = 72, bottom = 144),
                stable = EdgeInsets(top = 72, bottom = 144),
                cutout = EdgeInsets.ZERO,
                density = 3f,
            ),
            pageTakesInsets = false,
        )
        assertEquals(EdgeInsets(top = 72, bottom = 144), oldPageRest.padding)
        assertNull(oldPageRest.css)

        val keyboard = resolveInsets(
            legacyRawInsets(
                system = EdgeInsets(top = 72, bottom = 960),
                stable = EdgeInsets(top = 72, bottom = 144),
                cutout = EdgeInsets.ZERO,
                density = 3f,
            ),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(bottom = 960), keyboard.padding)
        assertEquals(EdgeInsets(top = 24, bottom = 0), keyboard.css)

        val landscapeCutout = resolveInsets(
            legacyRawInsets(
                system = EdgeInsets(top = 72, right = 144),
                stable = EdgeInsets(top = 72, right = 144),
                cutout = EdgeInsets(left = 78),
                density = 3f,
            ),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets.ZERO, landscapeCutout.padding)
        assertEquals(EdgeInsets(left = 26, top = 24, right = 48, bottom = 0), landscapeCutout.css)
    }

    @Test fun legacySplitScreenDoesNotInventABottomInsetWhenSystemBarIsHidden() {
        val topHalf = resolveInsets(
            legacyRawInsets(
                system = EdgeInsets(top = 72, bottom = 0),
                stable = EdgeInsets(top = 72, bottom = 144),
                cutout = EdgeInsets.ZERO,
                density = 3f,
            ),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets.ZERO, topHalf.padding)
        assertEquals(EdgeInsets(top = 24, bottom = 0), topHalf.css)
    }

    @Test fun jsonSerializesAllFourEdges() {
        val json = EdgeInsets(left = 26, top = 24, right = 48, bottom = 15).json()
        assertEquals(24, json.getInt("top"))
        assertEquals(48, json.getInt("right"))
        assertEquals(15, json.getInt("bottom"))
        assertEquals(26, json.getInt("left"))
    }
}
