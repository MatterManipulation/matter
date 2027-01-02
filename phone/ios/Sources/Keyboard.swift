import CoreGraphics

/// What a keyboard `next` tall takes off the page's height: all of it, but under a page that makes its
/// room itself (`followed`) no more than it took before.
func keyboardRoom(given: CGFloat, next: CGFloat, followed: Bool) -> CGFloat {
    followed ? min(given, next) : next
}

/// Tells the page how high the keyboard's top is over its foot, and how tall the page is without it.
/// While it moves, each height is a way of one millisecond, and `end` the height it comes to rest at: under
/// a finger, the one it last rested at. At rest, neither.
func keyboardAt(height: CGFloat, page: CGFloat, end: CGFloat?) -> String {
    "window.matterKeyboard?.([\(height)], \(page)\(end.map { ", 1, undefined, \($0)" } ?? ""))"
}
