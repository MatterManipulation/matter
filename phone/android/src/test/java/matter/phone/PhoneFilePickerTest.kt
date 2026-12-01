package matter.phone

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream

class PhoneFilePickerTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun pickedPhotoCanBeOpenedTwiceAfterTheProviderCloses() {
        var opens = 0
        val bytes = byteArrayOf(5, 12, 8, 0, 36)
        val kept = stagePickedPhoto(folder.root, "Garden photo.png", "png") {
            check(++opens == 1) { "The selected provider stream can be opened only once" }
            ByteArrayInputStream(bytes)
        }

        assertEquals("Garden photo.png", kept.name)
        repeat(2) { assertArrayEquals(bytes, kept.inputStream().use { it.readBytes() }) }
    }
}
