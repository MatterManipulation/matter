import Darwin
import Foundation
import Network
import os

// Only the code and, where needed, the computer's display name cross the bridge.
enum PhoneCode: String, CaseIterable {
    case linkUnreadable = "COMPUTER_LINK_UNREADABLE"
    case linkRefused = "COMPUTER_LINK_REFUSED"
    case linkOutsideNetwork = "COMPUTER_LINK_OUTSIDE_NETWORK"
    case isThisOne = "COMPUTER_IS_THIS_ONE"
    case alreadyAdded = "COMPUTER_ALREADY_ADDED"
    case unreachable = "COMPUTER_UNREACHABLE"
    case answeredWrong = "COMPUTER_ANSWERED_WRONG"
    case notAdded = "COMPUTER_NOT_ADDED"
    case unpaired = "COMPUTER_UNPAIRED"
    case notTheSame = "COMPUTER_NOT_THE_SAME"
    case storeUnreadable = "COMPUTERS_UNREADABLE"
    case writeFailed = "HOME_FILE_WRITE_FAILED"
    case pageUnreadable = "PHONE_PAGE_UNREADABLE"
    case webViewUnsupported = "PHONE_WEBVIEW_UNSUPPORTED"
    case cameraDenied = "PHONE_CAMERA_PERMISSION_DENIED"
    case cameraUnavailable = "PHONE_CAMERA_UNAVAILABLE"
    case linkCannotOpen = "PHONE_LINK_CANNOT_OPEN"
    case debugReachUnreadable = "PHONE_DEBUG_REACH_UNREADABLE"

    var sessionRefused: Bool { self == .unpaired || self == .notTheSame }
}

struct PhoneFailure: Error {
    let code: PhoneCode
    let computer: String?

    init(_ code: PhoneCode, _ computer: String? = nil) {
        self.code = code
        self.computer = computer
    }

    var wire: [String: String] {
        var value = ["code": code.rawValue]
        value["computer"] = computer
        return value
    }
}

private let idPattern = #"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$"#

func validFingerprint(_ value: String) -> Bool {
    value.utf8.count == 43 && value.utf8.allSatisfy {
        (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
    }
}

struct Origin: Codable, Equatable {
    let url: URL
    var address: String { url.absoluteString }
    var authority: String { String(address.dropFirst("https://".count)) }
    var cookieName: String { "__Host-matter-\(url.port ?? 443)" }

    init?(_ url: URL) {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "https", parts.user == nil, parts.password == nil,
              let host = parts.encodedHost?.lowercased(), !host.isEmpty, !host.contains("%"),
              (0...65535).contains(parts.port ?? 443)
        else { return nil }
        parts.scheme = "https"
        parts.encodedHost = host
        if parts.port == 443 { parts.port = nil }
        parts.percentEncodedPath = ""
        parts.percentEncodedQuery = nil
        parts.percentEncodedFragment = nil
        guard let base = parts.url, base.absoluteString.utf8.count <= 2048 else { return nil }
        self.url = base
    }

    init(from decoder: Decoder) throws {
        let text = try decoder.singleValueContainer().decode(String.self)
        guard let url = URL(string: text, encodingInvalidCharacters: false), let origin = Origin(url),
              origin.address == text else { throw PhoneFailure(.storeUnreadable) }
        self = origin
    }

    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        try value.encode(address)
    }
}

struct PairLink {
    let origin: Origin
    let token: String

    init(_ text: String) throws {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), let origin = Origin(url),
              let parts = URLComponents(url: url.standardized, resolvingAgainstBaseURL: false),
              parts.percentEncodedPath == "/pair", let token = parts.percentEncodedFragment, !token.isEmpty
        else { throw PhoneFailure(.linkUnreadable) }
        self.origin = origin
        self.token = token
    }
}

