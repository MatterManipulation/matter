package matter.phone

import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.util.concurrent.CancellationException

internal class PageRequests(private val closeLater: (() -> Unit) -> Unit) {
    @Volatile var document = 0
        private set
    private val pending = mutableSetOf<PageRequest>()

    @Synchronized fun start(document: Int, paired: Paired?, onCancelled: (PhoneFailure) -> Unit): PageRequest {
        if (document != this.document) throw PhoneFailure(FailureCode.PHONE_REQUEST_CANCELLED)
        return PageRequest(paired, onCancelled, this).also { pending.add(it) }
    }

    @Synchronized fun replaceDocument() {
        document++
        cancel(pending.toList(), PhoneFailure(FailureCode.PHONE_REQUEST_CANCELLED))
    }

    @Synchronized fun endPairing(paired: Paired, code: FailureCode) {
        cancel(pending.filter { it.paired?.pairing === paired.pairing }, PhoneFailure(code, paired.computer.name))
    }

    private fun cancel(requests: List<PageRequest>, failure: PhoneFailure) {
        for (request in requests) {
            pending.remove(request)
            request.cancel(failure, closeLater)
        }
    }

    @Synchronized fun finish(request: PageRequest): Boolean = pending.remove(request)
}

internal class PageRequest(
    val paired: Paired?,
    private val onCancelled: (PhoneFailure) -> Unit,
    private val owner: PageRequests,
) {
    private val cancellation = RequestCancellation()

    fun cancel(failure: PhoneFailure, closeLater: (() -> Unit) -> Unit) {
        cancellation.cancel(closeLater)
        onCancelled(failure)
    }

    fun finish(): Boolean = owner.finish(this)

    fun <T> ask(work: (RequestCancellation) -> T): T {
        cancellation.checkActive()
        return work(cancellation)
    }

    fun body(stream: InputStream, finishOnClose: Boolean = false): InputStream {
        val guarded = Body(stream, finishOnClose)
        try {
            guarded.attach()
        } catch (failure: CancellationException) {
            closeAfterFailure(guarded, failure)
            throw failure
        }
        return guarded
    }

    private inner class Body(stream: InputStream, private val finishOnClose: Boolean) : FilterInputStream(stream) {
        private val lock = Any()
        private var detach: () -> Unit = {}
        @Volatile private var closed = false

        fun attach() {
            val detachAction = cancellation.attach { runCatching { close() } }
            val alreadyClosed = synchronized(lock) {
                detach = detachAction
                closed
            }
            if (alreadyClosed) detachAction()
        }

        override fun read(): Int = reading { super.read() }

        override fun read(data: ByteArray, offset: Int, length: Int): Int =
            reading { super.read(data, offset, length) }

        override fun skip(count: Long): Long = reading { super.skip(count) }

        private fun <T> reading(read: () -> T): T {
            try {
                cancellation.checkActive()
                if (closed) throw IOException("Response closed")
                return read().also { cancellation.checkActive() }
            } catch (_: CancellationException) {
                throw InterruptedIOException("Page request cancelled")
            }
        }

        override fun close() {
            val detachAction = synchronized(lock) {
                if (closed) return
                closed = true
                detach
            }
            // Close the underlying stream outside any read lock so cancelling
            // a blocked stream unblocks the reading thread instead of deadlocking.
            try {
                try {
                    super.close()
                } finally {
                    detachAction()
                }
            } finally {
                if (finishOnClose) finish()
            }
        }
    }
}
