import Foundation
import Security

public protocol CredentialStore: Sendable {
    func load() throws -> DeviceCredentials?
    func save(_ credential: DeviceCredentials) throws
    func clear() throws
}

public struct KeychainCredentialStore: CredentialStore {
    private let service: String
    private let account: String

    public init(service: String, endpoint: URL) {
        self.service = service
        self.account = endpoint.absoluteString
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    public func load() throws -> DeviceCredentials? {
        var request = query
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else {
            throw CollaborationError("keychain_read_failed")
        }
        return try JSONDecoder().decode(DeviceCredentials.self, from: data)
    }

    public func save(_ credential: DeviceCredentials) throws {
        let data = try JSONEncoder().encode(credential)
        let values = [kSecValueData as String: data]
        let status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw CollaborationError("keychain_write_failed") }
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else {
            throw CollaborationError("keychain_write_failed")
        }
    }

    public func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw CollaborationError("keychain_delete_failed")
        }
    }
}

public enum InvocationClaim: Sendable, Equatable {
    case execute
    case completed(JSONObject)
    case unknown
}

public protocol InvocationJournal: Sendable {
    func claim(device: UUID, invocation: UUID, replay: Bool) async throws -> InvocationClaim
    func complete(device: UUID, invocation: UUID, result: JSONObject) async throws
}

public actor FileInvocationJournal: InvocationJournal {
    private struct Record: Codable { var result: JSONObject? }
    private let root: URL

    public init(root: URL) { self.root = root }

    public func claim(device: UUID, invocation: UUID, replay: Bool) throws -> InvocationClaim {
        let file = path(device, invocation)
        if let data = try? Data(contentsOf: file) {
            let record = try JSONDecoder().decode(Record.self, from: data)
            return record.result.map(InvocationClaim.completed) ?? .unknown
        }
        if replay { return .unknown }
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        do {
            try JSONEncoder().encode(Record()).write(to: file, options: [.withoutOverwriting, .completeFileProtection])
        } catch let error as CocoaError where error.code == .fileWriteFileExists {
            return .unknown
        }
        return .execute
    }

    public func complete(device: UUID, invocation: UUID, result: JSONObject) throws {
        try JSONEncoder().encode(Record(result: result))
            .write(to: path(device, invocation), options: [.atomic, .completeFileProtection])
    }

    private func path(_ device: UUID, _ invocation: UUID) -> URL {
        root.appendingPathComponent(device.uuidString, isDirectory: true)
            .appendingPathComponent(invocation.uuidString + ".json")
    }
}
