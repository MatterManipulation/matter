package matter.phone

import java.util.concurrent.CancellationException

/** A request and the resources it holds. Pairing can commit its local write once. */
internal class RequestCancellation {
    private var cancelled = false
    private var committed = false
    private val closing = mutableSetOf<() -> Unit>()

    fun cancel(onClose: (() -> Unit) -> Unit): Boolean {
        val close = synchronized(this) {
            if (committed || cancelled) return false
            cancelled = true
            closing.toList().also { closing.clear() }
        }
        close.forEach(onClose)
        return true
    }

    @Synchronized fun checkActive() {
        if (cancelled) throw CancellationException()
    }

    @Synchronized fun attach(close: () -> Unit): () -> Unit {
        checkActive()
        closing.add(close)
        return { synchronized(this) { closing.remove(close) } }
    }

    @Synchronized fun <T> commit(write: () -> T): T {
        checkActive()
        return write().also { committed = true }
    }
}