func literalAddress(_ host: String) -> [UInt8]? {
    let raw = host.hasPrefix("[") && host.hasSuffix("]") ? String(host.dropFirst().dropLast()) : host
    var v4 = in_addr()
    if inet_pton(AF_INET, raw, &v4) == 1 { return withUnsafeBytes(of: v4, Array.init) }
    var v6 = in6_addr()
    if inet_pton(AF_INET6, raw, &v6) == 1 { return withUnsafeBytes(of: v6, Array.init) }
    return nil
}

private func insideNetwork(_ address: [UInt8], loopback: Bool) -> Bool {
    if address.count == 4 {
        return (address[0] == 100 && (64...127).contains(address[1])) || (loopback && address[0] == 127)
    }
    guard address.count == 16 else { return false }
    if address.prefix(10).allSatisfy({ $0 == 0 }), address[10] == 255, address[11] == 255 {
        return insideNetwork(Array(address.suffix(4)), loopback: loopback)
    }
    return address.starts(with: [0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0]) ||
        (loopback && address.dropLast().allSatisfy { $0 == 0 } && address.last == 1)
}

private func systemAddresses(_ host: String) async -> [[UInt8]] {
    struct State: Sendable {
        var settled = false
        var result: [[UInt8]]?
        var continuation: CheckedContinuation<[[UInt8]], Never>?
    }
    let state = OSAllocatedUnfairLock(initialState: State())
    let finish: @Sendable ([[UInt8]]) -> Void = { addresses in
        let resume: CheckedContinuation<[[UInt8]], Never>? = state.withLock { box in
            guard !box.settled else { return nil }
            box.settled = true
            if let continuation = box.continuation {
                box.continuation = nil
                return continuation
            }
            box.result = addresses
            return nil
        }
        resume?.resume(returning: addresses)
    }
    return await withTaskCancellationHandler {
        await withCheckedContinuation { continuation in
            let immediate: [[UInt8]]? = state.withLock { box in
                if box.settled { return box.result ?? [] }
                box.continuation = continuation
                return nil
            }
            if let immediate {
                continuation.resume(returning: immediate)
                return
            }
            DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + .seconds(5)) {
                finish([])
            }
            DispatchQueue.global(qos: .userInitiated).async {
                var head: UnsafeMutablePointer<addrinfo>?
                var hints = addrinfo()
                hints.ai_socktype = SOCK_STREAM
                guard getaddrinfo(host + ".", nil, &hints, &head) == 0, let head else {
                    finish([])
                    return
                }
                defer { freeaddrinfo(head) }
                var addresses: [[UInt8]] = []
                var row: UnsafeMutablePointer<addrinfo>? = head
                while let current = row?.pointee {
                    row = current.ai_next
                    guard let address = current.ai_addr else { continue }
                    let bytes = UnsafeRawPointer(address)
                    switch current.ai_family {
                    case AF_INET:
                        let ip = bytes.assumingMemoryBound(to: sockaddr_in.self).pointee.sin_addr
                        addresses.append(withUnsafeBytes(of: ip, Array.init))
                    case AF_INET6:
                        let ip = bytes.assumingMemoryBound(to: sockaddr_in6.self).pointee.sin6_addr
                        addresses.append(withUnsafeBytes(of: ip, Array.init))
                    default: break
                    }
                }
                finish(addresses)
            }
        }
    } onCancel: {
        finish([])
    }
}

struct ComputerNetwork {
    private let refused: (String) -> Void
    private let resolve: (String) async -> [[UInt8]]
    private let generation = OSAllocatedUnfairLock(initialState: 0)
    private var checked: CheckedHosts?

    init(refused: @escaping (String) -> Void = { _ in },
         resolve: @escaping (String) async -> [[UInt8]] = systemAddresses) {
        self.refused = refused
        self.resolve = resolve
    }

    func connectionAttempt() -> ComputerNetwork {
        var attempt = self
        attempt.checked = CheckedHosts()
        return attempt
    }

    func networkChanged() { generation.withLock { $0 += 1 } }

