import Foundation
import XCTest

final class PageTests: XCTestCase {
    private let fingerprint = "bCePP3z8fadUojoZtadc_B8yUsFEYFYP8chxBNg_nnE"
    private let paths = ["/", "/assets/Studio%20sample.bin", "/vendor/effect/Hash"]

    func testStagingPublishesOnlyTheServerFingerprint() async throws {
        let (root, cache, list, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        let page = try await cache.prepare(
            list, from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        XCTAssertEqual(page.inventory.page, fingerprint)
        let stored = try XCTUnwrap(page.file(paths[1]))
        XCTAssertEqual(try Data(contentsOf: stored.url), Data([0, 127, 128, 255, 10]))
        XCTAssertNil(page.file("/vendor/effect/Hash.js"))
        let before = try await cache.lastShown()
        XCTAssertNil(before)
        try await cache.markShown(page)
        let after = try await cache.lastShown()
        XCTAssertEqual(after?.inventory.page, fingerprint)
    }

    func testOneChangedByteDiscardsAnOtherwiseCompleteTransfer() async throws {
        let (root, cache, list, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        do {
            _ = try await cache.prepare(
                list, from: origin, fetch: { path, _ in try self.fixture(path, changed: true) }, validate: {})
            XCTFail("Published a different page under the server fingerprint")
        } catch {
            XCTAssertEqual((error as? PhoneFailure)?.code, .pageUnreadable)
        }
        let kept = try await cache.kept(fingerprint)
        XCTAssertNil(kept)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: root.path).isEmpty)
    }

    func testTerminatedDocumentLoadsTheSameVerifiedPage() async throws {
        let (root, cache, list, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        let kept = try await cache.prepare(
            list, from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        var document = PageDocument()
        XCTAssertTrue(document.show(kept))
        XCTAssertFalse(document.show(kept))

        let reload = document.processTerminated().map { document.show($0) }
        XCTAssertEqual(reload, true)
    }

    func testOfflineStartupRetryCanReopenTheFailedDocument() throws {
        let list = try PageList(build: "build", page: fingerprint, files: ["/"])
        let kept = KeptPage(inventory: list, files: [:])
        var document = PageDocument()
        XCTAssertTrue(document.show(kept))
        document.failed()
        XCTAssertNil(document.page)
        let retried = document.retryPage.map { document.show($0) }
        XCTAssertEqual(retried, true)
        XCTAssertEqual(document.page?.inventory.page, fingerprint)
    }

    func testRetryFetchesTheSameFingerprintAfterSavedPageFailsVerification() async throws {
        let (root, cache, list, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        let original = try await cache.prepare(
            list, from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        try await cache.markShown(original)
        let damaged = try XCTUnwrap(original.file(paths[1]))
        try Data([0, 127, 129, 255, 10]).write(to: damaged.url)

        do {
            _ = try await cache.lastShown()
            XCTFail("Opened a damaged page")
        } catch let failure as PhoneFailure {
            XCTAssertEqual(failure.code, .pageUnreadable)
        }
        let afterFailure = try await cache.lastShown()
        XCTAssertNil(afterFailure)
        let retried = try await cache.prepare(
            list, from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        let restored = try XCTUnwrap(retried.file(paths[1]))
        XCTAssertEqual(try Data(contentsOf: restored.url), Data([0, 127, 128, 255, 10]))
    }

    func testInventoryRejectsRoutesOutsideThePageAndMissingDocument() throws {
        for path in ["//else.test/a", "/../files/a", "/%2E%2E/files/a", "/files/a", "/quarks/a", "/attachments/a",
                     "/assets/x?other=1", "/assets/x#anchor", "/"] {
            XCTAssertThrowsError(try PageList(build: "build", page: fingerprint, files: ["/", path]))
        }
        XCTAssertThrowsError(try PageList(build: "build", page: fingerprint, files: ["/index.html"]))
    }

    func testInventoryRejectsInvalidFileMetadata() throws {
        let hash = Self.hashes[0]
        let cases = [([102, 5], [hash]), ([102], [hash, hash]), ([102], ["!" + hash.dropFirst()]), ([-1], [hash])]
        for (sizes, hashes) in cases {
            let body = try JSONSerialization.data(withJSONObject: [
                "build": "build", "page": fingerprint, "files": ["/"], "sizes": sizes, "hashes": hashes,
            ])
            XCTAssertThrowsError(try JSONDecoder().decode(PageList.self, from: body), "sizes=\(sizes) hashes=\(hashes)") {
                XCTAssertEqual(($0 as? PhoneFailure)?.code, .pageUnreadable)
            }
        }
    }

    func testASecondPageFetchesOnlyTheNewBytes() async throws {
        let (root, cache, list, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        let older = try await cache.prepare(
            list, from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        let fetched = Transfer()
        let kept = try await cache.prepare(
            nextList(), from: origin,
            fetch: { path, method in
                await fetched.fetch("\(method) \(path)")
                return try self.newerFile(path, method)
            }, validate: {})
        let pathsFetched = await fetched.paths
        XCTAssertEqual(Set(pathsFetched), ["GET /", "HEAD \(renamed)"])
        XCTAssertEqual(pathsFetched.count, 2)
        XCTAssertEqual(kept.file(renamed)?.headers["content-type"], "text/javascript")
        try await cache.prune(keeping: [kept.inventory.page])
        XCTAssertFalse(FileManager.default.fileExists(atPath: try XCTUnwrap(older.file(paths[1])).url.path))
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(kept.file(paths[1])).url), try fixture(paths[1]).body)
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(kept.file(renamed)).url), try fixture(paths[2]).body)
    }

    func testASecondPageGetsNewPolicyForAnUnchangedDocument() async throws {
        let (root, cache, _, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        _ = try await cache.prepare(
            hashedServerList(), from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        let next = try PageList(
            build: "next", page: "UQqeTmoVoVpvBoezYFlvKknMGyfRObVMEIv-kEFRbaY", files: ["/", paths[1], renamed],
            sizes: [91, 5, 27], hashes: Self.serverHashes)
        let policy = "default-src 'self'"
        let fetched = Transfer()
        _ = try await cache.prepare(
            next, from: origin,
            fetch: { path, method in
                if path != "/" { return try self.newerFile(path, method) }
                await fetched.fetch(method)
                return try self.fixture(path, policy: policy)
            }, validate: {})
        let documentRequests = await fetched.paths
        XCTAssertEqual(documentRequests, ["GET"])
        let reopened = try await PageCache(root: root).kept(next.page)
        XCTAssertEqual(reopened?.file("/")?.headers["content-security-policy"], policy)
    }

    func testAnInterruptedStageCannotSupplyKeptFiles() async throws {
        let (root, cache, _, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        let older = try await cache.prepare(
            hashedServerList(), from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        let folder = try XCTUnwrap(older.file(paths[1])).url.deletingLastPathComponent()
        try FileManager.default.moveItem(at: folder, to: root.appendingPathComponent("incoming-interrupted"))
        let fetched = Transfer()
        _ = try await cache.prepare(
            nextList(), from: origin,
            fetch: { path, method in
                await fetched.fetch("\(method) \(path)")
                return try self.newerFile(path, method)
            }, validate: {})
        let requests = await fetched.paths
        XCTAssertEqual(requests.sorted(), ["GET /", "GET \(paths[1])", "GET \(renamed)"])
    }

    func testADamagedCandidateIsFetchedAgain() async throws {
        let (root, cache, _, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        let older = try await cache.prepare(
            hashedServerList(), from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        try fixture(paths[1], changed: true).body.write(to: XCTUnwrap(older.file(paths[1])).url)
        let fetched = Transfer()
        let kept = try await cache.prepare(
            nextList(), from: origin,
            fetch: { path, method in
                if method == "GET" { await fetched.fetch(path) }
                return try self.newerFile(path, method)
            }, validate: {})
        let pathsFetched = await fetched.paths
        XCTAssertEqual(Set(pathsFetched), ["/", paths[1]])
        XCTAssertEqual(pathsFetched.count, 2)
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(kept.file(paths[1])).url), try fixture(paths[1]).body)
    }

    func testAWrongFileHashRefusesTheWholePageEvenWhenItsFingerprintMatches() async throws {
        let (root, cache, list, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        let older = try await cache.prepare(
            list, from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        try await cache.markShown(older)
        let bad = try nextList(hashes: [Self.hashes[1], Self.hashes[1], Self.hashes[2]])
        do {
            _ = try await cache.prepare(bad, from: origin, fetch: { try self.newerFile($0, $1) }, validate: {})
            XCTFail("Published a file with the wrong hash")
        } catch let failure as PhoneFailure {
            XCTAssertEqual(failure.code, .pageUnreadable)
        }
        let kept = try await cache.kept(bad.page)
        XCTAssertNil(kept)
        let shown = try await cache.lastShown()
        XCTAssertEqual(shown?.inventory.page, older.inventory.page)
    }

    func testAnInventoryWithoutHashesFetchesEveryFile() async throws {
        let (root, cache, _, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        _ = try await cache.prepare(
            hashedServerList(), from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        let fetched = Transfer()
        _ = try await cache.prepare(
            nextList(hashes: nil), from: origin,
            fetch: { path, method in
                if method == "GET" { await fetched.fetch(path) }
                return try self.newerFile(path, method)
            }, validate: {})
        let pathsFetched = await fetched.paths
        XCTAssertEqual(Set(pathsFetched), ["/", paths[1], renamed])
        XCTAssertEqual(pathsFetched.count, 3)
    }

    func testProgressStartsWithReusedBytesBeforeFetchingAnything() async throws {
        let (root, cache, list, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        _ = try await cache.prepare(list, from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        let transfer = Transfer()
        _ = try await cache.prepare(
            nextList(), from: origin,
            fetch: { path, method in
                if method == "GET" { await transfer.fetch(path) }
                return try self.newerFile(path, method)
            }, progress: { await transfer.progress($0) }, validate: {})
        let first = await transfer.beforeFetch
        let percentages = await transfer.percentages
        XCTAssertEqual(first, [23])
        XCTAssertEqual(percentages, [23, 100])
    }

    func testBundleDownloadsWholePageInOneRequestAndVerifiesInline() async throws {
        let (root, cache, _, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        let list = try hashedServerList()
        let transfer = Transfer()
        let kept = try await cache.prepare(
            list, from: origin,
            fetch: { _, _ in XCTFail("Should not fall back to per-file fetch"); throw PhoneFailure(.pageUnreadable) },
            progress: { await transfer.progress($0) },
            bundle: { page, wanted in
                XCTAssertEqual(page, list.page)
                for path in wanted { await transfer.fetch(path) }
                // Split into tiny 7-byte chunks to verify streaming across arbitrary frame boundaries.
                return self.chunkedStream(try self.framedBundle(wanted) { try self.fixture($0) }, size: 7)
            },
            validate: {})
        let requested = await transfer.paths
        let percentages = await transfer.percentages
        XCTAssertEqual(requested, list.files)
        XCTAssertEqual(kept.inventory.page, fingerprint)
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(kept.file(paths[1])).url), Data([0, 127, 128, 255, 10]))
        XCTAssertGreaterThan(percentages.count, 2)
        XCTAssertEqual(percentages.last, 100)
    }

    func testBundleRequestsOnlyMissingFilesOnAnUpdate() async throws {
        let (root, cache, _, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        _ = try await cache.prepare(
            try hashedServerList(), from: origin, fetch: { path, _ in try self.fixture(path) }, validate: {})
        let bundled = Transfer()
        let fetched = Transfer()
        let kept = try await cache.prepare(
            try nextList(), from: origin,
            fetch: { path, method in
                await fetched.fetch("\(method) \(path)")
                return try self.newerFile(path, method)
            },
            bundle: { _, wanted in
                for path in wanted { await bundled.fetch(path) }
                return self.chunkedStream(try self.framedBundle(wanted) { try self.newerFile($0, "GET") }, size: 16)
            },
            validate: {})
        let bundledPaths = await bundled.paths
        let fetchedPaths = await fetched.paths
        XCTAssertEqual(bundledPaths, ["/"])
        XCTAssertEqual(fetchedPaths, ["HEAD \(renamed)"])
        XCTAssertEqual(kept.file(renamed)?.headers["content-type"], "text/javascript")
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(kept.file(paths[1])).url), Data([0, 127, 128, 255, 10]))
    }

    func testBundleFallsBackWhenOlderDesktopReturns404() async throws {
        let (root, cache, _, _) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        let origin = try PairLink("https://100.64.2.3/pair#example").origin
        let list = try hashedServerList()
        let paired = try Paired(
            computer: Computer(id: "3beaf358-9860-45aa-a5c1-31dee998eaa1", name: "Desktop", origin: origin),
            session: String(repeating: "x", count: 43))
        let client = ComputerProtocol(exchange: { request in
            guard let path = request.url?.path(percentEncoded: true) else { return HTTPAnswer(status: 404, text: "") }
            if path == "/computer/page/bundle" { return HTTPAnswer(status: 404, text: "") }
            return try self.fixture(path)
        })
        let kept = try await cache.prepare(
            list, from: origin,
            fetch: { path, method in try await client.pageFile(paired, path, method: method) },
            bundle: { page, wanted in try await client.pageBundle(paired, page: page, files: wanted) },
            validate: {})
        XCTAssertEqual(kept.inventory.page, fingerprint)
    }

    func testBundleRejectsCorruptOrTruncatedStreamsWithoutPublishing() async throws {
        let (root, cache, _, origin) = try setup()
        defer { try? FileManager.default.removeItem(at: root) }
        let list = try hashedServerList()
        let full = try framedBundle(list.files) { try fixture($0) }
        let corrupt = try framedBundle(list.files) { try fixture($0, changed: true) }
        for bad in [corrupt, full.dropLast(2), full + Data([0])] {
            do {
                _ = try await cache.prepare(
                    list, from: origin,
                    fetch: { _, _ in throw PhoneFailure(.pageUnreadable) },
                    bundle: { _, _ in self.chunkedStream(Data(bad), size: 11) },
                    validate: {})
                XCTFail("Published a bad page bundle")
            } catch let failure as PhoneFailure {
                XCTAssertEqual(failure.code, .pageUnreadable)
            }
        }
        let kept = try await cache.kept(fingerprint)
        XCTAssertNil(kept)
    }

    private func chunkedStream(_ data: Data, size: Int) -> AsyncThrowingStream<Data, Error> {
        AsyncThrowingStream { continuation in
            var index = data.startIndex
            while index < data.endIndex {
                let next = data.index(index, offsetBy: size, limitedBy: data.endIndex) ?? data.endIndex
                continuation.yield(Data(data[index..<next]))
                index = next
            }
            continuation.finish()
        }
    }

    private func framedBundle(_ wanted: [String], source: (String) throws -> HTTPAnswer) throws -> Data {
        var out = Data()
        for path in wanted {
            let answer = try source(path)
            var lowerHeaders: [String: String] = [:]
            for (name, value) in answer.headers { lowerHeaders[name.lowercased()] = value }
            let meta = try JSONSerialization.data(withJSONObject: [
                "path": path, "length": answer.body.count, "headers": lowerHeaders,
            ])
            var len = UInt32(meta.count).bigEndian
            withUnsafeBytes(of: &len) { out.append(contentsOf: $0) }
            out.append(meta)
            out.append(answer.body)
        }
        return out
    }

    private actor Transfer {
        private(set) var paths: [String] = []
        private(set) var percentages: [Int] = []
        private(set) var beforeFetch: [Int] = []

        func fetch(_ path: String) {
            if paths.isEmpty { beforeFetch = percentages }
            paths.append(path)
        }

        func progress(_ percent: Int) { percentages.append(percent) }
    }

    private let renamed = "/vendor/effect/Renamed"
    private static let hashes = [
        "q0FOhlBUIDJZFVBDP42Qv-mUTciMP7_sF2Tnq_2iVeU",
        "WKcdyg-e18fIxdpQcG0KiCIkUmRhTmnt-8_c1QAT-B0",
        "lfO0IYmUcRQEJNwmqRoaSQmJNo98cNivI3myr2bEGC0",
    ]
    private static let serverHashes = ["RgdR8BIzM9SQswP7wova61IA22Rn7REGJ1IvhPUJPDU", hashes[1], hashes[2]]

    private func hashedServerList() throws -> PageList {
        try PageList(
            build: "build", page: fingerprint, files: paths, sizes: [91, 5, 27],
            hashes: Self.serverHashes)
    }

    private func nextList(hashes: [String]? = PageTests.hashes) throws -> PageList {
        var fields: [String: Any] = [
            "build": "next", "page": "R9lp4rlW2mOV4_dz_wimGDw1i0MRNrOqmLvgxKM3BLc",
            "files": ["/", paths[1], renamed],
        ]
        if let hashes {
            fields["sizes"] = [102, 5, 27]
            fields["hashes"] = hashes
        }
        return try JSONDecoder().decode(PageList.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    private func newerFile(_ path: String, _ method: String) throws -> HTTPAnswer {
        if method == "HEAD" {
            XCTAssertEqual(path, renamed)
            return HTTPAnswer(
                status: 200, headers: ["Content-Type": "text/javascript", "Content-Length": "27"], body: Data())
        }
        let original = try fixture(path == renamed ? paths[2] : path)
        if path != "/" { return original }
        let data = original.body + Data("<!-- v2 -->".utf8)
        return HTTPAnswer(
            status: 200,
            headers: [
                "Content-Length": "\(data.count)",
                "Content-Security-Policy": "default-src 'none'",
            ], body: data)
    }

    private func setup() throws -> (URL, PageCache, PageList, Origin) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("page-test-\(UUID())", isDirectory: true)
        return (root, PageCache(root: root), try PageList(build: "build", page: fingerprint, files: paths),
                try PairLink("https://computer.test/pair#example").origin)
    }

    private func fixture(_ path: String, changed: Bool = false, policy: String = "default-src 'none'") throws -> HTTPAnswer {
        let base = try XCTUnwrap(Bundle(for: Self.self).resourceURL).appendingPathComponent("fingerprinted-page")
        let files = ["/": "index.html", paths[1]: "assets/Studio sample.bin", paths[2]: "vendor/effect/Hash.js"]
        var data = try Data(contentsOf: base.appendingPathComponent(XCTUnwrap(files[path])))
        if changed && path == paths[1] { data[2] = 129 }
        return HTTPAnswer(status: 200, headers: ["Content-Length": "\(data.count)",
                                                 "Content-Security-Policy": policy], body: data)
    }
}
