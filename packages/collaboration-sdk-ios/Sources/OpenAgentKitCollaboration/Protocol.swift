import Foundation

public enum JSONValue: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode([JSONValue].self) { self = .array(value) }
        else { self = .object(try container.decode([String: JSONValue].self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    public var string: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    public var object: JSONObject? {
        if case .object(let value) = self { return value }
        return nil
    }

    var array: [JSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }
}

public typealias JSONObject = [String: JSONValue]

public struct CollaborationError: LocalizedError, Sendable, Equatable {
    public let code: String
    public init(_ code: String) { self.code = code }
    public var errorDescription: String? { code }
}

public struct DeviceCredentials: Codable, Sendable {
    public let deviceId: String
    public let groupId: String
    public let scopes: [String]
    public let token: String

    public init(deviceId: String, groupId: String, scopes: [String], token: String) {
        self.deviceId = deviceId
        self.groupId = groupId
        self.scopes = scopes
        self.token = token
    }
}

public struct CollaborationSession: Codable, Sendable, Identifiable {
    public let id: String
    public let remoteId: String?
    public let version: Int
    public let status: String?
}

public struct SessionItems: Codable, Sendable {
    public let data: [JSONObject]
    public let nextPage: String?
    enum CodingKeys: String, CodingKey { case data, nextPage = "next_page" }
}

public enum RuntimeEvent: Sendable {
    case connection(ConnectionState)
    case sessionChanged(id: String, reset: Bool)
    case sessionDelta(id: String, event: JSONObject)
    case error(CollaborationError)
}

public enum ConnectionState: String, Sendable {
    case disconnected, connecting, online, reconnecting, rejected
}

public struct ToolInvocation: Sendable {
    public let id: UUID
    public let sessionId: String
    public let turnId: String
    public let callId: String
    public let arguments: JSONObject
}

public struct ToolDefinition: Sendable {
    public let name: String
    public let description: String
    public let parameters: JSONObject
    public let approval: Bool
    public let connectionBound: Bool
    let execute: @Sendable (ToolInvocation) async throws -> JSONValue

    public init(
        name: String,
        description: String,
        parameters: JSONObject,
        approval: Bool = true,
        connectionBound: Bool = false,
        execute: @escaping @Sendable (ToolInvocation) async throws -> JSONValue
    ) {
        self.name = name
        self.description = description
        self.parameters = parameters
        self.approval = approval
        self.connectionBound = connectionBound
        self.execute = execute
    }

    var wire: JSONValue {
        .object([
            "name": .string(name), "description": .string(description),
            "parameters": .object(parameters), "approval": .bool(approval),
            "connectionBound": .bool(connectionBound)
        ])
    }
}
