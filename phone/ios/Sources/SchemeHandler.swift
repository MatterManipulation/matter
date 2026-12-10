import Foundation
import os
import UniformTypeIdentifiers
import WebKit

@MainActor
final class SchemeHandler: NSObject, WKURLSchemeHandler, URLSessionDataDelegate {
    static let pairingPath = "/pairing/index.html"

    enum Source {
        case pairing(URL)
        case page(file: (String) -> CachedFile?, forward: (ComputerPath, URLRequest, String?) throws -> Forward?)
    }

    struct Forward {
        let request: URLRequest
        let record: Paired
        let checkNetwork: () async throws -> Void
        #if DEBUG
        let askedAt = DispatchTime.now()
        #endif
    }

    private struct Transfer {
        let web: any WKURLSchemeTask
        let network: URLSessionDataTask
        let forward: Forward
        var started = false
        var lease: KeptAnswers.Lease?
        var capture: KeptAnswerCapture?
        #if DEBUG
        var awaitingFirstByte = true
        #endif
    }

    private struct Lookup {
        let task: any WKURLSchemeTask
        let computer: String
    }

    private static let log = Logger(subsystem: "com.mattermanipulation.phone", category: "forwarded answers")
    private let source: Source
    private let configuration: URLSessionConfiguration
    private let kept: KeptAnswers?
    private let refused: (Paired) async throws -> Void
    private var lookups: [ObjectIdentifier: Lookup] = [:]
    private var forwards: [ObjectIdentifier: Transfer] = [:]
    private var byWebTask: [ObjectIdentifier: ObjectIdentifier] = [:]
    private var session: URLSession?
    private var retiredSessions: [ObjectIdentifier: URLSession] = [:]
    private var requests: [UUID: (computer: String, cancel: () -> Void)] = [:]

    init(_ source: Source, keeping kept: KeptAnswers? = nil, configuration: URLSessionConfiguration = privateSession(),
         refused: @escaping (Paired) async throws -> Void = { _ in }) {
        self.source = source
        self.kept = kept
        self.refused = refused
        self.configuration = configuration
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) { serve(task) }

