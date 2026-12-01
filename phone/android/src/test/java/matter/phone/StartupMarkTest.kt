package matter.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StartupMarkTest {
    @Test fun aFailedMainDocumentLeavesNoMark() {
        val layers = mutableListOf("Matter mark")
        val mark = StartupMark { layers.remove("Matter mark") }

        assertTrue(mark.documentFailed(isMainFrame = true, isVisible = true))
        layers.add("Load failure")

        assertEquals(listOf("Load failure"), layers)
    }

    @Test fun failuresOutsideTheVisibleMainDocumentLeaveTheMarkUp() {
        val layers = mutableListOf("Matter mark")
        val mark = StartupMark { layers.remove("Matter mark") }

        assertFalse(mark.documentFailed(isMainFrame = false, isVisible = true))
        assertFalse(mark.documentFailed(isMainFrame = true, isVisible = false))

        assertEquals(listOf("Matter mark"), layers)
    }
}
