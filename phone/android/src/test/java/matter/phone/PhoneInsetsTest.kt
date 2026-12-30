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
            RawInsets(bars = EdgeInsets(left = 78, top = 72, right = 144, bottom = 45), ime = EdgeInsets(), density = 3f),
            pageTakesInsets = false,
        )
        assertEquals(EdgeInsets(left = 78, top = 72, right = 144, bottom = 45), rest.padding)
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
            RawInsets(bars = EdgeInsets(top = 78, bottom = 144), ime = EdgeInsets(), density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(), rest.padding)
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

    @Test fun landscapeBothOrientationsPassCutoutAndNavSidesToCss() {
        val left = resolveInsets(
            RawInsets(bars = EdgeInsets(left = 78, top = 72, right = 144, bottom = 0), ime = EdgeInsets(), density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(), left.padding)
        assertEquals(EdgeInsets(left = 26, top = 24, right = 48, bottom = 0), left.css)

        val rightWithKeyboard = resolveInsets(
            RawInsets(bars = EdgeInsets(left = 144, top = 72, right = 78, bottom = 0), ime = EdgeInsets(bottom = 612), density = 3f),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(bottom = 612), rightWithKeyboard.padding)
        assertEquals(EdgeInsets(left = 48, top = 24, right = 26, bottom = 0), rightWithKeyboard.css)
    }

    @Test fun fractionalDensityRoundsUpSoNothingDrawsUnderABar() {
        val layout = resolveInsets(
            RawInsets(bars = EdgeInsets(top = 79, bottom = 132), ime = EdgeInsets(), density = 2.625f),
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
                cutout = EdgeInsets(),
                density = 3f,
            ),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(), rest.padding)
        assertEquals(EdgeInsets(top = 24, bottom = 48), rest.css)

        val keyboard = resolveInsets(
            legacyRawInsets(
                system = EdgeInsets(top = 72, bottom = 960),
                stable = EdgeInsets(top = 72, bottom = 144),
                cutout = EdgeInsets(),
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
        assertEquals(EdgeInsets(), landscapeCutout.padding)
        assertEquals(EdgeInsets(left = 26, top = 24, right = 48, bottom = 0), landscapeCutout.css)
    }

    @Test fun legacySplitScreenDoesNotInventABottomInsetWhenSystemBarIsHidden() {
        val topHalf = resolveInsets(
            legacyRawInsets(
                system = EdgeInsets(top = 72, bottom = 0),
                stable = EdgeInsets(top = 72, bottom = 144),
                cutout = EdgeInsets(),
                density = 3f,
            ),
            pageTakesInsets = true,
        )
        assertEquals(EdgeInsets(), topHalf.padding)
        assertEquals(EdgeInsets(top = 24, bottom = 0), topHalf.css)
    }

    @Test fun jsonSerializesAllFourEdges() {
        val json = EdgeInsets(left = 26, top = 24, right = 48, bottom = 15).json()
        assertEquals(24, json.getInt("top"))
        assertEquals(48, json.getInt("right"))
        assertEquals(15, json.getInt("bottom"))
        assertEquals(26, json.getInt("left"))
    }

    @Test fun aPageThatFollowsTheKeyboardGetsItsSizeOnceItIsUpAndBeforeItGoes() {
        assertEquals(0, keyboardRoom(given = 0, next = 900, followed = true))
        assertEquals(900, keyboardRoom(given = 0, next = 900, followed = false))
        assertEquals(0, keyboardRoom(given = 900, next = 0, followed = true))
        assertEquals(700, keyboardRoom(given = 900, next = 700, followed = true))
    }

    @Test fun thePageHearsWhereTheKeyboardIsInItsOwnPixels() {
        assertEquals("window.matterKeyboard?.([300.0], 780.0)", keyboardAt(listOf(900), 2340, 3f))
        assertEquals("window.matterKeyboard?.([0.0, 300.0], 780.0, 285, 7)", keyboardAt(listOf(0, 900), 2340, 3f, ", 285, 7"))
        val down = keyboardWay(900, 0) { it * it }
        assertEquals(listOf(900, 675, 0), listOf(down.first(), down[down.size / 2], down.last()))
    }
}
