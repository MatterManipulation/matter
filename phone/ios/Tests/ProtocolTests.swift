import Foundation
import XCTest
import os

final class ProtocolTests: XCTestCase {
    private let id = "3beaf358-9860-45aa-a5c1-31dee998eaa1"
    private let address = "https://100.64.2.3:8443"
    private let session = String(repeating: "x", count: 43)

    func testPairLinkKeepsEncodedFragmentAndCanonicalOrigin() throws {
        let link = try PairLink("  HTTPS://Bücher.test:443/pair?from=desktop#one%2Ftwo  ")
        XCTAssertEqual(link.origin.address, "https://xn--bcher-kva.test")
        XCTAssertEqual(link.origin.cookieName, "__Host-matter-443")
        XCTAssertEqual(link.token, "one%2Ftwo")
    }

    func testInvalidPairLinkDoesNotEchoInput() {
        for link in ["", "http://computer.test/pair#secret", "\(address)/pair", "\(address)/other#secret",
                     "https://person@computer.test/pair#secret", "https://computer.test:99999/pair#secret"] {
            XCTAssertThrowsError(try PairLink(link)) { error in
                XCTAssertEqual((error as? PhoneFailure)?.wire, ["code": "COMPUTER_LINK_UNREADABLE"])
            }
        }
    }

    func testJoiningPreservesTheHostAndEncodedPathAndQuery() throws {
        let url = try addressAt(try XCTUnwrap(URL(string: address)), "//elsewhere.test/x%2Fy", "name=a%26b")
        XCTAssertEqual(url.absoluteString, "\(address)//elsewhere.test/x%2Fy?name=a%26b")
        let asked = try XCTUnwrap(ComputerPath(.files, "/computers/\(id)//elsewhere.test/x"))
        XCTAssertEqual(asked.id, id)
        XCTAssertEqual(asked.path, "/files//elsewhere.test/x")
        XCTAssertNil(ComputerPath(.matter, "/computers/not-an-id/file"))
    }

    func testOnlyExactOriginTokensAreRewritten() throws {
        let origin = try PairLink("\(address)/pair#test").origin
        let alternate = "https://100.64.2.3:84430"
        let headers = renamedHeaders([
            "Content-Security-Policy": "img-src \(address)/files/ \(alternate);\tframe-src \(address)/mcp-apps/ \(address)/files/other",
            "Access-Control-Allow-Origin": address, "Set-Cookie": "private", "X-Other": address,
        ], from: origin, computer: id)
        XCTAssertEqual(headers["access-control-allow-origin"], "matter-phone://matter")
        XCTAssertEqual(headers["content-security-policy"],
                       "img-src matter-phone://files/computers/\(id)/ \(alternate);\tframe-src matter-phone://mcp-apps/computers/\(id)/ \(address)/files/other")
        XCTAssertEqual(headers["x-other"], address)
        XCTAssertNil(headers["set-cookie"])
    }

    func testSessionRequiresExactCookieNameAndPort() {
        let name = "__Host-matter-8443"
        let cookies = "\(name)0=other; Secure, \(name) = \(session) ; HttpOnly"
        XCTAssertEqual(sessionCookie(cookies, named: name), session)
        XCTAssertNil(sessionCookie(cookies, named: "__Host-matter-443"))
        XCTAssertNil(sessionCookie("\(name)=short; Secure", named: name))
    }