    func check(_ host: String?, computer: String? = nil, pairing: Bool = false) async throws {
        var failure: Refusal?
        if let checked, let host {
            while true {
                try Task.checkCancellation()
                let epoch = generation.withLock { $0 }
                failure = await checked.check(host, epoch: epoch) { await inspect(host) }
                if generation.withLock({ $0 }) == epoch { break }
            }
        } else {
            failure = await inspect(host)
        }
        guard let failure else { return }
        refused(failure.reason)
        throw PhoneFailure(pairing && failure.outside ? .linkOutsideNetwork : .unreachable, computer)
    }

    private struct Refusal {
        let reason: String
        var outside = true
    }

    private func inspect(_ host: String?) async -> Refusal? {
        guard let host else { return Refusal(reason: "invalid host") }
        if host == "localhost" { return nil }
        if let literal = literalAddress(host) {
            return insideNetwork(literal, loopback: true) ? nil : Refusal(reason: "address outside the network")
        }
        guard host.hasSuffix(".ts.net"), host.count > ".ts.net".count else {
            return Refusal(reason: "host outside ts.net")
        }
        let addresses = await resolve(host)
        guard !addresses.isEmpty else { return Refusal(reason: "no resolved addresses", outside: false) }
        return addresses.allSatisfy { insideNetwork($0, loopback: false) } ? nil
            : Refusal(reason: "resolved address outside Tailscale")
    }

    private actor CheckedHosts {
        private var generation = 0
        private var checks: [String: Task<Refusal?, Never>] = [:]

        func check(_ host: String, epoch: Int, inspect: @escaping () async -> Refusal?) async -> Refusal? {
            guard epoch >= generation else { return nil }
            if epoch != generation {
                generation = epoch
                checks.removeAll()
            }
            if let pending = checks[host] { return await pending.value }
            let pending = Task { await inspect() }
            checks[host] = pending
            let failure = await pending.value
            if failure != nil, generation == epoch { checks.removeValue(forKey: host) }
            return failure
        }
    }
}

func addressAt(_ base: URL, _ path: String, _ query: String?) throws -> URL {
    // Set only the path and query on a validated authority. Resolving a relative
    // URL here would let a path starting with // choose a different computer.
    guard path.hasPrefix("/"), !path.contains("?"), !path.contains("#"), !path.contains("\\"),
          let joined = URL(string: base.absoluteString + path + (query.map { "?\($0)" } ?? ""),
                           encodingInvalidCharacters: false),
          joined.scheme == base.scheme, joined.host() == base.host(), joined.port == base.port
    else { throw PhoneFailure(.answeredWrong) }
    return joined
}

func sessionCookie(_ header: String?, named name: String) -> String? {
    // Foundation can coalesce Set-Cookie fields. The session's alphabet and
    // the exact cookie name disambiguate it from attributes such as Expires.
    for line in header?.split(separator: ",") ?? [] {
        let pair = line.prefix { $0 != ";" }.split(separator: "=", maxSplits: 1)
        guard pair.count == 2, pair[0].trimmingCharacters(in: .whitespaces) == name else { continue }
        let token = pair[1].trimmingCharacters(in: .whitespaces)
        return validFingerprint(token) ? token : nil
    }
    return nil
}

struct Computer: Codable, Equatable {
    let id: String
    let name: String
    let origin: Origin

    var wire: [String: String] { ["id": id, "name": name, "origin": origin.address] }

    var valid: Bool {
        id.count == 36 && id.range(of: idPattern, options: .regularExpression) != nil &&
        !name.isEmpty && name == name.trimmingCharacters(in: .whitespacesAndNewlines) &&
        name.unicodeScalars.count <= 63 && name.unicodeScalars.allSatisfy(staysOnLine)
    }
}

/// As `isOneLineName` in src/sdk/one-line-rule.ts: joiners inside emoji and words are allowed.
private func staysOnLine(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.properties.generalCategory {
    case .control, .lineSeparator, .paragraphSeparator: return false
    default: return true
    }
}

struct Paired: Codable, Equatable {
    let computer: Computer
    let session: String?
    var page: String? = nil

