import Foundation
import WebKit
import XCTest

final class KeptAnswersTests: XCTestCase {
    private let computer = "91024d6a-f62c-4e29-94c1-93dd81f7edc8"
    private let other = "20024d6a-f62c-4e29-94c1-93dd81f7edc8"
    private let immutable = ["cache-control": "max-age=31536000, Immutable", "content-length": "6"]
    private let bytes = Data("abcdef".utf8)
    private let reloadHeaders = [
        "If-None-Match": #""rev""#,
        "If-Modified-Since": "Sun, 06 Nov 1994 08:49:37 GMT",
        "Cache-Control": "no-cache",
    ]

    private func key(_ origin: String = "matter", path: String = "/bundle.js", _ id: String? = nil) throws -> KeptAnswerKey {
        let address = try XCTUnwrap(ServedAddress(URL(string: "matter-phone://\(origin)/computers/\(id ?? computer)\(path)")!))
        return try XCTUnwrap(KeptAnswerKey(address))
    }

    private func ask(_ method: String = "GET", _ headers: [String: String] = [:]) -> URLRequest {
        var request = URLRequest(url: URL(string: "matter-phone://matter/fixture")!)
        request.httpMethod = method
        request.allHTTPHeaderFields = headers
        return request
    }

    private func captured(_ headers: [String: String]? = nil) throws -> KeptAnswer {
        var capture = try XCTUnwrap(KeptAnswerCapture(ask(), status: 200, headers: headers ?? immutable))
        capture.append(bytes)
        return try XCTUnwrap(capture.complete(error: nil))
    }

