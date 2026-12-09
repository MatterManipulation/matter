import CryptoKit
import Foundation

struct PageFileKey: Hashable {
    let bytes: Int
    let hash: String
}

struct PageList: Codable, Equatable {
    let build: String
    let page: String
    let files: [String]

    private let sizes: [Int]?
    private let hashes: [String]?

    var keys: [PageFileKey]? {
        guard let sizes, let hashes else { return nil }
        return zip(sizes, hashes).map { PageFileKey(bytes: $0.0, hash: $0.1) }
    }

    private enum CodingKeys: String, CodingKey { case build, page, files, sizes, hashes }

    init(build: String, page: String, files: [String], sizes: [Int]? = nil, hashes: [String]? = nil) throws {
        guard !build.isEmpty, validFingerprint(page), files.contains("/"), Set(files).count == files.count,
              files.allSatisfy(isPagePath) else { throw PhoneFailure(.pageUnreadable) }
        if let hashes {
            guard let sizes, sizes.count == files.count, hashes.count == files.count,
                hashes.allSatisfy(validFingerprint)
            else { throw PhoneFailure(.pageUnreadable) }
            var total = 0
            for size in sizes {
                guard size >= 0, size <= Int.max - total else { throw PhoneFailure(.pageUnreadable) }
                total += size
            }
        }
        self.build = build
        self.page = page
        self.files = files
        self.sizes = hashes == nil ? nil : sizes
        self.hashes = hashes
    }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        let hashes = try fields.contains(.hashes) ? fields.decode([String].self, forKey: .hashes) : nil
        try self.init(build: fields.decode(String.self, forKey: .build), page: fields.decode(String.self, forKey: .page),
            files: fields.decode([String].self, forKey: .files),
            sizes: hashes == nil ? nil : fields.decode([Int].self, forKey: .sizes), hashes: hashes)
    }
}

private func isPagePath(_ path: String) -> Bool {
    guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("?"), !path.contains("#"),
          let decoded = path.removingPercentEncoding, !decoded.contains("\\"),
          !decoded.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { return false }
    let parts = decoded.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
    guard let first = parts.first, !["attachments", "quarks", "computers", "files", "mcp-apps"].contains(first) else { return false }
    return !parts.contains(".") && !parts.contains("..")
}

struct CachedFile {
    let url: URL
    let headers: [String: String]
}

struct KeptPage {
    let inventory: PageList
    let files: [String: CachedFile]

    func file(_ path: String) -> CachedFile? { files[path] }
}

struct PageDocument {
    private enum State {
        case empty, shown(KeptPage), failed(KeptPage)
    }

    private var state = State.empty

    var page: KeptPage? {
        if case .shown(let kept) = state { return kept }
        return nil
    }

    var retryPage: KeptPage? {
        if case .failed(let kept) = state { return kept }
        return nil
    }

    mutating func show(_ kept: KeptPage) -> Bool {
        guard kept.inventory.page != page?.inventory.page else { return false }
        state = .shown(kept)
        return true
    }

    mutating func processTerminated() -> KeptPage? {
        guard let page else { return nil }
        close()
        return page
    }

    mutating func failed() {
        if let page { state = .failed(page) }
    }

    mutating func close() { state = .empty }
}