    var valid: Bool { computer.valid && (session.map(validFingerprint) ?? true) && (page.map(validFingerprint) ?? true) }

    func credential() throws -> String {
        guard let session else { throw PhoneFailure(.unpaired, computer.name) }
        return session
    }
}

func accepting(_ record: Paired, in records: [Paired], ownID: String?) throws -> [Paired] {
    // A shell has no Matter runtime or advertised ID, so production supplies nil.
    guard record.computer.id != ownID else { throw PhoneFailure(.isThisOne) }
    let byOrigin = records.firstIndex { $0.computer.origin == record.computer.origin && $0.session == nil }
    let byId = records.firstIndex { $0.computer.id == record.computer.id && $0.session == nil }
    let replacement = byOrigin ?? byId
    if let conflict = records.indices.first(where: { index in
        index != byOrigin && index != byId && (records[index].computer.id == record.computer.id ||
                                               records[index].computer.origin == record.computer.origin)
    }) {
        throw PhoneFailure(.alreadyAdded, records[conflict].computer.name)
    }
    guard let replacement else { return records + [record] }
    var updated: [Paired] = []
    for (index, item) in records.enumerated() {
        if index == replacement { updated.append(record) }
        else if index == byId { continue }
        else { updated.append(item) }
    }
    return updated
}

struct Identity: Decodable {
    let id: String
    let name: String
    let build: String
}

enum ServedOrigin: String, CaseIterable {
    case matter, files
    case apps = "mcp-apps"

    static let scheme = "matter-phone"
    var address: String { "\(Self.scheme)://\(rawValue)" }

    init?(_ url: URL) {
        guard url.scheme == Self.scheme, url.user == nil, url.password == nil, url.port == nil,
              let host = url.host(percentEncoded: true), let origin = Self(rawValue: host) else { return nil }
        self = origin
    }
}

struct ServedAddress {
    enum Resource {
        case kept(String)
        case computer(ComputerPath, query: String?)
    }

    let origin: ServedOrigin
    let path: String
    let query: String?

    init?(_ url: URL) {
        guard let origin = ServedOrigin(url), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }
        self.origin = origin
        path = parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath
        query = parts.percentEncodedQuery
    }

    var resource: Resource? {
        if let target = ComputerPath(origin, path) { return .computer(target, query: query) }
        return origin == .matter ? .kept(path) : nil
    }
}

struct ComputerPath {
    let id: String
    let path: String

    init?(_ origin: ServedOrigin, _ path: String) {
        guard path.hasPrefix("/computers/") else { return nil }
        let tail = path.dropFirst("/computers/".count)
        guard let slash = tail.firstIndex(of: "/") else { return nil }
        let id = String(tail[..<slash])
        guard id.count == 36, id.range(of: idPattern, options: .regularExpression) != nil else { return nil }
        self.id = id
        self.path = (origin == .matter ? "" : "/\(origin.rawValue)") + tail[slash...]
    }
}

func renamedHeaders(_ headers: [String: String], from origin: Origin, computer: String? = nil) -> [String: String] {
    let privateHeaders: Set = ["connection", "keep-alive", "transfer-encoding", "date", "set-cookie", "set-cookie2"]
    let roots = Dictionary(uniqueKeysWithValues: ServedOrigin.allCases.map { served -> (String, String) in
        guard served != .matter else { return (origin.address, served.address) }
        let scope = computer.map { "/computers/\($0)" } ?? ""
        return ("\(origin.address)/\(served.rawValue)/", "\(served.address)\(scope)/")
    })
    return headers.reduce(into: [:]) { passed, field in
        let name = field.key.lowercased()
        guard !privateHeaders.contains(name) else { return }
        guard name == "access-control-allow-origin" || name == "content-security-policy" else {
            passed[name] = field.value
            return
        }
        var value = ""
        var token = ""
        for char in field.value {
            if char == ";" || char.isWhitespace {
                value += (roots[token] ?? token) + String(char)
                token = ""
            } else {
                token.append(char)
            }
        }
        passed[name] = value + (roots[token] ?? token)
    }
}

