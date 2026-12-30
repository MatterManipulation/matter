import CoreGraphics

/// What a keyboard `next` tall takes off the page's height: all of it, but under a page that makes its
/// room itself (`followed`) no more than it took before.
func keyboardRoom(given: CGFloat, next: CGFloat, followed: Bool) -> CGFloat {
    followed ? min(given, next) : next
}

/// Tells the page how high the keyboard's top is over its foot, and how tall the page is without it.
/// While it moves, each height is a way of one millisecond; at rest, none.
func keyboardAt(height: CGFloat, page: CGFloat, moving: Bool) -> String {
    "window.matterKeyboard?.([\(height)], \(page)\(moving ? ", 1" : ""))"
}
