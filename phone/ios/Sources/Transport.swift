import Foundation
import os

struct Reach {
    #if DEBUG
    enum DebugReachError: Error {
        case unreadable
    }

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
              let address = URL(string: "http://127.0.0.1:\(port)") else { throw DebugReachError.unreadable }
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