/// Probes finish independently. Their keys are positions in the roster.
func pageToShow<Offer>(_ shown: String?, _ reachable: [Int: Offer], page: (Offer) -> String) -> Offer? {
    reachable.min {
        let firstMatches = page($0.value) == shown
        let secondMatches = page($1.value) == shown
        return firstMatches == secondMatches ? $0.key < $1.key : firstMatches
    }?.value
}

func firstPageReady<Offer>(_ reachable: [Int: Offer], pending: Set<Int>) -> Offer? {
    guard let best = reachable.min(by: { $0.key < $1.key }),
          !pending.contains(where: { $0 < best.key }) else { return nil }
    return best.value
}

func externalURL(_ raw: String) -> URL? {
    guard let url = URL(string: raw, encodingInvalidCharacters: false) else { return nil }
    switch url.scheme?.lowercased() {
    case "http", "https": return url.host()?.isEmpty == false && url.user == nil && url.password == nil ? url : nil
    case "mailto": return !url.absoluteString.dropFirst(7).isEmpty && !url.absoluteString.dropFirst(7).hasPrefix("/") ? url : nil
    default: return nil
    }
}

@MainActor
func openExternal(_ raw: String, using open: (URL) async -> Bool) async -> Bool {
    guard let url = externalURL(raw) else { return false }
    return await open(url)
}

/// The phone's path: whether it is up, and the kinds of link its traffic may take, the one under a VPN included.
struct PhonePath {
    var online = false
    var links: Set<NWInterface.InterfaceType> = []
    var interfaces: Set<String> = []

    /// On another kind of link or interface with no loss between, which `online` alone doesn't say.
    func moved(from last: PhonePath) -> Bool {
        online && last.online && (links != last.links || interfaces != last.interfaces)
    }
}

struct HapticInterval {
    private var next: TimeInterval = 0

    mutating func take(at now: TimeInterval) -> Bool {
        guard now >= next else { return false }
        next = now + 0.1
        return true
    }
}

enum ShareItem {
    case text(String)
    case link(URL)
    case file(ServedAddress, ServedAddress.Resource, name: String)

    init?(_ fields: [String: Any]) {
        switch fields["kind"] as? String {
        case "text":
            guard let text = fields["text"] as? String else { return nil }
            self = .text(text)
        case "link":
            guard let raw = fields["url"] as? String, let url = URL(string: raw, encodingInvalidCharacters: false),
                  url.scheme != nil else { return nil }
            self = .link(url)
        case "file":
            guard let raw = fields["address"] as? String, let url = URL(string: raw, encodingInvalidCharacters: false),
                  let address = ServedAddress(url), let resource = address.resource, let name = fields["name"] as? String,
                  !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\\"),
                  !name.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) else { return nil }
            self = .file(address, resource, name: name)
        default: return nil
        }
    }
}

struct HTTPAnswer {
    let status: Int
    let headers: [String: String]
    let body: Data

    init(status: Int, headers: [String: String] = [:], body: Data = Data()) {
        self.status = status
        self.headers = headers
        self.body = body
    }

    init(status: Int, text: String) { self.init(status: status, body: Data(text.utf8)) }

    init(_ response: HTTPURLResponse, _ body: Data = Data()) {
        self.init(status: response.statusCode, headers: response.fields, body: body)
    }

    // The device-session marker in src/contract/computer-paths.ts.
    var saysNotPaired: Bool { header("matter-not-paired") == "1" }

    func header(_ name: String) -> String? {
        headers.first { $0.key.caseInsensitiveCompare(name) == .orderedSame }?.value
    }
}