    func testPairingUsesTheAcceptedCookieAndDeviceName() async throws {
        let cookie = session
        let id = id
        let transport = ComputerProtocol { request in
            switch (request.httpMethod, request.url?.path) {
            case ("HEAD", "/pair"): return HTTPAnswer(status: 200)
            case ("POST", "/pair"):
                guard request.timeoutInterval == 130,
                      request.value(forHTTPHeaderField: "Origin") == "https://100.64.2.3:8443",
                      request.value(forHTTPHeaderField: "Host") == "100.64.2.3:8443",
                      request.httpBody == Data("token=link&code=0421&name=Matter+on+QA+iPhone".utf8)
                else { return HTTPAnswer(status: 403) }
                return HTTPAnswer(status: 204, headers: ["Set-Cookie": "__Host-matter-8443=\(cookie); Secure"])
            case ("GET", "/computer"):
                guard request.value(forHTTPHeaderField: "Cookie") == "__Host-matter-8443=\(cookie)"
                else { return HTTPAnswer(status: 404) }
                return HTTPAnswer(status: 200, text: #"{"id":"\#(id)","name":"Studio","build":"build"}"#)
            default: return HTTPAnswer(status: 500)
            }
        }
        let accepted = try await transport.pair(PairLink("\(address)/pair#link"), code: "0421", device: "QA iPhone")
        XCTAssertEqual(accepted.computer.wire, ["id": id, "name": "Studio", "origin": address])
    }

    func testPairingProbesBeforeItAsksForApproval() async throws {
        var calls: [String] = []
        let client = ComputerProtocol { request in
            let path = request.url!.path
            calls.append("\(request.httpMethod!) \(path)")
            if path == "/pair", request.httpMethod == "HEAD" {
                XCTAssertEqual(request.timeoutInterval, 10)
                return HTTPAnswer(status: 200)
            }
            if request.httpMethod == "POST" {
                return HTTPAnswer(status: 204, headers: ["Set-Cookie": "__Host-matter-8443=\(self.session)"])
            }
            return HTTPAnswer(status: 200, text: #"{"id":"\#(self.id)","name":"Studio","build":"build"}"#)
        }
        _ = try await client.pair(PairLink("\(address)/pair#link"), code: "0421", device: "iPhone") {
            calls.append("show approval")
        }
        XCTAssertEqual(calls, ["HEAD /pair", "show approval", "POST /pair", "GET /computer"])
    }

    @MainActor
    func testPairingShowsCodeOnMainActor() async throws {
        let code = "0421"
        let displayedCode = OSAllocatedUnfairLock(initialState: String?.none)
        let client = ComputerProtocol { request in
            switch (request.httpMethod, request.url?.path) {
            case ("HEAD", "/pair"): return HTTPAnswer(status: 200)
            case ("POST", "/pair"):
                XCTAssertEqual(displayedCode.withLock { $0 }, "0421",
                               "Show the code on the main thread before asking for approval.")
                return HTTPAnswer(status: 403)
            default: return HTTPAnswer(status: 500)
            }
        }
        let link = try await client.readLink("\(address)/pair#link")
        do {
            _ = try await client.pair(link, code: code, device: "iPhone") {
                if Thread.isMainThread { displayedCode.withLock { $0 = code } }
            }
            XCTFail("Pairing succeeded without approval.")
        } catch let failure as PhoneFailure {
            XCTAssertEqual(failure.code, .linkRefused)
        }
    }

    func testSharedNetworkCasesUseOnlyTheConfiguredResolverAndNeverSendAPairingRequest() async throws {
        struct NetworkCase: Decodable {
            let host: String
            let addresses: [String]
            enum Outcome: Decodable {
                case inside, outside, unknown

                init(from decoder: Decoder) throws {
                    let value = try decoder.singleValueContainer()
                    if let inside = try? value.decode(Bool.self) {
                        self = inside ? .inside : .outside
                    } else if try value.decode(String.self) == "unknown" {
                        self = .unknown
                    } else {
                        throw DecodingError.dataCorruptedError(in: value, debugDescription: "Invalid network outcome")
                    }
                }
            }
            let inside: Outcome
        }

        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "network-cases", withExtension: "json"))
        let cases = try JSONDecoder().decode([NetworkCase].self, from: Data(contentsOf: url))
        for row in cases {
            let bytes = try row.addresses.map { try XCTUnwrap(literalAddress($0)) }
            let network = ComputerNetwork(resolve: { host in
                XCTAssertEqual(host, row.host)
                XCTAssertTrue(host.hasSuffix(".ts.net"), "Looked up a name outside ts.net")
                return bytes
            })
            do {
                try await network.check(row.host, pairing: true)
                XCTAssertEqual(row.inside, .inside, row.host)
            } catch let error as PhoneFailure {
                XCTAssertNotEqual(row.inside, .inside, row.host)
                XCTAssertEqual(error.code, row.inside == .unknown ? .unreachable : .linkOutsideNetwork, row.host)
            }
        }

        let client = ComputerProtocol(network: ComputerNetwork(resolve: { _ in
            XCTFail("Looked up an outside domain")
            return []
        })) { _ in
            XCTFail("Asked a computer outside the network")
            return HTTPAnswer(status: 500)
        }
        await failure("COMPUTER_LINK_OUTSIDE_NETWORK") {
            try await client.readLink("https://evilts.net/pair#link")
        }
    }

