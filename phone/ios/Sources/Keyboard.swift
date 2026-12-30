import CoreGraphics

/// The room the page gives a keyboard `next` tall: all of it, but while one comes up under a page that
/// moves its field with it (`followed`), only what it gave before.
func keyboardRoom(given: CGFloat, next: CGFloat, followed: Bool) -> CGFloat {
    followed ? min(given, next) : next
}

/// Tells the page how high the keyboard's top is over its foot, and how tall the page is without it.
func keyboardAt(height: CGFloat, page: CGFloat) -> String {
    "window.matterKeyboard?.([\(height)], \(page))"
}
