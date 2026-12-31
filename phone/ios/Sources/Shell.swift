import AVFoundation
import LinkPresentation
import Network
import os
import UIKit
import WebKit

@main
final class PhoneApp: UIResponder, UIApplicationDelegate {}

final class PhoneScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var shell: Shell?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let shell = Shell()
        let window = UIWindow(windowScene: scene)
        window.rootViewController = shell
        window.backgroundColor = shell.view.backgroundColor
        self.shell = shell
        self.window = window
        window.makeKeyAndVisible()
        shell.start()
    }

    func sceneDidBecomeActive(_ scene: UIScene) { shell?.returned() }
    func sceneDidEnterBackground(_ scene: UIScene) { shell?.backgrounded() }
    func sceneDidDisconnect(_ scene: UIScene) { shell?.stop() }
}

private enum Welcome {
    case pair(PhoneFailure? = nil, retry: Bool = false, forget: String? = nil)
    case paste(PhoneFailure? = nil)
    case scanner(torch: Bool, on: Bool)
    case waiting(String)
    case getting(String, Int)
    case checking
    case reaching
    case probing
    case resetFailed

    var wire: [String: Any] {
        func with(_ state: String, _ failure: PhoneFailure?) -> [String: Any] {
            var value: [String: Any] = ["state": state]
            value["failure"] = failure?.wire
            return value
        }
        switch self {
        case let .pair(failure, retry, forget):
            var value = with("pair", failure)
            value["retry"] = retry
            value["forget"] = forget
            if forget != nil, failure?.code.sessionRefused == true { value["pairAgain"] = true }
            return value
        case .paste(let failure): return with("paste", failure)
        case .scanner(let torch, let on): return ["state": "scanner", "torch": torch, "torchOn": on]
        case .waiting(let code): return ["state": "waiting", "code": code]
        case .getting(let name, let progress): return ["state": "getting", "computer": name, "progress": progress]
        case .checking: return ["state": "checking"]
        case .reaching: return ["state": "reaching"]
        case .probing: return ["state": "probing"]
        case .resetFailed: return with("resetFailed", PhoneFailure(.writeFailed))
        }
    }
}

#if DEBUG
private struct Preview {
    let mode: String
    let state: String

    init?(_ argument: String?) {
        guard let pieces = argument?.split(separator: ":", maxSplits: 1), pieces.count == 2,
              pieces[0] == "dark" || pieces[0] == "light" else { return nil }
        mode = String(pieces[0])
        state = String(pieces[1])
    }

    var display: Welcome {
        switch state {
        case "keyboard": .paste()
        case "waiting": .waiting("4821")
        case "probing": .probing
        case "getting": .getting("Studio Mac", 58)
        case "reset-confirmation": .pair(PhoneFailure(.storeUnreadable))
        case "reset-failed": .resetFailed
        default:
            if let code = PhoneCode(rawValue: state) {
                .pair(PhoneFailure(code, "Studio Mac"), retry: code == .pageUnreadable,
                      forget: code.sessionRefused ? "preview" : nil)
            } else { .pair() }
        }
    }
}

private func argument(_ name: String) -> String? {
    let args = ProcessInfo.processInfo.arguments
    guard let index = args.firstIndex(of: name) else { return nil }
    return index + 1 < args.count ? args[index + 1] : ""
}
#endif

@MainActor
private final class Shell: UIViewController, WKNavigationDelegate, UIScrollViewDelegate {
    fileprivate typealias Reply = (Any?, String?) -> Void
    private enum Haptic: String { case tap, done, ask }

    private let resources = Bundle.main.resourceURL!
    private let sessions = Sessions()
    private let transport = HTTPTransport()
    private static let log = Logger(subsystem: "com.mattermanipulation.phone", category: "shell")
    private let network = NWPathMonitor()
    private var phonePath = PhonePath()
    private var hapticInterval = HapticInterval()
    private let shareCache = URL.cachesDirectory.appending(path: "MatterShares", directoryHint: .isDirectory)
    private var sharing = false
    private var shareTask: Task<Void, Never>?
    private var cache: PageCache?
    private let keptAnswers = KeptAnswers(base: .cachesDirectory)
    private var discardingAnswers: [String: Int] = [:]
    private var client: ComputerProtocol?
    private var startFailure: PhoneFailure?
    private var source: ((Bool) -> String)?
    private var pairing: WKWebView?
    private var matter: WKWebView?
    private var matterHandler: SchemeHandler?
    private var pageDocument = PageDocument()
    private var documentClient: ComputerProtocol?
    private var page: KeptPage? { pageDocument.page }
    private var loading: WKNavigation?
    private var welcome: Welcome = .pair()
    private var welcomeReady = false
    private var pairReplies: [Reply] = []
    private var pairingOpenForPage = false
    private var scan: Scanner?
    private var wantsScanner = false
    private var pairTask: Task<Void, Never>?
    private var pairingAttempt: UUID?
    private var pairingFromCamera = false
    private var refreshTask: Task<Void, Never>?
    private var refreshReplies: [Reply] = []
    private var nextRefreshReplies: [Reply] = []
    private var refreshAgain = false
    private var retryRequested = false
    private var readCache = false
    private var workStopped = false
    private var resetInProgress = false
    private var forgetting = false
    private var pageMode: String?
    private var pageColor: UIColor?
    private var displayedMode: String?
    private let startupMark = UIImageView(image: UIImage(named: "MatterMark"))
    private var matterPainted = false
    /// Where the keyboard's top is, which its layer says while it moves.
    private let keyboardTop = UIView()
    private var matterFoot: NSLayoutConstraint?
    private var keyboardEnd: CGFloat = 0
    /// Where the page last heard its top is.
    private var keyboardTold: CGFloat = 0
    private var keyboardCame = false
    /// A view has its whole page bare: the system's bars go with the page's own.
    private var bare = false {
        didSet {
            topWithBars = bare ? view.safeAreaInsets.top : 0
            if !bare { additionalSafeAreaInsets.top = 0 }
            setNeedsStatusBarAppearanceUpdate()
            setNeedsUpdateOfHomeIndicatorAutoHidden()
        }
    }
    private var topWithBars: CGFloat = 0
    private var keyboardFrames: CADisplayLink?
    #if DEBUG
    private let preview = Preview(argument("--pairing-preview"))
    #endif

