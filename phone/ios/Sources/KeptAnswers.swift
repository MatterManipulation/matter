import CryptoKit
import Foundation

// WebKit interception needs the kept bytes on reload. Only range headers affect a forwarded answer.
let forwardedRequestHeaders: Set<String> = ["range", "if-range"]

struct KeptAnswerKey: Hashable, Sendable {
    let computer: String
    let address: String

    init?(_ served: ServedAddress) {
        guard case let .computer(target, query) = served.resource else { return nil }
        computer = target.id
        address = served.origin.address + served.path + (query.map { "?\($0)" } ?? "")
    }

    fileprivate var filename: String {
        SHA256.hash(data: Data(address.utf8)).map { String(format: "%02x", $0) }.joined() + ".answer"
    }
}

struct KeptAnswer: Codable, Sendable {
    let body: Data
    fileprivate let headers: [String: String]

    fileprivate func response(to request: URLRequest) -> HTTPAnswer? {
        let head = request.httpMethod == "HEAD"
        let whole = HTTPAnswer(status: 200, headers: headers, body: head ? Data() : body)
        guard let range = request.value(forHTTPHeaderField: "Range") else {
            return request.value(forHTTPHeaderField: "If-Range") == nil ? whole : nil
        }
        if let condition = request.value(forHTTPHeaderField: "If-Range") {
            guard let tag = EntityTag(condition), !tag.weak else { return nil }
            if whole.header("etag").flatMap(EntityTag.init) != tag { return whole }
        }
        guard whole.header("content-encoding")?.lowercased() ?? "identity" == "identity",
              let span = byteSpan(range, size: body.count) else { return nil }
        let partial = headers.merging([
            "content-range": "bytes \(span.lowerBound)-\(span.upperBound)/\(body.count)",
            "content-length": String(span.count),
        ]) { _, spanValue in spanValue }
        return HTTPAnswer(status: 206, headers: partial, body: head ? Data() : body.subdata(in: span.lowerBound..<(span.upperBound + 1)))
    }
}

struct KeptAnswerCapture {
    private static let limit = 16 * 1024 * 1024
    private let headers: [String: String]
    private let length: Int?
    private var body: Data? = Data()

    init?(_ request: URLRequest, status: Int, headers: [String: String]) {
        guard request.httpMethod == "GET", status == 200,
              !(request.allHTTPHeaderFields ?? [:]).keys.contains(where: { forwardedRequestHeaders.contains($0.lowercased()) })
        else { return nil }

        let response = HTTPAnswer(status: status, headers: headers)
        guard let control = response.header("cache-control").flatMap(httpList),
              control.contains(where: { $0.lowercased() == "immutable" }),
              !control.contains(where: { $0.prefix { $0 != "=" }.trimmingCharacters(in: .whitespaces).lowercased() == "no-store" })
        else { return nil }
        if let field = response.header("content-length") {
            guard let parsed = httpNumber(field.trimmingCharacters(in: .whitespaces)), parsed <= Self.limit else { return nil }
            length = parsed
        } else {
            length = nil
        }
        self.headers = headers
    }

    mutating func append(_ chunk: Data) {
        guard let count = body?.count else { return }
        if chunk.count > (length ?? Self.limit) - count { body = nil }
        else { body?.append(chunk) }
    }

    func complete(error: Error?) -> KeptAnswer? {
        guard error == nil, let body, length.map({ $0 == body.count }) ?? true else { return nil }
        return KeptAnswer(body: body, headers: headers)
    }
}

private func httpList(_ raw: String) -> [String]? {
    var fields: [String] = []
    var field = ""
    var quoted = false
    var escaped = false
    for char in raw {
        if char == ",", !quoted {
            fields.append(field.trimmingCharacters(in: .whitespaces))
            field = ""
            continue
        }
        field.append(char)
        if escaped { escaped = false }
        else if quoted, char == "\\" { escaped = true }
        else if char == "\"" { quoted.toggle() }
    }
    guard !quoted else { return nil }
    fields.append(field.trimmingCharacters(in: .whitespaces))
    return fields
}

private struct EntityTag: Equatable {
    let weak: Bool
    let value: Substring

    init?(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespaces)
        weak = trimmed.hasPrefix("W/") || trimmed.hasPrefix("w/")
        let quoted = trimmed.dropFirst(weak ? 2 : 0)
        guard quoted.count >= 2, quoted.first == "\"", quoted.last == "\"" else { return nil }
        value = quoted.dropFirst().dropLast()
        guard value.utf8.allSatisfy({ $0 == 33 || (35...126).contains($0) || $0 >= 128 }) else { return nil }
    }
}

private func httpNumber(_ field: String) -> Int? {
    guard !field.isEmpty, field.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
    return Int(field)
}

private func byteSpan(_ raw: String, size: Int) -> ClosedRange<Int>? {
    let field = raw.trimmingCharacters(in: .whitespaces)
    guard size > 0, field.hasPrefix("bytes=") else { return nil }
    let bounds = field.dropFirst("bytes=".count).split(separator: "-", omittingEmptySubsequences: false)
    guard bounds.count == 2 else { return nil }
    if bounds[0].isEmpty {
        guard let suffix = httpNumber(String(bounds[1])), suffix > 0 else { return nil }
        return max(size - suffix, 0)...(size - 1)
    }
    guard let start = httpNumber(String(bounds[0])), start < size else { return nil }
    if bounds[1].isEmpty { return start...(size - 1) }
    guard let end = httpNumber(String(bounds[1])), end >= start else { return nil }
    return start...min(end, size - 1)
}

struct KeptAnswerFile {
    let url: URL
    let size: Int
    let used: Date
}