    func testComputerSessionsUseNoProxy() {
        XCTAssertEqual(privateSession().connectionProxyDictionary?.count, 0)
    }

    func testTwoForwardsReuseTheDocumentsCheckUntilTheNetworkChanges() async throws {
        let origin = try PairLink("https://studio.example.ts.net/pair#test").origin
        let record = Paired(computer: Computer(id: id, name: "Studio", origin: origin), session: session)
        var available = true
        var lookups = 0
        let client = ComputerProtocol(network: ComputerNetwork(resolve: { _ in
            lookups += 1
            return available ? [literalAddress("100.64.2.3")!] : []
        })) { _ in HTTPAnswer(status: 200) }
        let document = client.connectionAttempt()
        let path = try XCTUnwrap(ComputerPath(.matter, "/computers/\(id)/asset"))
        let request = try document.forward(record, path: path, method: "GET", query: nil, headers: [:])

        try await document.checkNetwork(request, computer: "Studio")
        available = false
        try await document.checkNetwork(request, computer: "Studio")
        XCTAssertEqual(lookups, 1)
        client.networkChanged()
        await failure("COMPUTER_UNREACHABLE", computer: "Studio") {
            try await document.checkNetwork(request, computer: "Studio")
        }
        XCTAssertEqual(lookups, 2)
        available = true
        try await document.checkNetwork(request, computer: "Studio")
        XCTAssertEqual(lookups, 3)
    }

    func testFirstPageOpensWhileALowerRankIsStillPending() {
        XCTAssertEqual(firstPageReady([0: "first"], pending: [1]), "first")
    }

    func testFirstPageWaitsForAHigherRank() {
        XCTAssertNil(firstPageReady([1: "fast"], pending: [0]))
        XCTAssertEqual(firstPageReady([1: "fast"], pending: []), "fast")
    }