    private var systemMode: String { traitCollection.userInterfaceStyle == .dark ? "dark" : "light" }
    private var forcedPreview: Bool {
        #if DEBUG
        return preview != nil
        #else
        return false
        #endif
    }
    private var pairingMode: String? {
        #if DEBUG
        return preview?.mode
        #else
        return nil
        #endif
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        followKeyboard()
        if let stored = UserDefaults.standard.dictionary(forKey: "lastPageAppearance"),
           let mode = stored["mode"] as? String, let rgb = stored["rgb"] as? Int {
            pageMode = mode
            pageColor = Self.color(rgb)
        }
        startupMark.contentMode = .scaleAspectFit
        startupMark.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(startupMark)
        NSLayoutConstraint.activate([
            startupMark.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 40),
            startupMark.topAnchor.constraint(equalTo: view.topAnchor, constant: 62),
            startupMark.widthAnchor.constraint(equalToConstant: 24),
            startupMark.heightAnchor.constraint(equalToConstant: 24),
        ])
        paint()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Shell, _) in self.paint() }
    }

    override var prefersStatusBarHidden: Bool { bare && pairing == nil }
    override var prefersHomeIndicatorAutoHidden: Bool { bare && pairing == nil }

    /// Where the status bar has room of its own, that stays: nothing under it moves as it goes.
    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        if view.safeAreaInsets.top < topWithBars {
            additionalSafeAreaInsets.top += topWithBars - view.safeAreaInsets.top
        }
    }

    /// Turned, the page has other insets: none is held over from before.
    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        topWithBars = 0
        additionalSafeAreaInsets.top = 0
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        displayedMode == "dark" ? .lightContent : .darkContent
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        keyboardDragged()
        scan?.preview.frame = view.bounds
        if let orientation = view.window?.windowScene?.interfaceOrientation {
            scan?.orient(orientation)
        }
    }

    func start() {
        guard let bridge = try? String(contentsOf: resources.appendingPathComponent("bridge.js"), encoding: .utf8),
              let arguments = try? JSONSerialization.data(withJSONObject: [
                ServedOrigin.matter.address, ServedOrigin.files.address, ServedOrigin.apps.address, Self.pairingPath,
              ])
        else { nativeFailure(); return }
        let json = String(decoding: arguments, as: UTF8.self)
        self.source = { online in bridge + "(...\(json), \(online));" }
        do {
            #if DEBUG
            let reach = try Reach(argument("--debug-reach"))
            #else
            let reach = Reach()
            #endif
            client = ComputerProtocol(reach: reach.address, refused: { [weak self] record in
                try await self?.refused(record)
            }, renamed: { [weak self] record, name in
                await self?.renamed(record, to: name)
            }, network: ComputerNetwork(refused: {
                Self.log.warning("COMPUTER_NETWORK_REFUSED: \($0, privacy: .public)")
            }), stream: transport.stream, exchange: transport.exchange)
        } catch {
            let failure = PhoneFailure(.debugReachUnreadable)
            startFailure = failure
            present(.pair(failure))
            return
        }
        #if DEBUG
        if let preview {
            present(preview.display)
            return
        }
        #endif
        try? FileManager.default.removeItem(at: shareCache)
        network.pathUpdateHandler = { [weak self] path in
            MainActor.assumeIsolated { self?.updateNetwork(path) }
        }
        network.start(queue: .main)
        do {
            let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                   appropriateFor: nil, create: false)
            cache = PageCache(root: base.appendingPathComponent("MatterPages", isDirectory: true))
            paint()
            refresh()
        } catch { present(.pair(PhoneFailure(.pageUnreadable), retry: true)) }
    }

    func returned() {
        updateNetwork(network.currentPath)
        if page != nil { refresh() }
    }

    func backgrounded() {
        if keyboardFrames != nil { settleKeyboard() }
        if scan != nil || wantsScanner { cancelScan(); present(.pair()) }
    }

    func stop() {
        workStopped = true
        keyboardFrames?.invalidate()
        network.cancel()
        refreshTask?.cancel()
        pairingAttempt = nil
        pairTask?.cancel()
        cancelScan()
        closePairing()
        endMatterRequests()
        matter?.configuration.userContentController.removeScriptMessageHandler(forName: "matterPhone", contentWorld: .page)
        matter?.stopLoading()
    }

    private func paint() {
        let showingMatter = pairing == nil
        let mode = showingMatter ? (pageMode ?? systemMode) : (pairingMode ?? systemMode)
        let traits = UITraitCollection(userInterfaceStyle: mode == "dark" ? .dark : .light)
        let defaultColor = UIColor(named: "MatterWindow", in: nil, compatibleWith: traits)?.resolvedColor(with: traits)
            ?? UIColor.systemBackground.resolvedColor(with: traits)
        let color = showingMatter ? (pageColor ?? defaultColor) : defaultColor
        displayedMode = scan == nil ? mode : "dark"
        view.backgroundColor = color
        view.window?.backgroundColor = color
        if let matter {
            matter.backgroundColor = pageColor ?? color
            matter.underPageBackgroundColor = pageColor ?? color
            matter.scrollView.backgroundColor = pageColor ?? color
        }
        if let pairing {
            let background: UIColor = scan == nil ? color : .clear
            pairing.backgroundColor = background
            pairing.underPageBackgroundColor = background
            pairing.scrollView.backgroundColor = background
        }
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
    }

    private static func color(_ rgb: Int) -> UIColor {
        UIColor(red: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                blue: CGFloat(rgb & 255) / 255, alpha: 1)
    }

    private func followKeyboard() {
        keyboardTop.isUserInteractionEnabled = false
        keyboardTop.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(keyboardTop)
        NSLayoutConstraint.activate([
            keyboardTop.topAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            keyboardTop.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            keyboardTop.widthAnchor.constraint(equalToConstant: 1),
            keyboardTop.heightAnchor.constraint(equalToConstant: 1),
        ])
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(keyboardMoves),
                           name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        center.addObserver(self, selector: #selector(keyboardSettled),
                           name: UIResponder.keyboardDidChangeFrameNotification, object: nil)
    }

    /// Matter's page makes the keyboard's room itself, and moves its field with it. Where it doesn't, the
    /// room comes off its height at once (`tellKeyboard`), and is back before the keyboard goes.
    @objc private func keyboardMoves(_ note: Notification) {
        guard let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        keyboardEnd = max(0, view.bounds.maxY - view.convert(end, from: nil).minY)
        let given = -(matterFoot?.constant ?? 0)
        matterFoot?.constant = -keyboardRoom(given: given, next: keyboardEnd, followed: pairing == nil)
        // A motion that begins starts on the layer's own clock.
        keyboardTop.layer.timeOffset = 0
        keyboardCame = false
        // Under pairing, the keyboard is pairing's own: Matter's page follows none.
        guard pairing == nil, keyboardFrames == nil else { return }
        keyboardFrames = CADisplayLink(target: self, selector: #selector(keyboardFrame))
        keyboardFrames?.add(to: .main, forMode: .common)
    }

    /// Core Animation gives a motion its start as it commits it. On a clock moved before that, it starts later by as much.
    private var keyboardBegun: Bool {
        let layer = keyboardTop.layer
        return (layer.animationKeys() ?? []).allSatisfy { layer.animation(forKey: $0)?.beginTime != 0 }
    }

    @objc private func keyboardFrame(_ link: CADisplayLink) {
        // The page draws what it hears two frames later: its layer's clock says where the keyboard will be then.
        keyboardTop.layer.timeOffset = keyboardBegun ? 2 * link.duration : 0
        tellKeyboard((keyboardTop.layer.presentation() ?? keyboardTop.layer).frame.minY, moving: true)
        if keyboardCame, keyboardStill { settleKeyboard() }
    }

    private var keyboardStill: Bool { (keyboardTop.layer.animationKeys() ?? []).isEmpty }

    /// Turned back midway, or let go by a finger, it can be said to have come while it still moves.
    @objc private func keyboardSettled() {
        keyboardCame = true
        if keyboardStill { settleKeyboard() }
    }

    /// Asks for no more frames, and tells the page where the keyboard comes to rest: gone, under pairing.
    private func settleKeyboard() {
        keyboardFrames?.invalidate()
        keyboardFrames = nil
        keyboardTop.layer.timeOffset = 0
        view.layoutIfNeeded()
        tellKeyboard(pairing == nil ? keyboardTop.frame.minY : view.bounds.maxY, moving: false)
    }

    /// Under a finger the keyboard moves with no notice of it: only its layout guide says where it is.
    private func keyboardDragged() {
        let top = keyboardTop.frame.minY
        guard pairing == nil, keyboardFrames == nil, keyboardStill, top != keyboardTold else { return }
        tellKeyboard(top, moving: view.bounds.maxY - top != keyboardEnd)
    }

    private func tellKeyboard(_ top: CGFloat, moving: Bool) {
        keyboardTold = top
        let script = keyboardAt(height: max(0, view.bounds.maxY - top), page: view.bounds.height,
                                end: moving ? keyboardEnd : nil)
        matter?.evaluateJavaScript(script) { [weak self] follows, _ in
            guard let self, pairing == nil, follows as? Bool != true, let matterFoot else { return }
            matterFoot.constant = min(matterFoot.constant, -keyboardEnd)
        }
    }

    /// WebKit scrolls a web view under the keyboard to show the field. The page keeps it in sight itself.
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if keyboardEnd > 0, scrollView.contentOffset != .zero { scrollView.contentOffset = .zero }
    }

    private func browser(_ handler: SchemeHandler) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(handler, forURLScheme: ServedOrigin.scheme)
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.userContentController.addScriptMessageHandler(Receiver(self), contentWorld: .page, name: "matterPhone")
        let browser = PageView(frame: .zero, configuration: configuration)
        browser.navigationDelegate = self
        browser.isOpaque = false
        browser.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        browser.isInspectable = true
        #endif
        view.addSubview(browser)
        if startupMark.superview != nil { view.bringSubviewToFront(startupMark) }
        browser.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            browser.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            browser.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            browser.topAnchor.constraint(equalTo: view.topAnchor),
        ])
        return browser
    }

    private func installBridge(_ browser: WKWebView) {
        guard let source else { return }
        let controller = browser.configuration.userContentController
        controller.removeAllUserScripts()
        controller.addUserScript(WKUserScript(source: source(phonePath.online), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    private static let pairingPath = SchemeHandler.pairingPath
    private static let pageURL = URL(string: ServedOrigin.matter.address + "/")!
    private static let pairingURL = URL(string: ServedOrigin.matter.address + pairingPath)!

    private var welcomeWire: [String: Any] {
        var value = welcome.wire
        value["returnToPage"] = matter != nil && page != nil
        value["pasteBack"] = true
        #if DEBUG
        if preview?.state == "keyboard" { value["keyboardPreview"] = true }
        #endif
        value["mode"] = pairingMode
        return value
    }

    private func present(_ state: Welcome) {
        if workStopped { return }
        welcome = state
        if pairing == nil {
            matter?.endEditing(true)
            let browser = browser(SchemeHandler(.pairing(resources.appendingPathComponent("pairing"))))
            browser.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor).isActive = true
            pairing = browser
            settleKeyboard()
            matter?.accessibilityElementsHidden = true
            paint()
            installBridge(browser)
            browser.load(URLRequest(url: Self.pairingURL))
        } else {
            paint()
            if welcomeReady { update(pairing, welcomeWire) }
        }
    }

    private func update(_ browser: WKWebView?, _ value: [String: Any]) {
        browser?.callAsyncJavaScript("window.__matterPhoneUpdate?.(view)", arguments: ["view": value], in: nil, in: .page,
                                     completionHandler: nil)
    }

    private func updateNetwork(_ path: NWPath) {
        client?.networkChanged()
        transport.networkChanged()
        matterHandler?.networkChanged()
        let last = phonePath
        let links: Set<NWInterface.InterfaceType> = [.wifi, .cellular, .wiredEthernet, .other]
        phonePath = PhonePath(
            online: path.status == .satisfied,
            links: links.filter(path.usesInterfaceType),
            interfaces: Set(path.availableInterfaces.map(\.name))
        )
        let moved = phonePath.moved(from: last)
        guard !workStopped, moved || phonePath.online != last.online else { return }
        matter?.callAsyncJavaScript("window.__matterPhoneNetwork?.(online, moved)",
                                    arguments: ["online": phonePath.online, "moved": moved], in: nil, in: .page,
                                    completionHandler: nil)
        if phonePath.online && !last.online && page != nil && !forcedPreview && startFailure == nil {
            refreshAgain = true
            refresh()
        }
    }

    private func renamed(_ record: Paired, to name: String) {
        if (try? sessions.rename(record, to: name)) == true {
            update(matter, sessions.snapshot)
        }
    }

    private func closePairing() {
        cancelScan()
        pairing?.endEditing(true)
        pairing?.configuration.userContentController.removeScriptMessageHandler(forName: "matterPhone", contentWorld: .page)
        pairing?.stopLoading()
        pairing?.removeFromSuperview()
        pairing = nil
        if matterPainted { startupMark.removeFromSuperview() }
        matter?.accessibilityElementsHidden = false
        welcomeReady = false
        pairingOpenForPage = false
        let replies = pairReplies
        pairReplies.removeAll()
        for reply in replies { reply(["value": NSNull()], nil) }
        paint()
    }

    private func makeMatter() -> WKWebView {
        let handler = SchemeHandler(.page(file: { [weak self] in self?.page?.file($0) }, forward: { [weak self] path, asked, query in
            try self?.forward(path, query: query, method: asked.httpMethod ?? "GET", headers: asked.allHTTPHeaderFields ?? [:])
        }), keeping: keptAnswers, refused: { [weak self] record in try await self?.refused(record) })
        matterHandler = handler
        let browser = browser(handler)
        browser.scrollView.delegate = self
        matterFoot = browser.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        matterFoot?.isActive = true
        return browser
    }

    private func forward(_ path: ComputerPath, query: String?, method: String,
                         headers: [String: String] = [:]) throws -> SchemeHandler.Forward? {
        guard !workStopped, page != nil, let client = documentClient, discardingAnswers[path.id] == nil,
              let record = sessions.find(path.id), record.session != nil else { return nil }
        let request = try client.forward(record, path: path, method: method, query: query, headers: headers)
        return SchemeHandler.Forward(request: request, record: record) {
            try await client.checkNetwork(request, computer: record.computer.name)
        }
    }

    private func endMatterRequests() {
        documentClient = client?.connectionAttempt()
        shareTask?.cancel()
        matterHandler?.close()
    }

    private func show(_ kept: KeptPage) {
        guard !workStopped, pageDocument.show(kept) else { return }
        endMatterRequests()
        let browser = matter ?? makeMatter()
        matter = browser
        matterPainted = false
        bare = false
        browser.stopLoading()
        paint()
        installBridge(browser)
        loading = browser.load(URLRequest(url: Self.pageURL, cachePolicy: .reloadIgnoringLocalCacheData))
        if let pairing {
            view.bringSubviewToFront(pairing)
            if startupMark.superview != nil { view.bringSubviewToFront(startupMark) }
        }
    }

    private func refresh(retryingStartup: Bool = false) {
        guard !workStopped, !forcedPreview, startFailure == nil, !resetInProgress,
              let cache, let client else { return }
        if retryingStartup { retryRequested = true }
        guard !pairingOpenForPage, pairingAttempt == nil, !wantsScanner, scan == nil else { refreshAgain = true; return }
        guard refreshTask == nil else { return }
        let retry = retryRequested ? pageDocument.retryPage : nil
        let attempt = client.connectionAttempt()
        refreshAgain = false
        retryRequested = false
        refreshReplies.append(contentsOf: nextRefreshReplies)
        nextRefreshReplies.removeAll()
        refreshTask = Task {
            defer {
                refreshTask = nil
                if !Task.isCancelled { finishRefreshReplies() }
                if refreshAgain || retryRequested { refresh() }
            }
            do {
                let records = try sessions.all()
                if !readCache {
                    let waiting = Task {
                        try await Task.sleep(for: .milliseconds(400))
                        if startupMark.superview != nil { present(.checking) }
                    }
                    defer { waiting.cancel() }
                    let kept: KeptPage?
                    do { kept = try await cache.lastShown() }
                    catch let failure as PhoneFailure where failure.code == .pageUnreadable { kept = nil }
                    let fingerprints = Set(records.compactMap(\.page) + [kept?.inventory.page].compactMap { $0 })
                    try await cache.prune(keeping: fingerprints, removeInterrupted: true)
                    try Task.checkCancellation()
                    if let kept { show(kept) }
                    readCache = true
                }
                try Task.checkCancellation()
                guard !records.isEmpty else {
                    if page == nil {
                        if let retry { show(retry) }
                        else { present(.pair()) }
                    }
                    return
                }
                if page == nil { present(.probing) }
                try await probe(records, attempt, cache, retry: retry)
            } catch {
                guard !Task.isCancelled, !pairingOpenForPage, page == nil else { return }
                let failure = error as? PhoneFailure ?? PhoneFailure(.pageUnreadable)
                present(.pair(failure, retry: failure.code != .storeUnreadable))
            }
        }
    }

    private func finishRefreshReplies() {
        let replies = refreshReplies
        refreshReplies.removeAll()
        for reply in replies { reply(["value": NSNull()], nil) }
    }

    private struct Offer {
        let record: Paired
        let list: PageList
        let name: String
    }

    private func probe(_ records: [Paired], _ client: ComputerProtocol, _ cache: PageCache,
                       retry: KeptPage?) async throws {
        let shown = page?.inventory.page
        var available: [Int: Offer] = [:]
        var problems: [Int: (Paired, PhoneFailure)] = [:]
        let opened = try await withThrowingTaskGroup(of: (Int, Result<Offer, PhoneFailure>).self) { group in
            var pending = Set(records.indices)
            for (rank, record) in records.enumerated() {
                group.addTask {
                    do {
                        let (list, name) = try await client.availablePage(record)
                        return (rank, .success(Offer(record: record, list: list, name: name)))
                    } catch {
                        return (rank, .failure(error as? PhoneFailure ?? PhoneFailure(.answeredWrong, record.computer.name)))
                    }
                }
            }
            for try await (rank, result) in group {
                try Task.checkCancellation()
                pending.remove(rank)
                let record = records[rank]
                switch result {
                case .success(let offer):
                    if sessions.isCurrent(record) {
                        _ = try? sessions.remember(offer.list.page, for: record)
                        available[rank] = offer
                    }
                case .failure(let failure):
                    if sessions.isCurrent(record) || sessions.isRefused(record) { problems[rank] = (record, failure) }
                }
                if shown == nil, let chosen = firstPageReady(available.filter { sessions.isCurrent($0.value.record) },
                                                             pending: pending) {
                    let chosenRank = available.first { $0.value.record.computer.id == chosen.record.computer.id }?.key
                    do {
                        // Publish before the group joins the lower-ranked tasks.
                        try await choose(chosen, client, cache)
                        group.cancelAll()
                        return true
                    } catch let failure as PhoneFailure {
                        if let chosenRank {
                            problems[chosenRank] = (chosen.record, failure)
                            available.removeValue(forKey: chosenRank)
                        }
                    }
                }
            }
            return false
        }
        if opened { return }
        try Task.checkCancellation()
        let current = available.filter { sessions.isCurrent($0.value.record) }
        if let chosen = pageToShow(shown, current, page: { $0.list.page }) {
            let candidates = [chosen] + current.sorted(by: { $0.key < $1.key })
                .map(\.value).filter { $0.record.computer.id != chosen.record.computer.id }
            var lastFailure: PhoneFailure?
            var lastRecord = chosen.record
            for candidate in candidates {
                if candidate.list.page == page?.inventory.page { return }
                do {
                    try await choose(candidate, client, cache)
                    return
                } catch let failure as PhoneFailure {
                    lastFailure = failure
                    lastRecord = candidate.record
                }
            }
            if let lastFailure {
                if shown == nil && lastFailure.code.sessionRefused {
                    present(.pair(lastFailure, retry: false, forget: lastRecord.computer.id))
                    return
                }
                throw lastFailure
            }
        } else if shown != nil {
            return
        } else if let retry {
            show(retry)
        } else {
            let ordered = problems.sorted(by: { $0.key < $1.key }).map(\.value)
                .filter { sessions.isCurrent($0.0) || sessions.isRefused($0.0) }
            if let (record, failure) = ordered.first(where: { !$0.1.code.sessionRefused }) ?? ordered.first {
                let forget = failure.code.sessionRefused ? record.computer.id : nil
                present(.pair(failure, retry: forget == nil, forget: forget))
            } else if page == nil {
                present(.pair())
            }
        }
    }

    private func choose(_ offer: Offer, _ client: ComputerProtocol, _ cache: PageCache) async throws {
        let record = offer.record
        let list = offer.list
        let name = offer.name
        do {
            let kept = try await cache.prepare(
                list, from: record.computer.origin,
                fetch: { path, method in try await client.pageFile(record, path, method: method) },
                progress: { [weak self] percent in self?.getting(name, percent) },
                bundle: { page, files in try await client.pageBundle(record, page: page, files: files) },
                validate: {
                    let current = try await client.inventory(record, name: name)
                    guard current.build == list.build, current.page == list.page else {
                        throw PhoneFailure(.pageUnreadable, name)
                    }
                }
            )
            try Task.checkCancellation()
            try sessions.requireCurrent(record)
            guard !pairingOpenForPage else { refreshAgain = true; return }
            finishRefreshReplies()
            show(kept)
        } catch let failure as PhoneFailure where failure.code == .notAdded {
            refreshAgain = true
        } catch let failure as PhoneFailure {
            throw PhoneFailure(failure.code, failure.computer ?? name)
        } catch {
            throw PhoneFailure(.pageUnreadable, name)
        }
    }

    private func getting(_ name: String, _ percent: Int) {
        if page == nil, !Task.isCancelled { present(.getting(name, percent)) }
    }

    private func pair(_ raw: String, fromCamera: Bool = false) {
        guard !forcedPreview, startFailure == nil, pairingAttempt == nil, !resetInProgress,
              page != nil || refreshTask == nil, let client else { return }
        let attempt = UUID()
        pairingAttempt = attempt
        pairingFromCamera = fromCamera
        let code = String(format: "%04d", Int.random(in: 0..<10_000))
        let phone = UIDevice.current.name
        pairing?.endEditing(true)
        present(.reaching)
        pairTask = Task {
            do {
                let link = try await client.readLink(raw)
                try Task.checkCancellation()
                try await sessions.checkOrigin(link.origin, using: client)
                let accepted = try await client.pair(link, code: code, device: phone) {
                    if pairingAttempt == attempt { present(.waiting(code)) }
                }
                guard pairingAttempt == attempt, !Task.isCancelled else { return }
                try sessions.add(accepted)
                haptic(.done)
                pairingAttempt = nil
                pairTask = nil
                update(matter, sessions.snapshot)
                if page != nil { closePairing() }
                refresh()
            } catch {
                guard pairingAttempt == attempt, !Task.isCancelled else { return }
                pairingAttempt = nil
                pairTask = nil
                let failure = error as? PhoneFailure ?? PhoneFailure(.answeredWrong)
                haptic(.ask)
                present(fromCamera ? .pair(failure) : .paste(failure))
            }
        }
    }

    private func cancelPair() {
        guard pairingAttempt != nil else { return }
        pairingAttempt = nil
        pairTask?.cancel()
        pairTask = nil
        present(pairingFromCamera ? .pair() : .paste())
    }

    private func startScan() {
        guard !wantsScanner, scan == nil else { return }
        #if targetEnvironment(simulator)
        present(.pair(PhoneFailure(.cameraUnavailable)))
        #else
        wantsScanner = true
        Task {
            let status = AVCaptureDevice.authorizationStatus(for: .video)
            let allowed = status == .notDetermined ? await AVCaptureDevice.requestAccess(for: .video) : status == .authorized
            guard wantsScanner, pairing != nil, !workStopped else { return }
            wantsScanner = false
            guard allowed else { present(.pair(PhoneFailure(.cameraDenied))); return }
            openScanner()
        }
        #endif
    }

    #if !targetEnvironment(simulator)
    private func openScanner() {
        guard let pairing, let scanner = Scanner(camera: .video) else {
            present(.pair(PhoneFailure(.cameraUnavailable)))
            return
        }
        scan = scanner
        scanner.preview.frame = view.bounds
        if let orientation = view.window?.windowScene?.interfaceOrientation {
            scanner.orient(orientation)
        }
        view.layer.insertSublayer(scanner.preview, below: pairing.layer)
        scanner.scanned = { [weak self] code in
            self?.cancelScan()
            self?.pair(code, fromCamera: true)
        }
        scanner.failed = { [weak self] in
            self?.cancelScan()
            self?.present(.pair(PhoneFailure(.cameraUnavailable)))
        }
        present(.scanner(torch: scanner.hasTorch, on: false))
        scanner.start()
    }
    #endif

    private func cancelScan() {
        wantsScanner = false
        scan?.stop()
        scan = nil
    }

    private func reset() {
        guard !resetInProgress, refreshTask == nil, (try? sessions.all()) == nil, let cache else { return }
        resetInProgress = true
        Task {
            defer { resetInProgress = false }
            do {
                try await cache.reset()
                try await keptAnswers.reset()
                try sessions.reset()
                endMatterRequests()
                pageDocument.close()
                matter?.stopLoading()
                matter?.removeFromSuperview()
                matter = nil
                matterHandler = nil
                present(.pair())
            } catch { present(.resetFailed) }
        }
    }

    /// Removes it here, and answers what it says of this phone's pairing there as that comes.
    private func remove(_ id: String) async throws -> Task<UnpairedThere, Never> {
        _ = try sessions.all()
        guard let record = sessions.find(id) else { throw PhoneFailure(.notAdded) }
        try await discardAnswers(for: id, then: {
            guard sessions.find(id) != nil else { throw PhoneFailure(.notAdded) }
            try sessions.remove(id)
            // The roster changes at once; the answer waits for what the computer says.
            update(matter, sessions.snapshot)
        })
        let asking = Task { [client] in await client?.unpair(record) ?? .unconfirmed }
        if let cache {
            let fingerprints = Set(((try? sessions.all()) ?? []).compactMap(\.page) + [page?.inventory.page].compactMap { $0 })
            try? await cache.prune(keeping: fingerprints)
        }
        return asking
    }

    private func refused(_ record: Paired) async throws {
        guard sessions.isCurrent(record), record.session != nil else { return }
        try await discardAnswers(for: record.computer.id, beforeDrop: { try sessions.refuse(record) })
    }

    private func discardAnswers(for id: String, beforeDrop: () throws -> Void = {},
                                then finish: () throws -> Void = {}) async throws {
        discardingAnswers[id, default: 0] += 1
        defer {
            let remaining = discardingAnswers[id, default: 1] - 1
            discardingAnswers[id] = remaining == 0 ? nil : remaining
        }
        matterHandler?.discard(id)
        let revoked = Result { try beforeDrop() }
        do { try await keptAnswers.drop(id) }
        catch { throw PhoneFailure(.writeFailed) }
        try revoked.get()
        try finish()
    }

    private func haptic(_ kind: Haptic) {
        guard hapticInterval.take(at: ProcessInfo.processInfo.systemUptime) else { return }
        switch kind {
        case .tap: UISelectionFeedbackGenerator().selectionChanged()
        case .done: UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .ask: UINotificationFeedbackGenerator().notificationOccurred(.warning)
        }
    }

    private var canPresentShare: Bool {
        !workStopped && pairing == nil && loading == nil && presentedViewController == nil &&
        view.window?.windowScene?.activationState == .foregroundActive
    }

    private func share(_ item: ShareItem, opened: @escaping (Bool) -> Void) {
        guard !sharing, canPresentShare else { opened(false); return }
        sharing = true
        let fingerprint = page?.inventory.page
        shareTask = Task { [weak self] in
            guard let self else { opened(false); return }
            var directory: URL?
            defer { shareTask = nil }
            do {
                try Task.checkCancellation()
                let activityItem: Any
                switch item {
                case .text(let text): activityItem = text
                case .link(let url): activityItem = SharedLink(url)
                case .file(let address, let resource, let name):
                    let file = try await stageShareFile(address, resource, name: name)
                    directory = file.deletingLastPathComponent()
                    activityItem = file
                }
                try Task.checkCancellation()
                guard canPresentShare, page?.inventory.page == fingerprint else { throw CancellationError() }
                let sheet = UIActivityViewController(activityItems: [activityItem], applicationActivities: nil)
                sheet.popoverPresentationController?.sourceView = view
                sheet.popoverPresentationController?.sourceRect = CGRect(origin: CGPoint(x: view.bounds.midX, y: view.bounds.midY),
                                                                          size: .zero)
                sheet.completionWithItemsHandler = { [weak self, directory] _, _, _, _ in
                    if let directory { try? FileManager.default.removeItem(at: directory) }
                    self?.sharing = false
                }
                present(sheet, animated: true) { opened(true) }
            } catch {
                if let directory { try? FileManager.default.removeItem(at: directory) }
                sharing = false
                opened(false)
            }
        }
    }

    private func stageShareFile(_ address: ServedAddress, _ resource: ServedAddress.Resource, name: String) async throws -> URL {
        let directory = shareCache.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        let destination = directory.appending(component: name, directoryHint: .notDirectory)
        let fs = FileManager.default
        try fs.createDirectory(at: directory, withIntermediateDirectories: true)
        do {
            switch resource {
            case .kept(let path):
                guard let file = page?.file(path) else { throw URLError(.fileDoesNotExist) }
                try fs.copyItem(at: file.url, to: destination)
            case .computer(let target, let query):
                guard let handler = matterHandler, let transfer = try forward(target, query: query, method: "GET")
                else { throw PhoneFailure(.notAdded) }
                let download = handler.request(for: target.id) {
                    if let key = KeptAnswerKey(address),
                       let found = try? await self.keptAnswers.lookup(key, transfer.request),
                       let cached = found.answer, cached.status == 200 {
                        try Task.checkCancellation()
                        try self.sessions.requireCurrent(transfer.record)
                        try cached.body.write(to: destination)
                        return
                    }
                    try await transfer.checkNetwork()
                    let (file, answer) = try await self.transport.download(transfer.request)
                    defer { try? fs.removeItem(at: file) }
                    if answer.saysNotPaired {
                        try await self.refused(transfer.record)
                        throw PhoneFailure(.unpaired, transfer.record.computer.name)
                    }
                    guard answer.status == 200 else { throw PhoneFailure(.unreachable, transfer.record.computer.name) }
                    try Task.checkCancellation()
                    try self.sessions.requireCurrent(transfer.record)
                    try fs.moveItem(at: file, to: destination)
                }
                try await download.value
            }
            return destination
        } catch {
            try? fs.removeItem(at: directory)
            throw error
        }
    }

    fileprivate func receive(_ message: WKScriptMessage, reply: @escaping Reply) {
        guard let browser = message.webView, let url = message.frameInfo.request.url, ServedOrigin(url) == .matter,
              message.frameInfo.isMainFrame, let request = message.body as? [String: Any],
              let operation = request["op"] as? String, !workStopped else {
            reply(["failure": PhoneFailure(.webViewUnsupported).wire], nil)
            return
        }
        let path = url.path
        func ok(_ value: Any = NSNull()) { reply(["value": value], nil) }
        func fail(_ error: Error) { reply(["failure": (error as? PhoneFailure ?? PhoneFailure(.answeredWrong)).wire], nil) }

        if operation == "firstPaint",
           (browser === pairing && path == Self.pairingPath) || (browser === matter && path == "/" && page != nil) {
            if browser === matter { matterPainted = true }
            if browser === (pairing ?? matter) { startupMark.removeFromSuperview() }
            ok()
            return
        }
        if browser === pairing, path == Self.pairingPath {
            if operation == "welcome" { welcomeReady = true; ok(welcomeWire); return }
            #if DEBUG
            if operation == "previewReady", preview?.state == "keyboard" {
                ok()
                DispatchQueue.main.async { [weak browser] in
                    browser?.becomeFirstResponder()
                    browser?.evaluateJavaScript("document.querySelector('input[aria-label=\"Pairing link\"]').focus()", completionHandler: nil)
                }
                return
            }
            #endif
            if operation == "scan" { startScan(); ok(); return }
            guard !forcedPreview else { ok(); return }
            switch operation {
            case "pair": pair(request["link"] as? String ?? "")
            case "cancel":
                if scan != nil || wantsScanner { cancelScan(); present(.pair()) }
                else { cancelPair() }
            case "close":
                if page != nil, pairingAttempt == nil {
                    ok()
                    closePairing()
                    if refreshAgain { refresh() }
                    return
                }
            case "torch":
                if let scan {
                    if let on = try? scan.toggleTorch() { present(.scanner(torch: scan.hasTorch, on: on)) }
                    else { cancelScan(); present(.pair(PhoneFailure(.cameraUnavailable))) }
                }
            case "refresh": refresh(retryingStartup: true)
            case "reset": reset()
            case "forget":
                if !forgetting, let id = request["computer"] as? String, id == welcome.wire["forget"] as? String {
                    forgetting = true
                    Task {
                        defer { forgetting = false }
                        // Not waited for: the welcome screen says nothing of what the computer answers.
                        do { _ = try await remove(id); refresh() }
                        catch {
                            let still = sessions.find(id) != nil ? id : nil
                            present(.pair(error as? PhoneFailure ?? PhoneFailure(.writeFailed),
                                          retry: still == nil, forget: still))
                        }
                    }
                }
            default: fail(PhoneFailure(.webViewUnsupported)); return
            }
            ok()
            return
        }

        guard browser === matter, path == "/", page != nil, !forcedPreview
        else { fail(PhoneFailure(.webViewUnsupported)); return }
        switch operation {
        case "snapshot": ok(sessions.snapshot)
        case "refreshPage":
            guard startFailure == nil, !resetInProgress else { ok(); return }
            if refreshTask != nil || pairingOpenForPage || pairingAttempt != nil || wantsScanner || scan != nil {
                nextRefreshReplies.append(reply)
                refreshAgain = true
            } else {
                refreshReplies.append(reply)
                refresh()
            }
        case "pageStartFailed":
            ok()
            pageFailed()
        case "pair":
            refreshAgain = refreshTask != nil || refreshAgain
            refreshTask?.cancel()
            pairReplies.append(reply)
            if !pairingOpenForPage {
                pairingOpenForPage = true
                present(.pair())
            }
        case "remove":
            let id = request["computer"] as? String ?? ""
            Task {
                do { ok(["there": await (try await remove(id)).value.rawValue]) }
                catch { fail(error) }
            }
        case "ticket":
            do {
                _ = try sessions.all()
                guard let id = request["computer"] as? String, let record = sessions.find(id),
                      let client = documentClient, let handler = matterHandler else { throw PhoneFailure(.notAdded) }
                _ = try record.credential()
                guard discardingAnswers[id] == nil else { throw PhoneFailure(.notAdded) }
                _ = handler.request(for: id, {
                    try await client.ticket(record) {
                        try Task.checkCancellation()
                        try self.sessions.requireCurrent(record)
                    }
                }, reply: { answer in
                    switch answer {
                    case .success(let value): ok(value)
                    case .failure(let error): fail(error)
                    }
                })
            } catch { fail(error) }
        case "openExternal":
            guard let raw = request["url"] as? String else { ok(false); return }
            Task { ok(await openExternal(raw) { await UIApplication.shared.open($0) }) }
        case "network": ok(phonePath.online)
        case "haptic":
            if let raw = request["kind"] as? String, let kind = Haptic(rawValue: raw) { haptic(kind) }
            ok()
        case "bare":
            bare = request["on"] as? Bool == true
            ok()
        case "share":
            guard let fields = request["what"] as? [String: Any], let item = ShareItem(fields) else { ok(false); return }
            share(item) { ok($0) }
        case "paint":
            if let mode = request["mode"] as? String, mode == "light" || mode == "dark",
               let rgb = request["rgb"] as? Int, (0...0xffffff).contains(rgb) {
                pageMode = mode
                pageColor = Self.color(rgb)
                UserDefaults.standard.set(["mode": mode, "rgb": rgb], forKey: "lastPageAppearance")
                if pairing == nil { paint() }
            }
            ok()
        default: fail(PhoneFailure(.webViewUnsupported))
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if let frame = navigationAction.targetFrame, !frame.isMainFrame, webView === matter {
            decisionHandler(.allow)
            return
        }
        let isMatter = ServedOrigin(url) == .matter
        let path = url.path
        if webView === pairing, isMatter, path == Self.pairingPath { decisionHandler(.allow); return }
        if webView === matter, isMatter, path == "/", navigationAction.targetFrame != nil { decisionHandler(.allow); return }
        decisionHandler(.cancel)
        if webView === matter, navigationAction.navigationType == .linkActivated, let link = externalURL(url.absoluteString) {
            UIApplication.shared.open(link)
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if webView === matter {
            bare = false
            if navigation !== loading { endMatterRequests() }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView === matter, navigation === loading, let page, let cache {
            loading = nil
            if !pairingOpenForPage { closePairing() }
            let finishedPage = page
            Task {
                guard self.page?.inventory.page == finishedPage.inventory.page else { return }
                do {
                    try await cache.markShown(finishedPage)
                    if refreshTask == nil {
                        let known = try sessions.all().compactMap(\.page)
                        try await cache.prune(keeping: Set(known + [finishedPage.inventory.page]))
                    }
                } catch {
                    Self.log.warning("PHONE_PAGE_CACHE_MARK_FAILED")
                }
            }
        }
        #if DEBUG
        if webView === pairing, let preview {
            if preview.state == "scanner" {
                startScan()
            } else if preview.state == "reset-confirmation" {
                webView.evaluateJavaScript("document.querySelector('dialog').showModal()", completionHandler: nil)
            }
        }
        #endif
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard !workStopped else { return }
        if webView === (pairing ?? matter) { startupMark.removeFromSuperview() }
        if webView === matter {
            loading = nil
            pairReplies.removeAll()
            refreshReplies.removeAll()
            nextRefreshReplies.removeAll()
            if let kept = pageDocument.processTerminated() { show(kept) }
            else { endMatterRequests() }
        } else if webView === pairing {
            welcomeReady = false
            installBridge(webView)
            webView.load(URLRequest(url: Self.pairingURL))
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(webView, navigation, error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(webView, navigation, error)
    }

    private func failed(_ browser: WKWebView, _ navigation: WKNavigation?, _ error: Error) {
        if (error as? URLError)?.code == .cancelled ||
            (error as? WKError)?.code == .webContentProcessTerminated { return }
        if browser === matter, navigation === loading { pageFailed() }
        else if browser === pairing { nativeFailure() }
    }

    private func pageFailed() {
        Self.log.warning("PHONE_PAGE_UNREADABLE: Matter could not start its page.")
        startupMark.removeFromSuperview()
        loading = nil
        pairingOpenForPage = false
        pairReplies.removeAll()
        refreshReplies.removeAll()
        nextRefreshReplies.removeAll()
        endMatterRequests()
        pageDocument.failed()
        present(.pair(PhoneFailure(.pageUnreadable), retry: true))
    }

    private func nativeFailure() {
        startupMark.removeFromSuperview()
        let label = UILabel()
        label.text = "Matter couldn’t open. Rebuild the app and try again."
        label.numberOfLines = 0
        label.textColor = .label
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
            label.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -24),
            label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
    }
}

/// WebKit asks the web view for the bar over the keyboard, its arrows and Done. Matter shows none.
private final class PageView: WKWebView {
    /// A finger that drags down onto the keyboard takes it along. Each part of the page that scrolls has a scroll
    /// view of its own, made as it first has more than its room: the one under the finger is told as it comes down.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        for view in sequence(first: hit ?? self, next: \.superview) {
            (view as? UIScrollView)?.keyboardDismissMode = .interactive
        }
        return hit
    }

    override var inputAccessoryView: UIView? { nil }
}

private final class SharedLink: NSObject, UIActivityItemSource {
    private let url: URL

    init(_ url: URL) { self.url = url }

    func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any { url }

    func activityViewController(_ activityViewController: UIActivityViewController,
                                itemForActivityType activityType: UIActivity.ActivityType?) -> Any? { url }

    func activityViewControllerLinkMetadata(_ activityViewController: UIActivityViewController) -> LPLinkMetadata? {
        // Supply the preview locally so the sheet need not look up the URL.
        let metadata = LPLinkMetadata()
        metadata.originalURL = url
        metadata.url = url
        metadata.title = url.absoluteString
        return metadata
    }
}

@MainActor
private final class Receiver: NSObject, WKScriptMessageHandlerWithReply {
    private weak var shell: Shell?

    init(_ shell: Shell) { self.shell = shell }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let shell else { replyHandler(["failure": PhoneFailure(.webViewUnsupported).wire], nil); return }
        shell.receive(message, reply: replyHandler)
    }
}
