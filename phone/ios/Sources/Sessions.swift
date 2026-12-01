import Foundation
import Security

@MainActor
final class Sessions {
    // The entire ordered roster is one atomic Keychain value. The native
    // store never syncs it or makes it available to a backup or migration.
    // Debug and Release builds are isolated by their distinct application-identifier
    // Keychain access groups, so both share this constant service name.
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.mattermanipulation.phone.computers",
        kSecAttrAccount as String: "computers-v1",
        kSecAttrSynchronizable as String: false,
    ]

    private let write: ([Paired]) throws -> Void
    private var held: [Paired]?

    convenience init() { self.init(read: Self.read, write: Self.write) }

    init(read: () throws -> [Paired], write: @escaping ([Paired]) throws -> Void) {
        held = try? read()
        self.write = write
    }

    var snapshot: [String: Any] {
        guard let held else {
            return ["ok": false, "problem": [
                "code": PhoneCode.storeUnreadable.rawValue,
                "message": "This phone can't read the computers it reaches.",
                "guidance": "Close Matter and open it again. If it still can't, pair your computers again.",
            ]]
        }
        return ["ok": true, "computers": held.map(\.computer.wire)]
    }

    func all() throws -> [Paired] {
        guard let held else { throw PhoneFailure(.storeUnreadable) }
        return held
    }

    func find(_ id: String) -> Paired? { held?.first { $0.computer.id == id } }

    func isCurrent(_ record: Paired) -> Bool {
        guard let current = find(record.computer.id) else { return false }
        return current.computer == record.computer && current.session == record.session
    }

    func remember(_ page: String, for record: Paired) throws {
        try requireCurrent(record)
        guard find(record.computer.id)?.page != page else { return }
        try save(all().map { current in
            current.computer.id == record.computer.id
                ? Paired(computer: current.computer, session: current.session, page: page) : current
        })
    }

    func requireCurrent(_ record: Paired) throws {
        guard isCurrent(record) else { throw PhoneFailure(.notAdded) }
    }

    func checkOrigin(_ origin: Origin, using client: ComputerProtocol) async throws {
        guard let same = try all().first(where: { $0.computer.origin == origin }), same.session != nil else { return }
        do { _ = try await client.identify(same) }
        catch let failure as PhoneFailure where failure.code.sessionRefused { return }
        throw PhoneFailure(.alreadyAdded, same.computer.name)
    }

    func isRefused(_ record: Paired) -> Bool {
        guard let current = find(record.computer.id) else { return false }
        return current.computer == record.computer && current.session == nil
    }

    func refuse(_ record: Paired) throws {
        guard isCurrent(record), record.session != nil else { return }
        let records = try all().map { current in
            current.computer.id == record.computer.id
                ? Paired(computer: current.computer, session: nil, page: current.page) : current
        }
        // If the Keychain write fails, this process must still stop using the refused session.
        defer { held = records }
        try write(records)
    }

    func add(_ record: Paired) throws { try save(accepting(record, in: all(), ownID: nil)) }

    func remove(_ id: String) throws {
        let records = try all()
        guard records.contains(where: { $0.computer.id == id }) else { throw PhoneFailure(.notAdded) }
        try save(records.filter { $0.computer.id != id })
    }

    func reset() throws {
        guard held == nil else { return }
        let status = SecItemDelete(Self.query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw PhoneFailure(.writeFailed) }
        held = []
    }

    private static func read() throws -> [Paired] {
        var query = query
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let data = item as? Data,
              let records = try? JSONDecoder().decode([Paired].self, from: data), records.allSatisfy(\.valid),
              Set(records.map(\.computer.id)).count == records.count,
              Set(records.map(\.computer.origin.address)).count == records.count
        else { throw PhoneFailure(.storeUnreadable) }
        return records
    }

    private func save(_ records: [Paired]) throws {
        try write(records)
        held = records
    }

    private static func write(_ records: [Paired]) throws {
        guard let data = try? JSONEncoder().encode(records) else { throw PhoneFailure(.writeFailed) }
        let replacement = [kSecValueData as String: data]
        let query = Self.query
        let status = SecItemUpdate(query as CFDictionary, replacement as CFDictionary)
        if status == errSecItemNotFound {
            var attributes = query
            attributes[kSecValueData as String] = data
            attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess else { throw PhoneFailure(.writeFailed) }
        } else if status != errSecSuccess {
            throw PhoneFailure(.writeFailed)
        }
    }
}