actor PageCache {
    private struct Entry: Codable {
        let bytes: Int
        let headers: [String: String]
    }

    private struct Index: Codable {
        let inventory: PageList
        let entries: [Entry]
    }

    private struct Candidate {
        let url: URL
        let path: String
        let entry: Entry
    }

    private let root: URL
    private let fs = FileManager.default
    private var pointer: URL { root.appendingPathComponent("shown") }

    init(root: URL) { self.root = root }

    func lastShown() throws -> KeptPage? {
        let bytes: Data
        do { bytes = try Data(contentsOf: pointer) }
        catch CocoaError.fileReadNoSuchFile { return nil }
        do {
            guard let name = String(data: bytes, encoding: .utf8), let page = try kept(name) else {
                throw PhoneFailure(.pageUnreadable)
            }
            return page
        } catch let failure as PhoneFailure where failure.code == .pageUnreadable {
            try discard(pointer)
            throw failure
        }
    }

    func markShown(_ page: KeptPage) throws {
        try Data(page.inventory.page.utf8).write(to: pointer, options: .atomic)
    }

    func kept(_ page: String) throws -> KeptPage? {
        guard validFingerprint(page) else { throw PhoneFailure(.pageUnreadable) }
        let folder = destination(page)
        do { return try verify(page, in: folder) }
        catch {
            try discard(folder)
            throw PhoneFailure(.pageUnreadable)
        }
    }

    private func discard(_ item: URL) throws {
        do { try fs.removeItem(at: item) }
        catch CocoaError.fileNoSuchFile {}
        catch { throw PhoneFailure(.writeFailed) }
    }

    private func verify(_ page: String, in folder: URL) throws -> KeptPage? {
        let bytes: Data
        do { bytes = try Data(contentsOf: folder.appendingPathComponent("index.json")) }
        catch CocoaError.fileReadNoSuchFile {
            if fs.fileExists(atPath: folder.path) { throw PhoneFailure(.pageUnreadable) }
            return nil
        }
        let index = try JSONDecoder().decode(Index.self, from: bytes)
        guard index.inventory.page == page, index.inventory.files.count == index.entries.count,
              try stagedFingerprint(folder, index.inventory.files, index.entries.map(\.bytes)) == page
        else { throw PhoneFailure(.pageUnreadable) }
        return try opened(folder, index)
    }

    func prepare(
        _ list: PageList, from origin: Origin, fetch: @escaping (String, String) async throws -> HTTPAnswer,
                 progress: (Int) async -> Void = { _ in }, validate: () async throws -> Void) async throws -> KeptPage {
        guard validFingerprint(list.page) else { throw PhoneFailure(.pageUnreadable) }
        // Evicted corrupt cache is treated as a miss so this pass downloads fresh.
        let existing: KeptPage?
        do { existing = try kept(list.page) }
        catch let failure as PhoneFailure where failure.code == .pageUnreadable { existing = nil }
        if let existing { return existing }
        try fs.createDirectory(at: root, withIntermediateDirectories: true)
        var isolated = root
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try isolated.setResourceValues(attributes)
        let stage = root.appendingPathComponent("incoming-\(UUID())", isDirectory: true)
        try fs.createDirectory(at: stage, withIntermediateDirectories: false)
        defer { if fs.fileExists(atPath: stage.path) { try? fs.removeItem(at: stage) } }

        let indexed = Array(list.files.enumerated())
        let keys = list.keys
        let candidates = try keys.map { try reuseCandidates(Set($0)) } ?? [:]
        let reused: [Candidate?] = try indexed.map { position, path in
            guard path != "/", let key = keys?[position] else { return nil }
            return try reuse(
                candidates[key] ?? [], at: stage.appendingPathComponent(String(position)), path: path, key: key)
        }
        let total = keys?.reduce(0) { $0 + $1.bytes } ?? indexed.count
        var done = reused.compactMap { $0?.entry.bytes }.reduce(0, +)
        func percent() -> Int { total == 0 ? 100 : Int(100 * Double(done) / Double(total)) }
        await progress(percent())

        var entries: [Entry] = []
        // Match Android's bounded fan-out. A failed batch drains before its stage is removed.
        for start in stride(from: 0, to: indexed.count, by: 8) {
            let batch = indexed[start..<min(indexed.count, start + 8)]
            let completed = try await withThrowingTaskGroup(of: (Int, Entry).self) { group in
                var completed: [(Int, Entry)] = []
                for (position, path) in batch {
                    let copy = reused[position]
                    if let copy, copy.path == path {
                        completed.append((position, copy.entry))
                        continue
                    }
                    group.addTask {
                        let answer = try await fetch(path, copy == nil ? "GET" : "HEAD")
                        let headers = renamedHeaders(answer.headers, from: origin)
                        // A renamed file keeps its bytes. Its new path gives it its own response headers.
                        let count = copy?.entry.bytes ?? answer.body.count
                        guard answer.status == 200, headers["content-encoding"] == nil || headers["content-encoding"] == "identity",
                              headers["content-length"].map({ Int($0) == count }) ?? true,
                              path != "/" || headers["content-security-policy"]?.isEmpty == false
                        else { throw PhoneFailure(.pageUnreadable) }
                        if let key = keys?[position] {
                            guard count == key.bytes, copy != nil || fileHash(answer.body) == key.hash
                            else { throw PhoneFailure(.pageUnreadable) }
                        }
                        if copy == nil { try answer.body.write(to: stage.appendingPathComponent(String(position))) }
                        return (position, Entry(bytes: count, headers: headers))
                    }
                }
                for try await entry in group { completed.append(entry) }
                return completed.sorted { $0.0 < $1.0 }
            }
            let before = done
            for (position, entry) in completed {
                entries.append(entry)
                if reused[position] == nil { done += keys == nil ? 1 : entry.bytes }
            }
            if done != before { await progress(percent()) }
        }
        guard try stagedFingerprint(stage, list.files, entries.map(\.bytes)) == list.page else {
            throw PhoneFailure(.pageUnreadable)
        }
        try await validate()
        try Task.checkCancellation()
        if let existing = try kept(list.page) { return existing }
        let index = Index(inventory: list, entries: entries)
        try JSONEncoder().encode(index).write(to: stage.appendingPathComponent("index.json"))
        let ready = destination(list.page)
        let page = try opened(ready, index)
        // A directory move on the same volume publishes the whole verified page.
        try fs.moveItem(at: stage, to: ready)
        return page
    }

    private func reuseCandidates(_ wanted: Set<PageFileKey>) throws -> [PageFileKey: [Candidate]] {
        let sizes = Set(wanted.map(\.bytes))
        var candidates: [PageFileKey: [Candidate]] = [:]
        for name in try fs.contentsOfDirectory(atPath: root.path) where name.hasPrefix("page-") {
            let folder = root.appendingPathComponent(name, isDirectory: true)
            guard let data = try? Data(contentsOf: folder.appendingPathComponent("index.json")),
                let index = try? JSONDecoder().decode(Index.self, from: data),
                folder == destination(index.inventory.page), index.entries.count == index.inventory.files.count
            else { continue }
            let keys = index.inventory.keys
            for (position, entry) in index.entries.enumerated() where sizes.contains(entry.bytes) {
                let url = folder.appendingPathComponent(String(position))
                let key: PageFileKey
                if let expected = keys?[position] {
                    guard expected.bytes == entry.bytes else { continue }
                    key = expected
                } else {
                    guard let bytes = try? Data(contentsOf: url), bytes.count == entry.bytes else { continue }
                    key = PageFileKey(bytes: bytes.count, hash: fileHash(bytes))
                }
                if wanted.contains(key) {
                    candidates[key, default: []].append(
                        Candidate(url: url, path: index.inventory.files[position], entry: entry))
                }
            }
        }
        return candidates
    }

    private func reuse(_ candidates: [Candidate], at target: URL, path: String, key: PageFileKey) throws -> Candidate? {
        let ordered = candidates.filter { $0.path == path } + candidates.filter { $0.path != path }
        for candidate in ordered {
            guard let bytes = try? Data(contentsOf: candidate.url), bytes.count == key.bytes,
                fileHash(bytes) == key.hash
            else { continue }
            try bytes.write(to: target)
            return candidate
        }
        return nil
    }

    func prune(keeping fingerprints: Set<String>, removeInterrupted: Bool = false) throws {
        let names: [String]
        do { names = try fs.contentsOfDirectory(atPath: root.path) }
        catch CocoaError.fileReadNoSuchFile { return }
        for name in names where (removeInterrupted && name.hasPrefix("incoming-")) ||
            (name.hasPrefix("page-") && !fingerprints.contains(String(name.dropFirst("page-".count)))) {
            try fs.removeItem(at: root.appendingPathComponent(name))
        }
    }

    func reset() throws {
        do { try fs.removeItem(at: root) }
        catch CocoaError.fileNoSuchFile { }
    }

    private func destination(_ page: String) -> URL { root.appendingPathComponent("page-\(page)", isDirectory: true) }

    private func opened(_ folder: URL, _ index: Index) throws -> KeptPage {
        let files = Dictionary(uniqueKeysWithValues: index.inventory.files.enumerated().map { position, path in
            (path, CachedFile(url: folder.appendingPathComponent(String(position)), headers: index.entries[position].headers))
        })
        guard files["/"]?.headers["content-security-policy"]?.isEmpty == false else { throw PhoneFailure(.pageUnreadable) }
        return KeptPage(inventory: index.inventory, files: files)
    }
}

private func base64url(_ bytes: SHA256.Digest) -> String {
    Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}

private func fileHash(_ data: Data) -> String { base64url(SHA256.hash(data: data)) }

/// Matter hashes the served pathname, a NUL, its byte count, a NUL, then its bytes, in inventory order.
private func stagedFingerprint(_ folder: URL, _ paths: [String], _ lengths: [Int]) throws -> String {
    var hash = SHA256()
    for (position, path) in paths.enumerated() {
        let file = try FileHandle(forReadingFrom: folder.appendingPathComponent(String(position)))
        defer { try? file.close() }
        let size = lengths[position]
        guard size >= 0, try file.seekToEnd() == UInt64(size) else { throw PhoneFailure(.pageUnreadable) }
        try file.seek(toOffset: 0)
        hash.update(data: Data("\(path)\0\(size)\0".utf8))
        while let chunk = try file.read(upToCount: 64 * 1024), !chunk.isEmpty {
            hash.update(data: chunk)
        }
    }
    return base64url(hash.finalize())
}