extension HTTPURLResponse {
    /// The headers of the body as it is read: URLSession decodes a compressed one and leaves the header and
    /// length it came under.
    var fields: [String: String] {
        let all: [String: String] = allHeaderFields.reduce(into: [:]) { headers, field in
            guard let name = field.key as? String, let value = field.value as? String else { return }
            headers[name] = value
        }
        let encoding = all.first { $0.key.caseInsensitiveCompare("content-encoding") == .orderedSame }?.value
        guard let encoding, encoding.lowercased() != "identity" else { return all }
        return all.filter { !["content-encoding", "content-length"].contains($0.key.lowercased()) }
    }
}

let controlTimeout: TimeInterval = 10
/// UNPAIR_THERE_MS in src/contract/computers.ts.
let unpairLimit: Duration = .seconds(5)

/// What a computer removed here said of this phone's pairing there (`Removed` in src/contract/computers.ts).
enum UnpairedThere: String { case unpaired, already, unconfirmed }
let approvalTimeout: TimeInterval = 130

struct ComputerProtocol {
    typealias Exchange = (URLRequest) async throws -> HTTPAnswer
    typealias StreamExchange = (URLRequest) async throws -> HTTPStream
    let reach: (Origin) -> URL
    let exchange: Exchange
    let stream: StreamExchange
    let network: ComputerNetwork
    let refused: (Paired) async throws -> Void
    let renamed: (Paired, String) async -> Void

    init(reach: @escaping (Origin) -> URL = { $0.url },
         refused: @escaping (Paired) async throws -> Void = { _ in },
         renamed: @escaping (Paired, String) async -> Void = { _, _ in },
         network: ComputerNetwork = ComputerNetwork(),
         stream: StreamExchange? = nil,
         exchange: @escaping Exchange) {
        self.reach = reach
        self.exchange = exchange
        self.stream = stream ?? { request in
            let answer = try await exchange(request)
            let body = answer.body
            let chunks = AsyncThrowingStream<Data, Error> { continuation in
                if !body.isEmpty { continuation.yield(body) }
                continuation.finish()
            }
            return HTTPStream(status: answer.status, headers: answer.headers, chunks: chunks, cancel: {})
        }
        self.refused = refused
        self.renamed = renamed
        self.network = network
    }

    func connectionAttempt() -> ComputerProtocol {
        ComputerProtocol(reach: reach, refused: refused, renamed: renamed,
                         network: network.connectionAttempt(), stream: stream, exchange: exchange)
    }

    func networkChanged() { network.networkChanged() }

    func readLink(_ raw: String) async throws -> PairLink {
        let link = try PairLink(raw)
        try await network.check(reach(link.origin).host(), pairing: true)
        return link
    }

    func checkNetwork(_ request: URLRequest, computer: String?) async throws {
        try Task.checkCancellation()
        try await network.check(request.url?.host(), computer: computer)
        try Task.checkCancellation()
    }

    func pair(_ link: PairLink, code: String, device: String,
              reached: @MainActor () -> Void = {}) async throws -> Paired {
        guard code.utf8.count == 4, code.utf8.allSatisfy({ (48...57).contains($0) }) else {
            throw PhoneFailure(.linkUnreadable)
        }
        let origin = link.origin
        let probe = try ask(origin, "/pair", method: "HEAD", timeout: controlTimeout)
        guard try await contacting(nil, probe).status == 200 else { throw PhoneFailure(.unreachable) }
        await reached()
        var request = try ask(origin, "/pair", method: "POST", timeout: approvalTimeout)
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("token=\(formValue(link.token))&code=\(code)&name=\(formValue("Matter on \(device)"))".utf8)
        let response = try await contacting(nil, request)
        if response.status == 403 { throw PhoneFailure(.linkRefused) }
        guard response.status == 204, let session = sessionCookie(response.header("Set-Cookie"), named: origin.cookieName)
        else { throw PhoneFailure(.answeredWrong) }
        do {
            let said = try await json(Identity.self, try ask(origin, "/computer", session: session, timeout: controlTimeout), nil)
            let record = Paired(computer: Computer(id: said.id, name: said.name, origin: origin), session: session)
            guard record.valid else { throw PhoneFailure(.answeredWrong) }
            guard !said.build.isEmpty else { throw PhoneFailure(.answeredWrong, said.name) }
            return record
        } catch let failure as PhoneFailure where failure.code == .unpaired {
            throw PhoneFailure(.answeredWrong)
        }
    }