    func serve(_ task: any WKURLSchemeTask) {
        guard let url = task.request.url, let address = ServedAddress(url)
        else { send(task, status: 404); return }
        let method = task.request.httpMethod ?? "GET"
        guard method == "GET" || method == "HEAD" else {
            send(task, status: 405, headers: ["Allow": "GET, HEAD"])
            return
        }
        switch source {
        case .pairing(let directory):
            let path = address.path
            guard address.origin == .matter, path.range(of: #"^/pairing/(?:fonts/)?[A-Za-z0-9][A-Za-z0-9._-]*$"#,
                                              options: .regularExpression) != nil
            else { send(task, status: 404); return }
            let asset = directory.appendingPathComponent(String(path.dropFirst("/pairing/".count)))
            guard let body = try? Data(contentsOf: asset, options: .mappedIfSafe) else { send(task, status: 404); return }
            let headers = ["Content-Type": Self.type(asset), "Content-Length": String(body.count), "Cache-Control": "no-store"]
            send(task, status: 200, headers: headers, data: body)
        case .page(let file, let forward):
            switch address.resource {
            case .computer(let target, let query):
                do {
                    guard let request = try forward(target, task.request, query) else {
                        send(task, status: 404)
                        return
                    }
                    prepare(task, request, key: KeptAnswerKey(address))
                } catch { send(task, status: 502) }
            case .kept(let path):
                guard let kept = file(path) else { send(task, status: 404); return }
                do {
                    let data = method == "HEAD" ? Data() : try Data(contentsOf: kept.url, options: .mappedIfSafe)
                    send(task, status: 200, headers: kept.headers, data: data)
                } catch { send(task, status: 500) }
            case nil: send(task, status: 404)
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        let webID = ObjectIdentifier(task)
        lookups[webID] = nil
        if let id = byWebTask[webID] { takeTransfer(id)?.network.cancel() }
    }

    func discard(_ computer: String) { cancelRequests { $0 == computer } }

    func networkChanged() {
        guard let old = session else { return }
        session = nil
        retiredSessions[ObjectIdentifier(old)] = old
        old.finishTasksAndInvalidate()
    }

    func close() {
        cancelRequests { _ in true }
        session?.invalidateAndCancel()
        session = nil
        for old in retiredSessions.values { old.invalidateAndCancel() }
        retiredSessions.removeAll()
    }

    // Ticket and share requests have the same document and pairing lifetime as streamed files.
    func request<Value>(for computer: String, _ work: @escaping @MainActor () async throws -> Value,
                        reply: ((Result<Value, Error>) -> Void)? = nil) -> Task<Value, Error> {
        let id = UUID()
        let task = Task {
            defer { requests[id] = nil }
            let result: Result<Value, Error>
            do {
                try Task.checkCancellation()
                result = .success(try await work())
            } catch {
                result = .failure(error)
            }
            let answer: Result<Value, Error>
            if requests[id] != nil {
                answer = result
            } else if case .failure(let failure as PhoneFailure) = result,
                      failure.code.sessionRefused {
                // A ticket can discover the refusal that cancels its own request.
                answer = result
            } else {
                answer = .failure(PhoneFailure(.notAdded))
            }
            reply?(answer)
            return try answer.get()
        }
        requests[id] = (computer, { task.cancel() })
        return task
    }

    private func cancelRequests(matching matches: (String) -> Bool) {
        for (id, _) in lookups.filter({ matches($0.value.computer) }) {
            lookups.removeValue(forKey: id)?.task.didFailWithError(URLError(.cancelled))
        }
        for (id, _) in forwards.filter({ matches($0.value.forward.record.computer.id) }) {
            guard let transfer = takeTransfer(id) else { continue }
            transfer.network.cancel()
            transfer.web.didFailWithError(URLError(.cancelled))
        }
        for (id, request) in requests.filter({ matches($0.value.computer) }) {
            requests[id] = nil
            request.cancel()
        }
    }

    private func takeTransfer(_ id: ObjectIdentifier) -> Transfer? {
        guard let transfer = forwards.removeValue(forKey: id) else { return nil }
        byWebTask.removeValue(forKey: ObjectIdentifier(transfer.web))
        return transfer
    }

    private func owns(_ session: URLSession) -> Bool {
        self.session === session || retiredSessions[ObjectIdentifier(session)] != nil
    }

    private func prepare(_ task: any WKURLSchemeTask, _ forward: Forward, key: KeptAnswerKey?) {
        let id = ObjectIdentifier(task)
        let request = task.request
        lookups[id] = Lookup(task: task, computer: forward.record.computer.id)
        Task {
            var found: KeptAnswers.Lookup?
            if let kept, let key {
                do { found = try await kept.lookup(key, request) }
                catch { Self.log.error("PHONE_FORWARDED_CACHE_READ_FAILED") }
            }
            guard lookups[id] != nil else { return }
            if let answer = found?.answer {
                lookups[id] = nil
                #if DEBUG
                Self.logForwarded("kept", since: forward.askedAt, hasBodyByte: !answer.body.isEmpty)
                #endif
                send(task, status: answer.status, headers: answer.headers, data: answer.body)
            } else {
                do { try await forward.checkNetwork() }
                catch {
                    if lookups.removeValue(forKey: id) != nil { send(task, status: 502) }
                    return
                }
                guard lookups.removeValue(forKey: id) != nil else { return }
                start(task, forward, lease: found?.lease)
            }
        }
    }

    private func start(_ task: any WKURLSchemeTask, _ forward: Forward, lease: KeptAnswers.Lease? = nil) {
        if session == nil { session = URLSession(configuration: configuration, delegate: self, delegateQueue: .main) }
        guard let session else { send(task, status: 502); return }
        let request = session.dataTask(with: forward.request)
        let id = ObjectIdentifier(request)
        forwards[id] = Transfer(web: task, network: request, forward: forward, lease: lease)
        byWebTask[ObjectIdentifier(task)] = id
        request.resume()
    }

    // URLSession delegates for this instance are delivered on OperationQueue.main.
    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask,
                               willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                               completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    nonisolated func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                               completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        MainActor.assumeIsolated {
            let id = ObjectIdentifier(dataTask)
            guard owns(session), var transfer = forwards[id], let upstream = response as? HTTPURLResponse,
                  let url = transfer.web.request.url else { completionHandler(.cancel); return }
            let record = transfer.forward.record
            if HTTPAnswer(upstream).saysNotPaired {
                completionHandler(.cancel)
                if let refusedTransfer = takeTransfer(id) { send(refusedTransfer.web, status: 502) }
                Task {
                    do { try await refused(record) }
                    catch { Self.log.error("PHONE_SESSIONS_WRITE_FAILED") }
                }
                return
            }
            if (300...399).contains(upstream.statusCode) {
                completionHandler(.cancel)
                if let redirected = takeTransfer(id) { send(redirected.web, status: 502) }
                return
            }
            let headers = renamedHeaders(upstream.fields, from: record.computer.origin, computer: record.computer.id)
            guard let rewritten = HTTPURLResponse(url: url, statusCode: upstream.statusCode, httpVersion: "HTTP/1.1",
                                                  headerFields: headers) else { completionHandler(.cancel); return }
            transfer.started = true
            if transfer.lease != nil {
                transfer.capture = KeptAnswerCapture(transfer.web.request, status: upstream.statusCode, headers: headers)
            }
            forwards[id] = transfer
            transfer.web.didReceive(rewritten)
            completionHandler(.allow)
        }
    }

    nonisolated func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        MainActor.assumeIsolated {
            guard owns(session) else { return }
            let id = ObjectIdentifier(dataTask)
            #if DEBUG
            if let transfer = forwards[id], transfer.awaitingFirstByte, !data.isEmpty {
                forwards[id]?.awaitingFirstByte = false
                Self.logForwarded("fetched", since: transfer.forward.askedAt, hasBodyByte: true)
            }
            #endif
            forwards[id]?.capture?.append(data)
            forwards[id]?.web.didReceive(data)
        }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        MainActor.assumeIsolated {
            let id = ObjectIdentifier(task)
            guard owns(session), let transfer = forwards[id] else { return }
            #if DEBUG
            if transfer.awaitingFirstByte {
                Self.logForwarded("fetched", since: transfer.forward.askedAt, hasBodyByte: false)
            }
            #endif
            if let kept, let lease = transfer.lease, let answer = transfer.capture?.complete(error: error) {
                forwards[id]?.capture = nil
                Task {
                    do { try await kept.keep(answer, with: lease) }
                    catch { Self.log.error("PHONE_FORWARDED_CACHE_WRITE_FAILED") }
                    finish(id, error: nil)
                }
            } else {
                finish(id, error: error)
            }
        }
    }