    func testANewRequestChecksTheNetworkAgainAndDoesNotRevokeTheSession() async throws {
        let origin = try PairLink("https://studio.example.ts.net/pair#test").origin
        let record = Paired(computer: Computer(id: id, name: "Studio", origin: origin), session: session)
        var address = "100.64.0.1"
        var sent = 0
        let client = ComputerProtocol(
            refused: { _ in XCTFail("Revoked a computer that moved outside the network") },
            network: ComputerNetwork(resolve: { _ in [literalAddress(address)!] })
        ) { request in
            sent += 1
            XCTAssertEqual(request.url?.host(), "studio.example.ts.net")
            return HTTPAnswer(status: 200, text: #"{"id":"\#(self.id)","name":"Studio","build":"build"}"#)
        }
        let identity = try await client.identify(record)
        XCTAssertEqual(identity.id, id)
        address = "192.0.2.1"
        await failure("COMPUTER_UNREACHABLE", computer: "Studio") { try await client.availablePage(record) }
        await failure("COMPUTER_UNREACHABLE", computer: "Studio") { try await client.pageFile(record, "/") }
        await failure("COMPUTER_UNREACHABLE", computer: "Studio") { try await client.ticket(record) {} }
        XCTAssertEqual(sent, 1)
    }

    func testLaterAnswerFromEarlierRosterMemberWins() {
        var answers: [Int: String] = [:]
        answers[1] = "fast"
        answers[0] = "slow"
        XCTAssertEqual(pageToShow(nil, answers, page: { $0 }), "slow")
    }

    func testApprovalRejectionWrongResponseAndTransportFailureStayDistinct() async throws {
        let link = try PairLink("\(address)/pair#link")
        for (status, expected) in [(403, "COMPUTER_LINK_REFUSED"), (204, "COMPUTER_ANSWERED_WRONG")] {
            let protocolClient = ComputerProtocol { request in
                HTTPAnswer(status: request.httpMethod == "HEAD" ? 200 : status)
            }
            await failure(expected) { try await protocolClient.pair(link, code: "0421", device: "iPhone") }
        }
        let offline = ComputerProtocol { _ in throw URLError(.notConnectedToInternet) }
        await failure("COMPUTER_UNREACHABLE") { try await offline.pair(link, code: "0421", device: "iPhone") }
        let noIdentity = ComputerProtocol { request in
            if request.httpMethod == "HEAD" { return HTTPAnswer(status: 200) }
            if request.httpMethod == "POST" {
                return HTTPAnswer(status: 204, headers: ["Set-Cookie": "__Host-matter-8443=\(self.session)"])
            }
            return HTTPAnswer(status: 404, headers: ["Matter-Not-Paired": "1"])
        }
        await failure("COMPUTER_ANSWERED_WRONG") { try await noIdentity.pair(link, code: "0421", device: "iPhone") }
    }

    func testTicketRefusesChangedOrUnpairedIdentity() async throws {
        let pair = try record()
        let changed = ComputerProtocol { request in
            if request.url?.path == "/computer/ticket", request.httpMethod == "POST" {
                return HTTPAnswer(status: 200, text: #"{"ticket":"bad","computer":{"id":"b30ac3e4-623d-4513-a137-54ba95ac0a84","name":"Other","build":"build"}}"#)
            }
            return HTTPAnswer(status: 404)
        }
        await failure("COMPUTER_NOT_THE_SAME", computer: "Studio") { try await changed.ticket(pair) {} }
        let ended = ComputerProtocol { _ in HTTPAnswer(status: 404, headers: ["Matter-Not-Paired": "1"]) }
        await failure("COMPUTER_UNPAIRED", computer: "Studio") { try await ended.ticket(pair) {} }
    }

    @MainActor
    func testRefusedSessionCanPairAgainAtTheSameAddress() async throws {
        let previous = try record()
        var saved = [previous]
        let sessions = Sessions(read: { saved }, write: { saved = $0 })
        let link = try PairLink("\(address)/pair#fresh")
        let freshSession = String(repeating: "y", count: 43)
        let client = ComputerProtocol(refused: { try sessions.refuse($0) }) { request in
            if request.httpMethod == "HEAD" { return HTTPAnswer(status: 200) }
            if request.url?.path == "/pair", request.httpMethod == "POST" {
                return HTTPAnswer(status: 204, headers: ["Set-Cookie": "\(link.origin.cookieName)=\(freshSession)"])
            }
            if request.value(forHTTPHeaderField: "Cookie") == "\(link.origin.cookieName)=\(freshSession)" {
                return HTTPAnswer(status: 200, text: #"{"id":"\#(previous.computer.id)","name":"Studio again","build":"build"}"#)
            }
            return HTTPAnswer(status: 404, headers: ["Matter-Not-Paired": "1"])
        }

        await failure("COMPUTER_UNPAIRED", computer: previous.computer.name) { try await client.identify(previous) }
        let reopened = Sessions(read: { saved }, write: { saved = $0 })
        let refused = try XCTUnwrap(reopened.find(previous.computer.id))
        XCTAssertNil(refused.session)
        try await reopened.checkOrigin(link.origin, using: client)
        try reopened.add(await client.pair(link, code: "0421", device: "iPhone"))

        let expected = Paired(computer: Computer(id: id, name: "Studio again", origin: link.origin), session: freshSession)
        XCTAssertEqual(saved, [expected])
    }

    func testUnpairingAsksWithTheRemovedSessionAndReadsTheAnswerAsAComputerDoes() async throws {
        let pair = try record()
        let asked = OSAllocatedUnfairLock(initialState: [URLRequest]())
        func answered(_ reply: @escaping () throws -> HTTPAnswer, _ record: Paired? = nil) async throws -> UnpairedThere {
            await ComputerProtocol { request in
                asked.withLock { $0.append(request) }
                return try reply()
            }.unpair(record ?? pair)
        }
        let unpaired = try await answered { HTTPAnswer(status: 204) }
        XCTAssertEqual(unpaired, .unpaired)
        let request = try XCTUnwrap(asked.withLock { $0 }.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, "\(address)/computer/unpair")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Cookie"), "__Host-matter-8443=\(session)")
        let already = try await answered { HTTPAnswer(status: 404, headers: ["Matter-Not-Paired": "1"]) }
        XCTAssertEqual(already, .already)
        // Matter's own word comes first, as a computer reads it.
        let marked = try await answered { HTTPAnswer(status: 204, headers: ["Matter-Not-Paired": "1"]) }
        XCTAssertEqual(marked, .already)
        for status in [404, 200, 500, 503] {
            let other = try await answered { HTTPAnswer(status: status) }
            XCTAssertEqual(other, .unconfirmed, "\(status)")
        }
        // Only Matter's own word says it had ended this phone's pairing.
        let notOurs = try await answered { HTTPAnswer(status: 404, headers: ["Matter-Not-Paired": "0"]) }
        XCTAssertEqual(notOurs, .unconfirmed)
        let lost = try await answered { throw URLError(.networkConnectionLost) }
        XCTAssertEqual(lost, .unconfirmed)
        // A record that holds no session can't say its pairing there ended: nothing is asked.
        asked.withLock { $0.removeAll() }
        let sessionless = Paired(computer: pair.computer, session: nil)
        let none = try await answered({ HTTPAnswer(status: 204) }, sessionless)
        XCTAssertEqual(none, .unconfirmed)
        XCTAssertTrue(asked.withLock { $0 }.isEmpty)
    }

    func testAComputerThatNeverAnswersAnUnpairIsUnconfirmedAtTheLimitAndItsRequestEnds() async throws {
        let pair = try record()
        let ended = expectation(description: "The request ends")
        let client = ComputerProtocol { _ in
            do { try await Task.sleep(for: .seconds(30)) } catch { ended.fulfill() }
            throw URLError(.cancelled)
        }
        let started = ContinuousClock.now
        let there = await client.unpair(pair, within: .milliseconds(50))
        XCTAssertEqual(there, .unconfirmed)
        XCTAssertLessThan(ContinuousClock.now - started, .seconds(2))
        await fulfillment(of: [ended], timeout: 2)
    }

    func testTicketUsesOneTenSecondRequestWithInlineIdentityAndFallsBackForOlderMatters() async throws {
        let pair = try record()
        let oneRtt = ComputerProtocol { request in
            guard request.timeoutInterval == 10, request.url?.path == "/computer/ticket", request.httpMethod == "POST" else {
                XCTFail("Unexpected request: \(request.httpMethod ?? "") \(request.url?.path ?? "")")
                return HTTPAnswer(status: 500)
            }
            return HTTPAnswer(status: 200, text: #"{"ticket":"one-use","computer":{"id":"\#(pair.computer.id)","name":"Studio","build":"build"}}"#)
        }
        let fast = try await oneRtt.ticket(pair) {}
        XCTAssertEqual(fast, ["door": "wss://100.64.2.3:8443/", "ticket": "one-use"])

        var identified = false
        let legacy = ComputerProtocol { request in
            guard request.timeoutInterval == 10 else { return HTTPAnswer(status: 500) }
            if request.url?.path == "/computer/ticket", request.httpMethod == "POST" {
                return HTTPAnswer(status: 200, text: #"{"ticket":"legacy-use"}"#)
            }
            if request.url?.path == "/computer", request.httpMethod == "GET" {
                identified = true
                return HTTPAnswer(status: 200, text: #"{"id":"\#(pair.computer.id)","name":"Studio","build":"build"}"#)
            }
            return HTTPAnswer(status: 404)
        }
        let slow = try await legacy.ticket(pair) {}
        XCTAssertTrue(identified)
        XCTAssertEqual(slow, ["door": "wss://100.64.2.3:8443/", "ticket": "legacy-use"])
    }

    func testUnavailableControlRoutesKeepTheSession() async throws {
        let pair = try record()
        let routes = ["/computer", "/computer/ticket", "/computer/page"]
        for route in routes {
            for response in [HTTPAnswer(status: 404), HTTPAnswer(status: 404, headers: ["matter-not-paired": "0"]),
                             HTTPAnswer(status: 503)] {
                let client = ComputerProtocol(refused: { _ in XCTFail("Revoked the session on \(response.status)") }) {
                    if $0.url?.path == route { return response }
                    return HTTPAnswer(status: 200, text: #"{"id":"\#(pair.computer.id)","name":"Studio","build":"build"}"#)
                }
                await failure("COMPUTER_UNREACHABLE", computer: "Studio") {
                    switch route {
                    case "/computer": return try await client.identify(pair) as Any
                    case "/computer/ticket": return try await client.ticket(pair) {} as Any
                    default: return try await client.inventory(pair, name: "Studio") as Any
                    }
                }
            }
        }
    }

    func testAFileComesCompressedUnlessItsLengthOrARangeIsAskedFor() throws {
        let client = ComputerProtocol { _ in HTTPAnswer(status: 500) }
        let record = try record()
        let path = try XCTUnwrap(ComputerPath(.matter, "/computers/\(id)/a.js"))
        func asked(_ method: String, _ headers: [String: String] = [:]) throws -> String? {
            try client.forward(record, path: path, method: method, query: nil, headers: headers)
                .value(forHTTPHeaderField: "Accept-Encoding")
        }
        XCTAssertNil(try asked("GET"))
        XCTAssertEqual(try asked("HEAD"), "identity")
        XCTAssertEqual(try asked("GET", ["Range": "bytes=1-3"]), "identity")
    }

    func testADecodedBodyLosesTheEncodingAndLengthItCameUnder() throws {
        func fields(_ headers: [String: String]) throws -> [String: String] {
            try XCTUnwrap(HTTPURLResponse(url: XCTUnwrap(URL(string: address)), statusCode: 200, httpVersion: "HTTP/1.1",
                                          headerFields: headers)).fields
        }
        XCTAssertEqual(try fields(["Content-Type": "text/javascript", "Content-Encoding": "br", "Content-Length": "9"]),
                       ["Content-Type": "text/javascript"])
        XCTAssertEqual(try fields(["Content-Type": "text/plain", "Content-Length": "9"]),
                       ["Content-Type": "text/plain", "Content-Length": "9"])
    }

    func testForwardingKeepsOnlyRangeHeadersFromWebKit() throws {
        let client = ComputerProtocol { _ in HTTPAnswer(status: 500) }
        let record = try record()
        let path = try XCTUnwrap(ComputerPath(.matter, "/computers/\(id)//elsewhere.test/a"))
        let request = try client.forward(record, path: path, method: "HEAD", query: "one=two", headers: [
            "Range": "bytes=1-3", "if-range": "tag", "If-None-Match": "tag", "If-Modified-Since": "date",
            "If-Match": "match", "If-Unmodified-Since": "unmodified", "Cache-Control": "no-cache",
            "Authorization": "browser secret", "Cookie": "wrong", "Origin": "https://wrong.test",
        ])
        XCTAssertEqual(request.url?.absoluteString, "\(address)//elsewhere.test/a?one=two")
        XCTAssertEqual(request.httpMethod, "HEAD")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Range"), "bytes=1-3")
        XCTAssertEqual(request.value(forHTTPHeaderField: "If-Range"), "tag")
        XCTAssertNil(request.value(forHTTPHeaderField: "If-None-Match"))
        XCTAssertNil(request.value(forHTTPHeaderField: "If-Modified-Since"))
        XCTAssertNil(request.value(forHTTPHeaderField: "If-Match"))
        XCTAssertNil(request.value(forHTTPHeaderField: "If-Unmodified-Since"))
        XCTAssertNil(request.value(forHTTPHeaderField: "Cache-Control"))
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(request.value(forHTTPHeaderField: "Cookie"), "__Host-matter-8443=\(session)")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), address)
    }

    func testShownMatchTakesPrecedenceOverEarlierAnswerAndStaysOffline() {
        XCTAssertEqual(pageToShow("shown", [0: "first", 1: "shown"], page: { $0 }), "shown")
        XCTAssertEqual(pageToShow("old", [0: "first", 1: "second"], page: { $0 }), "first")
        XCTAssertNil(pageToShow("old", [:] as [Int: String], page: { $0 }))
        XCTAssertNil(pageToShow(nil, [:] as [Int: String], page: { $0 }))
    }

    func testExternalURLsAllowWebAndMailOnly() {
        for url in ["https://computer.test/a", "http://computer.test", "mailto:person@example.com"] {
            XCTAssertEqual(externalURL(url)?.absoluteString, url)
        }
        for url in ["file:///tmp/app", "javascript:alert(1)", "tel:5555", "https:/no-host", "//relative.test", "mailto:", "mailto://computer.test"] {
            XCTAssertNil(externalURL(url))
        }
    }

    @MainActor
    func testExternalOpenResolvesWithTheSystemAnswerOrFalseForDisallowedURLs() async {
        let opened = await openExternal("https://computer.test/a") { $0.absoluteString == "https://computer.test/a" }
        let refused = await openExternal("mailto:person@example.com") { _ in false }
        let disallowed = await openExternal("file:///tmp/app") { _ in true }
        XCTAssertTrue(opened)
        XCTAssertFalse(refused)
        XCTAssertFalse(disallowed)
    }

    func testAPathMovesWhenItsLinkChangesWithNoLossBetween() {
        let wifi = PhonePath(online: true, links: [.wifi])
        let cellular = PhonePath(online: true, links: [.cellular])
        XCTAssertTrue(cellular.moved(from: wifi))
        XCTAssertFalse(wifi.moved(from: wifi))
        XCTAssertFalse(cellular.moved(from: PhonePath(online: false, links: [.wifi])))
        XCTAssertFalse(PhonePath(online: false).moved(from: wifi))
    }

    func testHapticDropsCallsInsideIntervalWithoutExtendingIt() {
        var interval = HapticInterval()
        XCTAssertTrue(interval.take(at: 2))
        XCTAssertFalse(interval.take(at: 2))
        XCTAssertFalse(interval.take(at: 2.099))
        XCTAssertTrue(interval.take(at: 2.1))
        XCTAssertFalse(interval.take(at: 2.11))
    }

    func testShareUsesOnlyKeptOrForwardedResourcesOnTheThreeServedOrigins() throws {
        let local = try XCTUnwrap(URL(string: "matter-phone://matter/assets/a%20b.jpg?rev=1"))
        guard case .kept(let path) = ServedAddress(local)?.resource else { return XCTFail("Expected a kept file") }
        XCTAssertEqual(path, "/assets/a%20b.jpg")
        let record = try record()
        let client = ComputerProtocol { _ in HTTPAnswer(status: 500) }
        for (host, prefix) in [("matter", ""), ("files", "/files"), ("mcp-apps", "/mcp-apps")] {
            let url = try XCTUnwrap(URL(string: "matter-phone://\(host)/computers/\(id)//other.test/a%2Fb?one=a%26b"))
            guard case .computer(let routed, let query) = ServedAddress(url)?.resource else {
                XCTFail("Missing forwarded file on \(host)")
                continue
            }
            let get = try client.forward(record, path: routed, method: "GET", query: query, headers: [:])
            XCTAssertEqual(get.url?.absoluteString, "\(address)\(prefix)//other.test/a%2Fb?one=a%26b")
            XCTAssertEqual(get.httpMethod, "GET")
            XCTAssertEqual(get.value(forHTTPHeaderField: "Cookie"), "__Host-matter-8443=\(session)")
        }
        for raw in ["https://matter/assets/a.jpg", "matter-phone://other/assets/a.jpg",
                    "matter-phone://%6Datter/assets/a.jpg", "matter-phone://matter:443/assets/a.jpg",
                    "matter-phone://name@matter/assets/a.jpg", "matter-phone://files/assets/a.jpg",
                    "matter-phone://mcp-apps/computers/bad-id/file"] {
            XCTAssertNil(ServedAddress(try XCTUnwrap(URL(string: raw)))?.resource, raw)
        }
    }

    func testTheRemainingNativeCodesCarryNoSecretsOrWords() throws {
        for (code, literal) in [
            (PhoneCode.isThisOne, "COMPUTER_IS_THIS_ONE"), (.alreadyAdded, "COMPUTER_ALREADY_ADDED"),
            (.notAdded, "COMPUTER_NOT_ADDED"), (.storeUnreadable, "COMPUTERS_UNREADABLE"),
            (.writeFailed, "HOME_FILE_WRITE_FAILED"), (.pageUnreadable, "PHONE_PAGE_UNREADABLE"),
            (.webViewUnsupported, "PHONE_WEBVIEW_UNSUPPORTED"), (.cameraDenied, "PHONE_CAMERA_PERMISSION_DENIED"),
            (.cameraUnavailable, "PHONE_CAMERA_UNAVAILABLE"), (.linkCannotOpen, "PHONE_LINK_CANNOT_OPEN"),
            (.debugReachUnreadable, "PHONE_DEBUG_REACH_UNREADABLE"),
        ] {
            XCTAssertEqual(PhoneFailure(code).wire, ["code": literal])
        }
        let pair = try record()
        XCTAssertThrowsError(try accepting(pair, in: [], ownID: id)) {
            XCTAssertEqual(($0 as? PhoneFailure)?.wire, ["code": "COMPUTER_IS_THIS_ONE"])
        }
        XCTAssertThrowsError(try accepting(pair, in: [pair], ownID: nil)) {
            XCTAssertEqual(($0 as? PhoneFailure)?.wire, ["code": "COMPUTER_ALREADY_ADDED", "computer": "Studio"])
        }
    }

    private func record() throws -> Paired {
        let origin = try PairLink("\(address)/pair#link").origin
        return Paired(computer: Computer(id: id, name: "Studio", origin: origin), session: session)
    }

    private func failure<T>(_ code: String, computer: String? = nil, _ work: () async throws -> T,
                            file: StaticString = #filePath, line: UInt = #line) async {
        do {
            _ = try await work()
            XCTFail("Expected \(code)", file: file, line: line)
        } catch {
            var expected = ["code": code]
            expected["computer"] = computer
            XCTAssertEqual((error as? PhoneFailure)?.wire, expected, file: file, line: line)
        }
    }
}