    func identify(_ record: Paired) async throws -> Identity {
        let computer = record.computer
        let request = try ask(computer.origin, "/computer", session: record.credential(), timeout: controlTimeout)
        let said = try await json(Identity.self, request, computer.name, record: record)
        guard said.id == computer.id else {
            try await refused(record)
            throw PhoneFailure(.notTheSame, computer.name)
        }
        guard !said.build.isEmpty, Computer(id: said.id, name: said.name, origin: computer.origin).valid
        else { throw PhoneFailure(.answeredWrong, computer.name) }
        if said.name != computer.name { await renamed(record, said.name) }
        return said
    }

    func ticket(_ record: Paired, stillAdded: () async throws -> Void) async throws -> [String: String] {
        let computer = record.computer
        // One round trip when the computer returns its identity alongside the
        // ticket; an older Matter that answers `{ ticket }` alone falls back to
        // `GET /computer`.
        let request = try ask(computer.origin, "/computer/ticket", session: record.credential(), method: "POST", timeout: controlTimeout)
        struct Ticket: Decodable {
            let ticket: String
            let computer: Identity?
        }
        let answer = try await json(Ticket.self, request, computer.name, record: record)
        if let said = answer.computer {
            guard said.id == computer.id else {
                try await refused(record)
                throw PhoneFailure(.notTheSame, computer.name)
            }
            guard !said.build.isEmpty, Computer(id: said.id, name: said.name, origin: computer.origin).valid
            else { throw PhoneFailure(.answeredWrong, computer.name) }
            if said.name != computer.name { await renamed(record, said.name) }
        } else {
            _ = try await identify(record)
        }
        try await stillAdded()
        guard var door = URLComponents(url: reach(computer.origin), resolvingAgainstBaseURL: false) else {
            throw PhoneFailure(.answeredWrong, computer.name)
        }
        door.scheme = door.scheme == "https" ? "wss" : "ws"
        door.path = "/"
        guard let address = door.string else { throw PhoneFailure(.answeredWrong, computer.name) }
        return ["door": address, "ticket": answer.ticket]
    }

    /// Asks a computer just removed here to end this phone's pairing there, with the session it held,
    /// and says what it answered by `limit`, read as a computer reads it (`unpairThere`,
    /// src/server/computers.ts): Matter's own word first, then 204; anything else is unconfirmed. A record
    /// holding no session asks nothing and is unconfirmed: its computer may have refused it, or its address
    /// answered as another computer, which may still list this phone. Its request ends at the limit.
    func unpair(_ record: Paired, within limit: Duration = unpairLimit) async -> UnpairedThere {
        guard let session = record.session else { return .unconfirmed }
        guard let request = try? ask(record.computer.origin, "/computer/unpair", session: session,
                                     method: "POST", timeout: controlTimeout) else { return .unconfirmed }
        let (said, say) = AsyncStream.makeStream(of: UnpairedThere.self)
        let asking = Task {
            let answer = try? await contacting(record.computer.name, request)
            _ = say.yield(answer?.saysNotPaired == true ? .already : answer?.status == 204 ? .unpaired : .unconfirmed)
        }
        // Not a child task: one that hangs past the limit can't hold the answer.
        let timer = Task {
            try? await Task.sleep(for: limit)
            _ = say.yield(.unconfirmed)
        }
        var there = UnpairedThere.unconfirmed
        for await first in said {
            there = first
            break
        }
        say.finish()
        asking.cancel()
        timer.cancel()
        return there
    }

    func availablePage(_ record: Paired) async throws -> (list: PageList, name: String) {
        let identity = try await identify(record)
        let list = try await inventory(record, name: identity.name)
        guard identity.build == list.build else { throw PhoneFailure(.pageUnreadable, identity.name) }
        return (list, identity.name)
    }

