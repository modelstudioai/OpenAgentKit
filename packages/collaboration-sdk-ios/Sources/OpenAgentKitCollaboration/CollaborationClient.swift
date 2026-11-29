import Foundation

public actor CollaborationClient {
    private struct Envelope<Value: Decodable>: Decodable { let data: Value }
    private struct ErrorEnvelope: Decodable {
        struct Detail: Decodable { let code: String }
        let error: Detail
    }
    private struct Command: Decodable { let status: String }

    private let endpoint: URL
    private let runtimeURL: URL
    private let store: any CredentialStore
    private let journal: any InvocationJournal
    private let transport: URLSession
    private let notifications: AsyncStream<RuntimeEvent>.Continuation
    public nonisolated let events: AsyncStream<RuntimeEvent>

    public private(set) var credential: DeviceCredentials?
    public private(set) var state: ConnectionState = .disconnected
    private var exchangingCredential = false
    private var connection: RuntimeSocket?
    private var worker: Task<Void, Never>?
    private var generation = 0
    private var tools: [String: ToolDefinition] = [:]
    private var activeInvocations: Set<UUID> = []
    private var selection: UUID?

    public init(
        endpoint: URL, credentials: any CredentialStore, journal: any InvocationJournal,
        allowInsecureLocal: Bool = false
    ) throws {
        guard let components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false),
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              ["", "/"].contains(components.percentEncodedPath),
              components.scheme == "https" ||
               (allowInsecureLocal && components.scheme == "http" && ["127.0.0.1", "localhost"].contains(host))
        else { throw CollaborationError("invalid_center_url") }
        var runtime = components
        runtime.scheme = components.scheme == "https" ? "wss" : "ws"
        runtime.path = "/v1/runtime"
        guard let runtimeURL = runtime.url else { throw CollaborationError("invalid_center_url") }
        self.endpoint = endpoint
        self.runtimeURL = runtimeURL
        store = credentials
        self.journal = journal
        let stream = AsyncStream<RuntimeEvent>.makeStream(bufferingPolicy: .bufferingNewest(128))
        events = stream.stream
        notifications = stream.continuation
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.timeoutIntervalForRequest = 15
        transport = URLSession(configuration: configuration, delegate: RejectRedirects(), delegateQueue: nil)
    }

    deinit {
        worker?.cancel()
        transport.invalidateAndCancel()
        notifications.finish()
    }

    @discardableResult
    public func pair(code: String, label: String) async throws -> DeviceCredentials {
        guard credential == nil, !exchangingCredential, try store.load() == nil else {
            throw CollaborationError("device_already_paired")
        }
        exchangingCredential = true
        defer { exchangingCredential = false }
        let normalized = code.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard normalized.utf8.count == 48, normalized.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { throw CollaborationError("invalid_pairing_code_format") }
        let body: JSONObject = ["code": .string(normalized), "label": .string(label)]
        let paired: DeviceCredentials = try await request("v1/pair", body: body, needsCredential: false)
        try store.save(paired)
        credential = paired
        return paired
    }

    @discardableResult
    public func restore() throws -> Bool {
        guard !exchangingCredential else { throw CollaborationError("pairing_in_progress") }
        if credential == nil { credential = try store.load() }
        return credential != nil
    }

    public func start() throws {
        guard let credential else { throw CollaborationError("not_paired") }
        if worker != nil { return }
        generation += 1
        let current = generation
        changeState(.connecting)
        worker = Task { [weak self] in
            var delay = Duration.milliseconds(250)
            while !Task.isCancelled {
                guard let self else { return }
                if !(await self.runConnection(credential, generation: current)) { return }
                do { try await Task.sleep(for: delay) } catch { return }
                delay = min(delay * 2, .seconds(8))
            }
        }
    }

    public func disconnect() async {
        generation += 1
        worker?.cancel()
        worker = nil
        let socket = connection
        connection = nil
        changeState(.disconnected)
        await socket?.close()
    }

    public func forgetDevice() async throws {
        guard !exchangingCredential else { throw CollaborationError("pairing_in_progress") }
        try store.clear()
        credential = nil
        selection = nil
        tools.removeAll()
        await disconnect()
    }

    public func replaceTools(_ definitions: [ToolDefinition]) async throws {
        let names = Set(definitions.map(\.name))
        guard definitions.count <= 25, names.count == definitions.count,
              definitions.allSatisfy({ $0.parameters["type"] == .string("object") }),
              try JSONEncoder().encode(definitions.map(\.wire)).count <= 22_000
        else { throw CollaborationError("invalid_tool_list") }
        tools = Dictionary(uniqueKeysWithValues: definitions.map { ($0.name, $0) })
        if worker != nil {
            await disconnect()
            try start()
        }
    }

    /// Sets the one selected Session. After a reset notification, use REST to reload its items.
    public func selectSession(_ id: UUID?) async throws {
        guard selection != id else { return }
        selection = id
        if worker != nil {
            await disconnect()
            try start()
        }
    }

    public func listSessions() async throws -> [CollaborationSession] { try await request("v1/sessions") }
    public func createSession() async throws -> CollaborationSession { try await request("v1/sessions", body: [:]) }
    public func sessionDetails(_ id: UUID) async throws -> CollaborationSession { try await request(sessionPath(id)) }

    public func listItems(_ id: UUID, page: String? = nil) async throws -> SessionItems {
        var query = [URLQueryItem(name: "limit", value: "50")]
        if let page { query.append(URLQueryItem(name: "page", value: page)) }
        return try await request(sessionPath(id) + "/items", query: query)
    }

    public func sendMessage(_ text: String, session: UUID, commandId: UUID) async throws {
        let body: JSONObject = ["text": .string(text), "commandId": .string(commandId.uuidString.lowercased())]
        try await mutate(sessionPath(session) + "/messages", body: body)
    }

    public func cancelTurn(session: UUID, commandId: UUID) async throws {
        try await mutate(sessionPath(session) + "/cancel", body: ["commandId": .string(commandId.uuidString.lowercased())])
    }

    public func getCommand(session: UUID, commandId: UUID) async throws -> String {
        let command: Command = try await request(sessionPath(session) + "/commands/" + commandId.uuidString.lowercased())
        return command.status
    }

    private func runConnection(_ credential: DeviceCredentials, generation current: Int) async -> Bool {
        guard current == generation, !Task.isCancelled else { return false }
        let socket = RuntimeSocket(session: transport, url: runtimeURL)
        connection = socket
        await socket.start()
        do {
            try await configure(socket, credential: credential)
            try Task.checkCancellation()
            guard current == generation else { return false }
            changeState(.online)
            for try await frame in socket.frames {
                guard current == generation, !Task.isCancelled else { break }
                switch frame["type"]?.string {
                case "tool.invoke": await handleInvocation(frame, socket: socket, credential: credential)
                case "session.changed", "session.delta": publishSession(frame)
                case "error":
                    notifications.yield(.error(CollaborationError(frame["code"]?.string ?? "runtime_error")))
                default: break
                }
            }
        } catch where current == generation && !Task.isCancelled {
            let failure = error as? CollaborationError ?? CollaborationError("connection_closed")
            notifications.yield(.error(failure))
            if ["invalid_device_token", "device_connection_rejected", "runtime_protocol_mismatch",
                "connection_bound_tools_unsupported", "invalid_tool_list", "invalid_frame", "scope_denied"].contains(failure.code) {
                worker = nil
                connection = nil
                changeState(.rejected)
                await socket.close()
                return false
            }
        } catch {}
        await socket.close()
        guard current == generation, !Task.isCancelled else { return false }
        connection = nil
        changeState(.reconnecting)
        return true
    }

    private func configure(_ socket: RuntimeSocket, credential: DeviceCredentials) async throws {
        let ready = try await socket.request(
            ["type": .string("authenticate"), "token": .string(credential.token)], expecting: .init(type: "ready")
        )
        guard ready["protocol"] == .string("1"), ready["deviceId"] == .string(credential.deviceId),
              ready["groupId"] == .string(credential.groupId) else { throw CollaborationError("runtime_protocol_mismatch") }
        if credential.scopes.contains("tools") {
            let capabilities = ready["capabilities"]?.array ?? []
            guard !tools.values.contains(where: \.connectionBound) || capabilities.contains(.string("connectionBoundTools"))
            else { throw CollaborationError("connection_bound_tools_unsupported") }
            _ = try await socket.request(
                ["type": .string("tools.replace"), "tools": .array(tools.values.sorted { $0.name < $1.name }.map(\.wire))],
                expecting: .init(type: "tools.registered")
            )
        }
        if let selection, credential.scopes.contains("chat") {
            let id = selection.uuidString.lowercased()
            do {
                let frame = try await socket.request(
                    ["type": .string("session.subscribe"), "sessionId": .string(id)],
                    expecting: .init(type: "session.changed", field: "sessionId", value: .string(id))
                )
                publishSession(frame)
            } catch let error as CollaborationError where ["session_not_found", "legacy_session"].contains(error.code) {
                notifications.yield(.error(error))
            }
        }
    }

    private func publishSession(_ frame: JSONObject) {
        guard let id = frame["sessionId"]?.string, UUID(uuidString: id) == selection else { return }
        if frame["type"] == .string("session.changed") {
            notifications.yield(.sessionChanged(id: id, reset: frame["reset"] == .bool(true)))
        } else if let event = frame["event"]?.object {
            notifications.yield(.sessionDelta(id: id, event: event))
        }
    }

    private func handleInvocation(_ frame: JSONObject, socket: RuntimeSocket, credential: DeviceCredentials) async {
        guard let device = UUID(uuidString: credential.deviceId),
              let rawId = frame["invocationId"]?.string, let id = UUID(uuidString: rawId),
              let name = frame["name"]?.string, let session = frame["sessionId"]?.string,
              let turn = frame["turnId"]?.string, let call = frame["callId"]?.string,
              let arguments = frame["arguments"]?.object, activeInvocations.insert(id).inserted
        else { return }
        defer { activeInvocations.remove(id) }
        let invocation = ToolInvocation(id: id, sessionId: session, turnId: turn, callId: call, arguments: arguments)
        do {
            let claim = try await journal.claim(device: device, invocation: id, replay: frame["replay"] != .bool(false))
            let result: JSONObject
            switch claim {
            case .completed(let stored): result = stored
            case .unknown: result = failure(rawId, "invocation_result_unknown")
            case .execute:
                guard connection === socket, !Task.isCancelled else { return }
                result = await execute(tools[name], invocation, rawId: rawId)
                try await journal.complete(device: device, invocation: id, result: result)
            }
            guard connection === socket, !Task.isCancelled else { return }
            _ = try await socket.request(result, expecting: .init(type: "tool.ack", field: "invocationId", value: .string(rawId)))
        } catch {
            let failure = error as? CollaborationError ?? CollaborationError("invocation_result_unknown")
            if connection === socket { notifications.yield(.error(failure)) }
        }
    }

    private func execute(_ tool: ToolDefinition?, _ invocation: ToolInvocation, rawId: String) async -> JSONObject {
        do {
            guard let tool else { return failure(rawId, "tool_unavailable") }
            let data = try JSONEncoder().encode(await tool.execute(invocation))
            let output = String(decoding: data, as: UTF8.self)
            let frame: JSONObject = [
                "type": .string("tool.result"), "invocationId": .string(rawId), "success": .bool(true),
                "output": .string(output)
            ]
            guard output.utf16.count <= 30_000, try JSONEncoder().encode(frame).count <= RuntimeSocket.frameLimit
            else { return failure(rawId, "tool_result_too_large") }
            return frame
        } catch {
            return failure(rawId, (error as? CollaborationError)?.code ?? "tool_failed")
        }
    }

    private func failure(_ id: String, _ code: String) -> JSONObject {
        ["type": .string("tool.result"), "invocationId": .string(id), "success": .bool(false), "error": .string(String(code.prefix(200)))]
    }

    private func changeState(_ newState: ConnectionState) {
        state = newState
        notifications.yield(.connection(newState))
    }

    private func sessionPath(_ id: UUID) -> String { "v1/sessions/" + id.uuidString.lowercased() }

    private func mutate(_ path: String, body: JSONObject) async throws {
        _ = try await response(path, body: body, query: [], needsCredential: true)
    }

    private func request<Value: Decodable>(
        _ path: String, body: JSONObject? = nil, query: [URLQueryItem] = [], needsCredential: Bool = true
    ) async throws -> Value {
        let data = try await response(path, body: body, query: query, needsCredential: needsCredential)
        return try JSONDecoder().decode(Envelope<Value>.self, from: data).data
    }

    private func response(
        _ path: String, body: JSONObject?, query: [URLQueryItem], needsCredential: Bool
    ) async throws -> Data {
        let url = endpoint.appendingPathComponent(path)
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw CollaborationError("invalid_center_url")
        }
        if !query.isEmpty { components.queryItems = query }
        guard let uri = components.url else { throw CollaborationError("invalid_center_url") }
        var request = URLRequest(url: uri)
        if needsCredential {
            guard let credential else { throw CollaborationError("not_paired") }
            request.setValue("Bearer " + credential.token, forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await transport.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw CollaborationError("invalid_center_response") }
        guard (200..<300).contains(http.statusCode) else {
            let code = (try? JSONDecoder().decode(ErrorEnvelope.self, from: data).error.code) ?? "http_\(http.statusCode)"
            throw CollaborationError(code)
        }
        return data
    }
}

private final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
