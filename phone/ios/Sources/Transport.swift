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

/// One network's control requests. Each holds it, so its session ends after the last: a task made on an ended one traps.
private final class ControlSession: Sendable {
    private let session = URLSession(configuration: {
        let config = privateSession()
        config.timeoutIntervalForResource = controlTimeout
        return config
    }(), delegate: NoRedirects(), delegateQueue: nil)

    func data(for request: URLRequest) async throws -> (Data, URLResponse) { try await session.data(for: request) }

    deinit { session.finishTasksAndInvalidate() }
}

final class HTTPTransport {
    private let control = OSAllocatedUnfairLock(initialState: ControlSession())
    private let approval = URLSession(configuration: {
        let config = privateSession()
        config.timeoutIntervalForResource = approvalTimeout
        return config
    }(), delegate: NoRedirects(), delegateQueue: nil)
    private let other = URLSession(configuration: privateSession(), delegate: NoRedirects(), delegateQueue: nil)

    func exchange(_ request: URLRequest) async throws -> HTTPAnswer {
        let body: Data
        let metadata: URLResponse
        switch request.timeoutInterval {
        case controlTimeout: (body, metadata) = try await control.withLock { $0 }.data(for: request)
        case approvalTimeout: (body, metadata) = try await approval.data(for: request)
        default: (body, metadata) = try await other.data(for: request)
        }
        guard let response = metadata as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return HTTPAnswer(response, body)
    }

    /// The next control request goes on a new session's connection: one kept from the last network may be dead
    /// unsaid, and `flush` keeps it. What is under way finishes on the old session.
    func networkChanged() { control.withLock { $0 = ControlSession() } }

    func download(_ request: URLRequest) async throws -> (URL, HTTPAnswer) {
        let (file, response) = try await other.download(for: request)
        guard let response = response as? HTTPURLResponse else {
            try? FileManager.default.removeItem(at: file)
            throw URLError(.badServerResponse)
        }
        return (file, HTTPAnswer(response))
    }

    deinit {
        approval.invalidateAndCancel()
        other.invalidateAndCancel()
    }
}
