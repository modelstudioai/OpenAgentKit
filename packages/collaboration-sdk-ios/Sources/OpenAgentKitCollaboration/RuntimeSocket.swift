import Foundation

actor RuntimeSocket {
    static let frameLimit = 65_536

    struct Response: Sendable {
        let type: String
        var field: String?
        var value: JSONValue?

        func accepts(_ frame: JSONObject) -> Bool {
            frame["type"]?.string == type && field.map { frame[$0] == value } != false
        }
    }

    private struct Pending {
        let data: String
        let response: Response
        let continuation: CheckedContinuation<JSONObject, Error>
    }

    private let socket: URLSessionWebSocketTask
    private let inbox: AsyncThrowingStream<JSONObject, Error>.Continuation
    nonisolated let frames: AsyncThrowingStream<JSONObject, Error>
    private var pending: Pending?
    private var queue: [Pending] = []
    private var reader: Task<Void, Never>?
    private var timeout: Task<Void, Never>?
    private var closed = false

    init(session: URLSession, url: URL) {
        let stream = AsyncThrowingStream<JSONObject, Error>.makeStream(bufferingPolicy: .bufferingOldest(128))
        frames = stream.stream
        inbox = stream.continuation
        socket = session.webSocketTask(with: url)
        socket.maximumMessageSize = Self.frameLimit
    }

    func start() {
        socket.resume()
        reader = Task { [weak self, socket] in
            do {
                while !Task.isCancelled {
                    let message = try await socket.receive()
                    guard case .string(let text) = message else { throw CollaborationError("invalid_runtime_frame") }
                    let frame = try JSONDecoder().decode(JSONObject.self, from: Data(text.utf8))
                    await self?.receive(frame)
                }
            } catch {
                let reason = socket.closeCode == .policyViolation ? "device_connection_rejected" : "connection_closed"
                await self?.close(CollaborationError(reason))
            }
        }
    }

    func request(_ frame: JSONObject, expecting response: Response) async throws -> JSONObject {
        guard !closed else { throw CollaborationError("connection_closed") }
        try Task.checkCancellation()
        let data = try JSONEncoder().encode(frame)
        guard data.count <= Self.frameLimit else { throw CollaborationError("frame_too_large") }
        return try await withCheckedThrowingContinuation { continuation in
            queue.append(Pending(data: String(decoding: data, as: UTF8.self), response: response, continuation: continuation))
            sendNext()
        }
    }

    private func sendNext() {
        guard pending == nil, !queue.isEmpty else { return }
        let next = queue.removeFirst()
        pending = next
        timeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(10)) }
            catch { return }
            await self?.close(CollaborationError("runtime_timeout"))
        }
        Task { [weak self, socket] in
            do { try await socket.send(.string(next.data)) }
            catch { await self?.close(CollaborationError("connection_closed")) }
        }
    }

    private func receive(_ frame: JSONObject) {
        if let current = pending, frame["type"]?.string == "error" || current.response.accepts(frame) {
            pending = nil
            timeout?.cancel()
            if let code = frame["code"]?.string, frame["type"]?.string == "error" {
                current.continuation.resume(throwing: CollaborationError(code))
            } else {
                current.continuation.resume(returning: frame)
            }
            sendNext()
        } else if case .dropped = inbox.yield(frame) {
            close(CollaborationError("runtime_buffer_full"))
        }
    }

    func close(_ error: CollaborationError = CollaborationError("connection_closed")) {
        guard !closed else { return }
        closed = true
        reader?.cancel()
        timeout?.cancel()
        socket.cancel(with: .normalClosure, reason: nil)
        pending?.continuation.resume(throwing: error)
        pending = nil
        for entry in queue { entry.continuation.resume(throwing: error) }
        queue.removeAll()
        inbox.finish(throwing: error)
    }
}
