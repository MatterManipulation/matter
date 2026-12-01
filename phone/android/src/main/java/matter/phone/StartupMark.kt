package matter.phone

internal class StartupMark(remove: () -> Unit) {
    private var remove: (() -> Unit)? = remove

    val showing: Boolean get() = remove != null

    fun dismiss() {
        val removeMark = remove ?: return
        remove = null
        removeMark()
    }

    fun documentFailed(isMainFrame: Boolean, isVisible: Boolean): Boolean {
        if (!isMainFrame || !isVisible) return false
        dismiss()
        return true
    }
}