    private func folder() throws -> URL {
        let base = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: false)
        addTeardownBlock { try FileManager.default.removeItem(at: base) }
        return base
    }

    func testOnlyGETCanBeKept() {
        XCTAssertNil(KeptAnswerCapture(ask("HEAD"), status: 200, headers: immutable))
        XCTAssertNil(KeptAnswerCapture(ask("POST"), status: 200, headers: immutable))
    }

    func testRangeCannotBeKept() {
        XCTAssertNil(KeptAnswerCapture(ask("GET", ["Range": "bytes=0-1"]), status: 200, headers: immutable))
        XCTAssertNil(KeptAnswerCapture(ask("GET", ["If-Range": #""rev""#]), status: 200, headers: immutable))
    }

    func testWholeImmutableAnswersCanBeKeptOnReload() {
        for (name, value) in reloadHeaders {
            var capture = KeptAnswerCapture(ask("GET", [name: value]), status: 200, headers: immutable)
            capture?.append(bytes)
            XCTAssertEqual(capture?.complete(error: nil)?.body, bytes, name)
        }
    }

    func testOnly200CanBeKept() {
        for status in [201, 206, 304, 404] {
            XCTAssertNil(KeptAnswerCapture(ask(), status: status, headers: immutable))
        }
    }

    func testRequiresAnImmutableDirective() {
        for value in ["max-age=3600", "x-immutable", "x=\"a, immutable, b\"", "immutable=true"] {
            XCTAssertNil(KeptAnswerCapture(ask(), status: 200, headers: ["cache-control": value]), value)
        }
        XCTAssertNotNil(KeptAnswerCapture(ask(), status: 200, headers: ["cache-control": "x=\"a, no-store, b\", immutable"]))
    }

    func testNoStoreOverridesImmutable() {
        XCTAssertNil(KeptAnswerCapture(ask(), status: 200, headers: ["cache-control": "immutable, No-Store"]))
    }

    func testCompletionRejectsInterruptionAndLengthMismatch() throws {
        var capture = try XCTUnwrap(KeptAnswerCapture(ask(), status: 200, headers: immutable))
        capture.append(bytes.prefix(3))
        XCTAssertNil(capture.complete(error: nil))
        capture.append(bytes.suffix(3))
        XCTAssertNil(capture.complete(error: URLError(.networkConnectionLost)))
        XCTAssertEqual(capture.complete(error: nil)?.body, bytes)
        capture.append(Data([0]))
        XCTAssertNil(capture.complete(error: nil))
        XCTAssertNil(KeptAnswerCapture(ask(), status: 200, headers: ["cache-control": "immutable", "content-length": "invalid"]))
    }

    func testUnstatedLengthAndSingleAnswerLimit() throws {
        let maximum = 16 * 1024 * 1024
        XCTAssertNil(KeptAnswerCapture(ask(), status: 200, headers: [
            "cache-control": "immutable", "content-length": String(maximum + 1),
        ]))
        var capture = try XCTUnwrap(KeptAnswerCapture(ask(), status: 200, headers: ["cache-control": "immutable"]))
        capture.append(Data(count: maximum))
        XCTAssertEqual(capture.complete(error: nil)?.body.count, maximum)
        capture.append(Data([0]))
        XCTAssertNil(capture.complete(error: nil))
    }

    func testKeyKeepsOriginComputerPathAndExactQuery() throws {
        let base = try key(path: "/bundle.js?q=%2F&x=1")
        let distinct = [
            try key("files", path: "/bundle.js?q=%2F&x=1"), try key("mcp-apps", path: "/bundle.js?q=%2F&x=1"),
            try key(path: "/bundle.js?q=%2F&x=1", other), try key(path: "/other.js?q=%2F&x=1"),
            try key(path: "/bundle.js?q=%2f&x=1"), try key(path: "/bundle.js?x=1&q=%2F"), try key(),
            try key(path: "/bundle.js?"),
        ]
        XCTAssertEqual(base, try key(path: "/bundle.js?q=%2F&x=1"))
        XCTAssertEqual(Set([base] + distinct).count, distinct.count + 1)
    }

    func testOldestEntriesLeaveUntilTheNewFileFits() {
        func entry(_ name: String, _ date: TimeInterval, _ size: Int) -> KeptAnswerFile {
            KeptAnswerFile(url: URL(fileURLWithPath: "/\(name)"), size: size, used: Date(timeIntervalSince1970: date))
        }
        let hot = entry("hot", 30, 7)
        let old = entry("old", 10, 6)
        let cooler = entry("cooler", 20, 4)
        XCTAssertEqual(keptAnswerEvictions([hot, old, cooler], fitting: 8, limit: 20), [old.url])
        XCTAssertEqual(keptAnswerEvictions([hot, old, cooler], fitting: 10, limit: 20), [old.url, cooler.url])
    }

    func testAWholeAnswerSurvivesReopenWithItsHeaders() async throws {
        let base = try folder()
        let store = KeptAnswers(base: base)
        let address = try key()
        let first = try await store.lookup(address, ask())
        let lease = try XCTUnwrap(first.lease)
        XCTAssertNil(first.answer)
        var capture = try XCTUnwrap(KeptAnswerCapture(ask(), status: 200, headers: immutable))
        capture.append(bytes.prefix(1))
        XCTAssertNil(capture.complete(error: nil))
        let whileReceiving = try await KeptAnswers(base: base).lookup(address, ask())
        XCTAssertNil(whileReceiving.answer)
        capture.append(bytes.dropFirst())
        let answer = try XCTUnwrap(capture.complete(error: nil))
        try await store.keep(answer, with: lease)
        let reopened = KeptAnswers(base: base)
        let found = try await reopened.lookup(address, ask())
        XCTAssertEqual(found.answer?.status, 200)
        XCTAssertEqual(found.answer?.headers, immutable)
        XCTAssertEqual(found.answer?.body, bytes)
        let head = try await reopened.lookup(address, ask("HEAD"))
        XCTAssertEqual(head.answer?.headers, immutable)
        XCTAssertEqual(head.answer?.body, Data())
    }

    func testNoStoreBodyIsNeverAvailableFromDisk() async throws {
        let store = KeptAnswers(base: try folder())
        let address = try key("files")
        let first = try await store.lookup(address, ask())
        var capture = KeptAnswerCapture(ask(), status: 200, headers: ["cache-control": "immutable, no-store"])
        XCTAssertNil(capture)
        capture?.append(bytes)
        if let answer = capture?.complete(error: nil) { try await store.keep(answer, with: XCTUnwrap(first.lease)) }
        let next = try await store.lookup(address, ask())
        XCTAssertNil(next.answer)
    }

    func testRangesReadFromTheKeptAnswer() async throws {
        let store = KeptAnswers(base: try folder())
        let address = try key()
        let first = try await store.lookup(address, ask())
        let headers = immutable.merging(["etag": #"W/"rev""#]) { _, tag in tag }
        try await store.keep(captured(headers), with: XCTUnwrap(first.lease))
        for (range, expected, contentRange) in [
            ("bytes=1-2", "bc", "bytes 1-2/6"), ("bytes=4-", "ef", "bytes 4-5/6"),
            ("bytes=-3", "def", "bytes 3-5/6"), ("bytes=3-20", "def", "bytes 3-5/6"),
        ] {
            let hit = try await store.lookup(address, ask("GET", ["Range": range])).answer
            XCTAssertEqual(hit?.status, 206)
            XCTAssertEqual(hit?.headers["content-range"], contentRange)
            XCTAssertEqual(hit?.headers["content-length"], String(expected.utf8.count))
            XCTAssertEqual(hit?.body, Data(expected.utf8))
        }
        for headers in [["Range": "bytes=0-1,3-4"], ["Range": "bytes=6-"]] {
            let uncertain = try await store.lookup(address, ask("GET", headers))
            XCTAssertNil(uncertain.answer)
        }
    }

    func testReloadHeadersReadTheWholeKeptAnswer() async throws {
        let base = try folder()
        let store = KeptAnswers(base: base)
        let address = try key()
        let first = try await store.lookup(address, ask())
        let headers = immutable.merging(["etag": #""rev""#]) { _, tag in tag }
        try await store.keep(captured(headers), with: XCTUnwrap(first.lease))

        let reopened = KeptAnswers(base: base)
        for (name, value) in reloadHeaders {
            let hit = try await reopened.lookup(address, ask("GET", [name: value])).answer
            XCTAssertEqual(hit?.status, 200, name)
            XCTAssertEqual(hit?.headers, headers, name)
            XCTAssertEqual(hit?.body, bytes, name)
        }
    }

    func testIfRangeDecidesWhetherToReadTheKeptSpanOnReload() async throws {
        let store = KeptAnswers(base: try folder())
        let address = try key()
        let first = try await store.lookup(address, ask())
        let tag = #""rev""#
        let headers = immutable.merging(["etag": tag]) { _, tag in tag }
        try await store.keep(captured(headers), with: XCTUnwrap(first.lease))

        let partial = try await store.lookup(address, ask("GET", [
            "Range": "bytes=1-2", "If-Range": tag, "If-None-Match": tag,
        ])).answer
        XCTAssertEqual(partial?.status, 206)
        XCTAssertEqual(partial?.headers["content-range"], "bytes 1-2/6")
        XCTAssertEqual(partial?.body, Data("bc".utf8))

        let whole = try await store.lookup(address, ask("GET", [
            "Range": "bytes=1-2", "If-Range": #""other""#, "If-None-Match": tag,
        ])).answer
        XCTAssertEqual(whole?.status, 200)
        XCTAssertEqual(whole?.headers, headers)
        XCTAssertEqual(whole?.body, bytes)
    }

    @MainActor
    func testMissingPairingDocumentFailsTheNavigation() throws {
        let handler = SchemeHandler(.pairing(try folder()))
        let document = SchemeReply(url: URL(string: "matter-phone://matter/pairing/index.html")!)
        let style = SchemeReply(url: URL(string: "matter-phone://matter/pairing/pairing.css")!)

        handler.serve(document)
        handler.serve(style)

        XCTAssertEqual(document.outcome, .failed(.fileDoesNotExist))
        XCTAssertEqual(style.outcome, .finished(404))
    }

    @MainActor
    func testUnreadableKeptDocumentFailsTheNavigation() throws {
        let file = CachedFile(url: try folder().appending(path: "index.html"), headers: [:])
        let handler = SchemeHandler(.page(file: { _ in file }, forward: { _, _, _ in nil }))
        let document = SchemeReply(url: URL(string: "matter-phone://matter/")!)

        handler.serve(document)

        XCTAssertEqual(document.outcome, .failed(.badServerResponse))
    }

    @MainActor
    func testRemovingComputerSettlesItsLiveTransfer() async throws {
        let origin = try PairLink("https://computer.test/pair#example").origin
        let record = Paired(computer: Computer(id: computer, name: "Studio", origin: origin),
                            session: String(repeating: "x", count: 43))
        let configuration = privateSession()
        configuration.protocolClasses = [SlowFile.self]
        let upstream = URL(string: "http://127.0.0.1/file")!
        let handler = SchemeHandler(.page(file: { _ in nil }, forward: { _, _, _ in
            SchemeHandler.Forward(request: URLRequest(url: upstream), record: record) {
                try await ComputerNetwork().check(upstream.host())
            }
        }), configuration: configuration)
        defer { handler.close() }
        let stopped = expectation(forNotification: SlowFile.stopped, object: nil) { ($0.object as? URL) == upstream }
        let started = expectation(description: "WebKit received streaming headers")
        let task = StreamingTask(url: URL(string: "matter-phone://files/computers/\(computer)/file")!) {
            started.fulfill()
        }
        handler.serve(task)
        await fulfillment(of: [started], timeout: 5)

        handler.discard(computer)

        XCTAssertEqual(task.failure, .cancelled)
        if task.failure == .cancelled { await fulfillment(of: [stopped], timeout: 5) }
    }

    func testDropKeepsOtherComputersAndRejectsLateWriters() async throws {
        let base = try folder()
        let store = KeptAnswers(base: base)
        let first = try key()
        let second = try key(path: "/other.js")
        let unrelated = try key("matter", path: "/bundle.js", other)
        let firstLease = try await store.lookup(first, ask()).lease
        let lateLease = try await store.lookup(second, ask()).lease
        let unrelatedLease = try await store.lookup(unrelated, ask()).lease
        let answer = try captured()
        try await store.keep(answer, with: XCTUnwrap(firstLease))
        try await store.keep(answer, with: XCTUnwrap(unrelatedLease))
        try await store.drop(computer)
        try await store.keep(answer, with: XCTUnwrap(lateLease))
        let reopened = KeptAnswers(base: base)
        let removed = try await reopened.lookup(first, ask())
        let late = try await reopened.lookup(second, ask())
        let kept = try await reopened.lookup(unrelated, ask())
        XCTAssertNil(removed.answer)
        XCTAssertNil(late.answer)
        XCTAssertEqual(kept.answer?.body, bytes)
    }
}

@MainActor
private final class SchemeReply: NSObject, @preconcurrency WKURLSchemeTask {
    enum Outcome: Equatable {
        case failed(URLError.Code)
        case finished(Int?)
    }

    let request: URLRequest
    private var status: Int?
    private(set) var outcome: Outcome?

    init(url: URL) { request = URLRequest(url: url) }

    func didReceive(_ response: URLResponse) { status = (response as? HTTPURLResponse)?.statusCode }
    func didReceive(_ data: Data) {}
    func didFinish() { outcome = .finished(status) }
    func didFailWithError(_ error: Error) { outcome = .failed((error as? URLError)?.code ?? .unknown) }
}

/// Sends headers, then keeps the read open until the session stops it.
private final class SlowFile: URLProtocol {
    static let stopped = Notification.Name("SlowFileStopped")

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let headers = ["Content-Type": "application/octet-stream", "Content-Length": "65536"]
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(repeating: 7, count: 32768))
    }

    override func stopLoading() {
        NotificationCenter.default.post(name: Self.stopped, object: request.url)
    }
}

@MainActor
private final class StreamingTask: NSObject, @preconcurrency WKURLSchemeTask {
    let request: URLRequest
    private let started: () -> Void
    private(set) var failure: URLError.Code?

    init(url: URL, started: @escaping () -> Void) {
        request = URLRequest(url: url)
        self.started = started
    }

    func didReceive(_ response: URLResponse) { started() }
    func didReceive(_ data: Data) {}
    func didFinish() { XCTFail("An incomplete transfer finished") }
    func didFailWithError(_ error: Error) { failure = (error as? URLError)?.code }
}
