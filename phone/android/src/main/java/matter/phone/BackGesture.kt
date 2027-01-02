package matter.phone

import android.annotation.TargetApi
import android.window.BackEvent
import android.window.OnBackAnimationCallback
import android.window.OnBackInvokedDispatcher

/**
 * The system's Back from Android 14 on. While it takes Back, a swipe from an edge tells `moved` how
 * far it is, then null if it is cancelled; every Back that commits, a button's too, calls `committed`
 * once. While it doesn't, the system shows and plays its own way home.
 */
@TargetApi(34)
internal class BackGesture(
    private val dispatcher: OnBackInvokedDispatcher,
    private val moved: (Float?) -> Unit,
    private val committed: () -> Unit,
) : OnBackAnimationCallback {
    private var taking = false

    fun take(back: Boolean) {
        if (back == taking) return
        taking = back
        if (back) dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this)
        else dispatcher.unregisterOnBackInvokedCallback(this)
    }

    override fun onBackStarted(event: BackEvent) = onBackProgressed(event)

    override fun onBackProgressed(event: BackEvent) {
        if (event.swipeEdge == BackEvent.EDGE_LEFT || event.swipeEdge == BackEvent.EDGE_RIGHT) moved(event.progress)
    }

    override fun onBackCancelled() = moved(null)

    override fun onBackInvoked() = committed()
}