    func inventory(_ record: Paired, name: String) async throws -> PageList {
        let request = try ask(record.computer.origin, "/computer/page", session: record.credential(), timeout: controlTimeout)
        return try await json(PageList.self, request, name, record: record)
    }

    func pageFile(_ record: Paired, _ path: String, method: String = "GET") async throws -> HTTPAnswer {
        let request = try ask(record.computer.origin, path, session: record.credential(), method: method, timeout: 30)
        let answer = try await contacting(record.computer.name, request)
        if answer.saysNotPaired {
            try await refused(record)
            throw PhoneFailure(.unpaired, record.computer.name)
        }
        return answer
    }

    /// Streams missing page files in one framed response; returns nil when an older desktop answers 404.
    func pageBundle(_ record: Paired, page: String, files: [String]) async throws -> AsyncThrowingStream<Data, Error>? {
        var request = try ask(record.computer.origin, "/computer/page/bundle", session: record.credential(),
                              method: "POST", timeout: 30)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["page": page, "files": files])
        try await checkNetwork(request, computer: record.computer.name)
        let response: HTTPStream
        do { response = try await stream(request) }
        catch { throw PhoneFailure(.unreachable, record.computer.name) }
        if response.saysNotPaired {
            response.cancel()
            try await refused(record)
            throw PhoneFailure(.unpaired, record.computer.name)
        }
        if response.status == 404 {
            response.cancel()
            return nil
        }
        guard response.status == 200 else {
            response.cancel()
            throw PhoneFailure(.pageUnreadable, record.computer.name)
        }
        return response.chunks
    }

    func forward(_ record: Paired, path: ComputerPath, method: String, query: String?,
                 headers: [String: String]) throws -> URLRequest {
        var request = try ask(record.computer.origin, path.path, query: query, session: record.credential(), method: method, timeout: 30)
        for (name, value) in headers where forwardedRequestHeaders.contains(name.lowercased()) {
            request.setValue(value, forHTTPHeaderField: name)
        }
        // A range's bytes are the file's own.
        if request.value(forHTTPHeaderField: "Range") != nil {
            request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        }
        return request
    }

    private func ask(_ origin: Origin, _ path: String, query: String? = nil, session: String? = nil,
                     method: String = "GET", timeout: TimeInterval) throws -> URLRequest {
        var request = URLRequest(url: try addressAt(reach(origin), path, query), cachePolicy: .reloadIgnoringLocalCacheData,
                                 timeoutInterval: timeout)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        request.setValue(origin.address, forHTTPHeaderField: "Origin")
        request.setValue(origin.authority, forHTTPHeaderField: "Host")
        if method == "HEAD" { request.setValue("identity", forHTTPHeaderField: "Accept-Encoding") }
        if let session { request.setValue("\(origin.cookieName)=\(session)", forHTTPHeaderField: "Cookie") }
        return request
    }

    private func contacting(_ name: String?, _ request: URLRequest) async throws -> HTTPAnswer {
        try await checkNetwork(request, computer: name)
        do { return try await exchange(request) }
        catch { throw PhoneFailure(.unreachable, name) }
    }

    private func json<T: Decodable>(_ type: T.Type, _ request: URLRequest, _ name: String?, record: Paired? = nil) async throws -> T {
        let answer = try await contacting(name, request)
        if answer.saysNotPaired {
            if let record { try await refused(record) }
            throw PhoneFailure(.unpaired, name)
        }
        if answer.status == 404 || answer.status == 503 { throw PhoneFailure(.unreachable, name) }
        guard answer.status == 200, answer.body.count <= 2 * 1_024 * 1_024,
              let decoded = try? JSONDecoder().decode(type, from: answer.body) else {
            throw PhoneFailure(.answeredWrong, name)
        }
        return decoded
    }
}

private func formValue(_ value: String) -> String {
    let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789*-._ ")
    return value.addingPercentEncoding(withAllowedCharacters: allowed)!.replacingOccurrences(of: " ", with: "+")
}