    nonisolated func urlSession(_ session: URLSession, didBecomeInvalidWithError error: (any Error)?) {
        MainActor.assumeIsolated {
            retiredSessions.removeValue(forKey: ObjectIdentifier(session))
        }
    }

    private func finish(_ id: ObjectIdentifier, error: Error?) {
        // `close()`, `discard()`, and `webView(_:stop:)` remove from `forwards`;
        // a retired session may already have finished invalidating before `kept.keep` settles.
        guard let transfer = takeTransfer(id) else { return }
        if !transfer.started { send(transfer.web, status: 502) }
        else if error != nil { transfer.web.didFailWithError(URLError(.networkConnectionLost)) }
        else { transfer.web.didFinish() }
    }

    private func send(_ task: any WKURLSchemeTask, status: Int, headers: [String: String] = [:], data: Data = Data()) {
        guard let url = task.request.url else { task.didFailWithError(URLError(.badServerResponse)); return }
        if status >= 400, task.request.httpMethod != "HEAD", isDocument(url) {
            // An empty HTTP error can finish without the document's first-paint message.
            task.didFailWithError(URLError(status == 404 ? .fileDoesNotExist : .badServerResponse))
            return
        }
        guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)
        else { task.didFailWithError(URLError(.badServerResponse)); return }
        task.didReceive(response)
        if task.request.httpMethod != "HEAD", !data.isEmpty { task.didReceive(data) }
        task.didFinish()
    }

    private func isDocument(_ url: URL) -> Bool {
        guard let address = ServedAddress(url), address.origin == .matter else { return false }
        switch source {
        case .pairing: return address.path == Self.pairingPath
        case .page: return address.path == "/"
        }
    }

    #if DEBUG
    private static func logForwarded(_ source: String, since askedAt: DispatchTime, hasBodyByte: Bool) {
        let elapsed = (DispatchTime.now().uptimeNanoseconds - askedAt.uptimeNanoseconds) / 1_000_000
        let firstByte = hasBodyByte ? "\(elapsed)" : "none elapsed_ms=\(elapsed)"
        log.debug("forwarded \(source, privacy: .public) first_byte_ms=\(firstByte, privacy: .public)")
    }
    #endif

    private static func type(_ url: URL) -> String {
        switch url.pathExtension {
        case "html": "text/html; charset=utf-8"
        case "js": "text/javascript; charset=utf-8"
        case "css": "text/css; charset=utf-8"
        case "woff2": "font/woff2"
        case "ttf": "font/ttf"
        default: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        }
    }
}
