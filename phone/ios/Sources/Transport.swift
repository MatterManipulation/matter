import Foundation
import os

struct Reach {
    #if DEBUG
    private let debugOrigin: Origin?
    private let loopback: URL?

    init(_ argument: String?) throws {
        guard let argument else {
            debugOrigin = nil
            loopback = nil
            return
        }
        let parts = argument.split(separator: "=", omittingEmptySubsequences: false)
        guard parts.count == 2, let url = URL(string: String(parts[0])), let origin = Origin(url), origin.address == parts[0],
              let port = Int(parts[1]), (1...65535).contains(port),
              let address = URL(string: "http://127.0.0.1:\(port)") else { throw PhoneFailure(.debugReachUnreadable) }
        debugOrigin = origin
        loopback = address
    }

    func address(_ origin: Origin) -> URL {
        if origin == debugOrigin, let loopback { return loopback }
        return origin.url
    }
    #else
    func address(_ origin: Origin) -> URL { origin.url }
    #endif
}

final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

func privateSession() -> URLSessionConfiguration {
    let config = URLSessionConfiguration.ephemeral
    config.connectionProxyDictionary = [:]
    config.httpShouldSetCookies = false
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.httpMaximumConnectionsPerHost = 8
    return config
}

struct HTTPStream: Sendable {
    let status: Int
    let headers: [String: String]
    let chunks: AsyncThrowingStream<Data, Error>
    let cancel: @Sendable () -> Void

    var saysNotPaired: Bool {
        headers.first { $0.key.caseInsensitiveCompare("matter-not-paired") == .orderedSame }?.value == "1"
    }
}

private final class StreamTaskDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private struct State {
        var onResponse: CheckedContinuation<HTTPStream, Error>?
        var continuation: AsyncThrowingStream<Data, Error>.Continuation?
        var finished = false
    }

    private let state = OSAllocatedUnfairLock(initialState: State())

    func start(_ task: URLSessionDataTask) async throws -> HTTPStream {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let alreadyFinished: Bool = state.withLock { current in
                    guard !current.finished else { return true }
                    current.onResponse = continuation
                    return false
                }
                if alreadyFinished {
                    continuation.resume(throwing: CancellationError())
                    return
                }
                task.resume()
            }
        } onCancel: {
            task.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else {
            let waiting = state.withLock { current -> CheckedContinuation<HTTPStream, Error>? in
                current.finished = true
                let w = current.onResponse
                current.onResponse = nil
                return w
            }
            waiting?.resume(throwing: URLError(.badServerResponse))
            completionHandler(.cancel)
            return
        }
        let (stream, streamContinuation) = AsyncThrowingStream<Data, Error>.makeStream()
        streamContinuation.onTermination = { _ in dataTask.cancel() }
        let waiting = state.withLock { current -> CheckedContinuation<HTTPStream, Error>? in
            guard !current.finished, let w = current.onResponse else { return nil }
            current.onResponse = nil
            current.continuation = streamContinuation
            return w
        }
        guard let waiting else {
            streamContinuation.finish()
            completionHandler(.cancel)
            return
        }
        let answer = HTTPStream(status: http.statusCode, headers: http.fields, chunks: stream) {
            dataTask.cancel()
        }
        waiting.resume(returning: answer)
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let continuation = state.withLock { $0.continuation }
        continuation?.yield(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let (waiting, streamContinuation) = state.withLock { current -> (
            CheckedContinuation<HTTPStream, Error>?,
            AsyncThrowingStream<Data, Error>.Continuation?
        ) in
            current.finished = true
            let w = current.onResponse
            let c = current.continuation
            current.onResponse = nil
            current.continuation = nil
            return (w, c)
        }
        if let waiting {
            waiting.resume(throwing: error ?? URLError(.badServerResponse))
        } else if let streamContinuation {
            if let error { streamContinuation.finish(throwing: error) }
            else { streamContinuation.finish() }
        }
    }
}

/// One network's session. Each request holds a strong reference so the old session
/// finishes in-flight tasks and invalidates once the last completes.
private final class ManagedSession: Sendable {
    private let session: URLSession

    init(resourceTimeout: TimeInterval? = nil) {
        let config = privateSession()
        if let resourceTimeout { config.timeoutIntervalForResource = resourceTimeout }
        self.session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) { try await session.data(for: request) }

    func download(for request: URLRequest) async throws -> (URL, URLResponse) { try await session.download(for: request) }

    func stream(for request: URLRequest) async throws -> HTTPStream {
        let delegate = StreamTaskDelegate()
        let task = session.dataTask(with: request)
        task.delegate = delegate
        return try await delegate.start(task)
    }

    deinit { session.finishTasksAndInvalidate() }
}

final class HTTPTransport {
    private struct Pool {
        var control = ManagedSession(resourceTimeout: controlTimeout)
        var approval = ManagedSession(resourceTimeout: approvalTimeout)
        var other = ManagedSession()
    }

    private let pool = OSAllocatedUnfairLock(initialState: Pool())

    func exchange(_ request: URLRequest) async throws -> HTTPAnswer {
        let session = pool.withLock { current in
            switch request.timeoutInterval {
            case controlTimeout: current.control
            case approvalTimeout: current.approval
            default: current.other
            }
        }
        let (body, metadata) = try await session.data(for: request)
        guard let response = metadata as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return HTTPAnswer(response, body)
    }

    /// Every pool rotates on a network change so pooled keep-alive sockets from the
    /// vanished interface are never reused (control probes, `/computer/page`, file
    /// downloads, and pairing alike). In-flight requests finish on their old session.
    func networkChanged() { pool.withLock { $0 = Pool() } }

    func stream(_ request: URLRequest) async throws -> HTTPStream {
        let session = pool.withLock { $0.other }
        return try await session.stream(for: request)
    }

    func download(_ request: URLRequest) async throws -> (URL, HTTPAnswer) {
        let session = pool.withLock { $0.other }
        let (file, response) = try await session.download(for: request)
        guard let response = response as? HTTPURLResponse else {
            try? FileManager.default.removeItem(at: file)
            throw URLError(.badServerResponse)
        }
        return (file, HTTPAnswer(response))
    }
}