func keptAnswerEvictions(_ files: [KeptAnswerFile], fitting size: Int, limit: Int) -> [URL] {
    var excess = files.reduce(size) { $0 + $1.size } - limit
    guard excess > 0 else { return [] }
    let oldest = files.sorted { ($0.used, $0.url.path) < ($1.used, $1.url.path) }
    var evictions: [URL] = []
    for file in oldest where excess > 0 {
        evictions.append(file.url)
        excess -= file.size
    }
    return evictions
}

actor KeptAnswers {
    struct Lease: Sendable {
        fileprivate let key: KeptAnswerKey
        fileprivate let generation: UUID
    }

    struct Lookup {
        let answer: HTTPAnswer?
        let lease: Lease?
    }

    private static let family = "MatterForwardedAnswers-"
    private static let version = "v1"
    private static let limit = 64 * 1024 * 1024

    private let base: URL
    private let root: URL
    private let fs = FileManager.default
    private var files: [String: KeptAnswerFile] = [:]
    private var indexed = false
    private var generations: [String: UUID] = [:]
    private var blocked: Set<String> = []

    init(base: URL) {
        self.base = base
        root = base.appending(path: Self.family + Self.version, directoryHint: .isDirectory)
    }

    func lookup(_ key: KeptAnswerKey, _ request: URLRequest) throws -> Lookup {
        guard !blocked.contains(key.computer) else { return Lookup(answer: nil, lease: nil) }
        try loadIndex()
        let file = location(key)
        let name = relativePath(file)
        if let entry = files[name] {
            do {
                let stored = try PropertyListDecoder().decode(KeptAnswer.self, from: Data(contentsOf: file, options: .mappedIfSafe))
                if let response = stored.response(to: request) {
                    let used = Date()
                    try fs.setAttributes([.modificationDate: used], ofItemAtPath: file.path)
                    files[name] = KeptAnswerFile(url: file, size: entry.size, used: used)
                    return Lookup(answer: response, lease: nil)
                }
            } catch let error as CocoaError where Self.missing(error) {
                files[name] = nil
            } catch {
                // Corrupt kept answer: drop it so the next fetch replaces it cleanly.
                try? removeIfPresent(file)
                files[name] = nil
            }
        }
        let generation = generations[key.computer] ?? UUID()
        generations[key.computer] = generation
        return Lookup(answer: nil, lease: Lease(key: key, generation: generation))
    }

    func keep(_ answer: KeptAnswer, with lease: Lease) throws {
        guard generations[lease.key.computer] == lease.generation else { return }
        try loadIndex()
        let file = location(lease.key)
        let name = relativePath(file)
        if files[name] != nil, fs.fileExists(atPath: file.path) { return }
        files[name] = nil

        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        let bytes = try encoder.encode(answer)
        for old in keptAnswerEvictions(Array(files.values), fitting: bytes.count, limit: Self.limit) {
            try removeIfPresent(old)
            files[relativePath(old)] = nil
        }
        try fs.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let temporary = directory(lease.key.computer).appending(path: "incoming-\(UUID().uuidString)", directoryHint: .notDirectory)
        defer { try? removeIfPresent(temporary) }
        try bytes.write(to: temporary)
        try fs.moveItem(at: temporary, to: file)
        files[name] = KeptAnswerFile(url: file, size: bytes.count, used: Date())
    }

    func drop(_ computer: String) throws {
        generations[computer] = nil
        blocked.insert(computer)
        try removeIfPresent(directory(computer))
        files = files.filter { !$0.key.hasPrefix(computer + "/") }
        blocked.remove(computer)
    }

    func reset() throws {
        generations.removeAll()
        try removeIfPresent(root)
        files.removeAll()
        blocked.removeAll()
        indexed = false
    }

    private func directory(_ computer: String) -> URL {
        root.appending(path: computer, directoryHint: .isDirectory)
    }

    private func location(_ key: KeptAnswerKey) -> URL {
        directory(key.computer).appending(path: key.filename, directoryHint: .notDirectory)
    }

    private func relativePath(_ file: URL) -> String {
        // Directory listings may resolve aliases in the cache's parent path.
        file.deletingLastPathComponent().lastPathComponent + "/" + file.lastPathComponent
    }

    private func loadIndex() throws {
        if indexed, fs.fileExists(atPath: root.path) { return }
        try fs.createDirectory(at: root, withIntermediateDirectories: true)
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        var folder = root
        try folder.setResourceValues(excluded)
        for sibling in try fs.contentsOfDirectory(at: base, includingPropertiesForKeys: nil)
        where sibling.lastPathComponent.hasPrefix(Self.family) && sibling.lastPathComponent != root.lastPathComponent {
            try removeIfPresent(sibling)
        }
        var recovered: [String: KeptAnswerFile] = [:]
        let keys: [URLResourceKey] = [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey]
        for computer in try fs.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isDirectoryKey]) {
            guard try computer.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true else { continue }
            for file in try fs.contentsOfDirectory(at: computer, includingPropertiesForKeys: keys) {
                if file.lastPathComponent.hasPrefix("incoming-") {
                    try removeIfPresent(file)
                    continue
                }
                guard file.pathExtension == "answer" else { continue }
                let attributes = try file.resourceValues(forKeys: Set(keys))
                guard attributes.isRegularFile == true, let size = attributes.fileSize,
                      let used = attributes.contentModificationDate else { continue }
                recovered[relativePath(file)] = KeptAnswerFile(url: file, size: size, used: used)
            }
        }
        files = recovered
        indexed = true
    }

    private func removeIfPresent(_ url: URL) throws {
        do { try fs.removeItem(at: url) }
        catch let error as CocoaError where Self.missing(error) {}
    }

    private static func missing(_ error: CocoaError) -> Bool {
        error.code == .fileNoSuchFile || error.code == .fileReadNoSuchFile
    }
}
