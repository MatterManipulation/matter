package matter.phone

import java.io.File
import java.net.URI

@Suppress("UNUSED_PARAMETER")
internal fun deviceReach(files: File): (Origin) -> URI = { it.uri }
