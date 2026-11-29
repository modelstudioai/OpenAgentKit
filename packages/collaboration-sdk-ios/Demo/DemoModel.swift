import Foundation
import OpenAgentKitCollaboration
import SwiftUI

@MainActor
final class DemoModel: ObservableObject {
    @Published var endpoint = UserDefaults.standard.string(forKey: "demoEndpoint") ?? "http://127.0.0.1:8793"
    @Published var pairingCode = ""
    @Published private(set) var paired = false
    @Published private(set) var enabled = false
    @Published private(set) var state: ConnectionState = .disconnected
    @Published private(set) var folder: DemoFolder?
    @Published private(set) var lastOperation: String?
    @Published private(set) var error: String?
    @Published private(set) var busy = false

    private var client: CollaborationClient?
    private var eventTask: Task<Void, Never>?
    private var foreground = false

    deinit { eventTask?.cancel() }

    func setup() async {
        guard client == nil else { return }
        do {
            if let bookmark = UserDefaults.standard.data(forKey: "demoFolder") {
                folder = try DemoFolder.restore(bookmark)
            } else {
                folder = try sampleFolder()
            }
        } catch { fail(error) }
        do {
            let next = try configureClient()
            paired = try await next.restore()
        } catch { fail(error) }
    }

    func pair() async {
        guard !busy, !paired else { return }
        busy = true
        defer { busy = false }
        error = nil
        do {
            let next = try configureClient()
            _ = try await next.pair(code: pairingCode, label: "iOS 文件端")
            paired = true
            pairingCode = ""
            UserDefaults.standard.set(endpoint, forKey: "demoEndpoint")
        } catch { fail(error) }
    }

    func forget() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await client?.forgetDevice()
            paired = false
            enabled = false
            lastOperation = nil
            error = nil
        } catch { fail(error) }
    }

    func chooseFolder(_ url: URL) {
        guard !enabled else { return }
        do {
            let picked = try DemoFolder.picked(url)
            if case .picked(_, let bookmark) = picked { UserDefaults.standard.set(bookmark, forKey: "demoFolder") }
            folder = picked
            error = nil
        } catch { fail(error) }
    }

    func useSampleFolder() {
        guard !enabled else { return }
        do {
            folder = try sampleFolder()
            UserDefaults.standard.removeObject(forKey: "demoFolder")
            error = nil
        } catch { fail(error) }
    }

    func setEnabled(_ enable: Bool) async {
        guard !busy else { return }
        error = nil
        busy = true
        defer { busy = false }
        if !enable {
            enabled = false
            await client?.disconnect()
            return
        }
        guard let client, let folder else { return }
        do {
            guard let credential = await client.credential, credential.scopes.contains("tools") else {
                throw CollaborationError("scope_denied")
            }
            let definitions = FileTools(folder: folder).definitions { [weak self] message in
                await self?.record(message)
            }
            try await client.replaceTools(definitions)
            enabled = true
            if foreground { try await client.start() }
        } catch { fail(error) }
    }

    func phase(_ phase: ScenePhase) async {
        guard phase != .inactive else { return }
        foreground = phase == .active
        guard let client, enabled else { return }
        do {
            if foreground { try await client.start() }
            else { await client.disconnect() }
        } catch { fail(error) }
    }

    private func record(_ operation: String) { lastOperation = operation }

    private func configureClient() throws -> CollaborationClient {
        guard let url = URL(string: endpoint.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            throw CollaborationError("invalid_center_url")
        }
        #if DEBUG && targetEnvironment(simulator)
        let allowsLoopback = true
        #else
        let allowsLoopback = false
        #endif
        let store = KeychainCredentialStore(service: "dev.openagentkit.collaboration.iosdemo", endpoint: url)
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let journal = FileInvocationJournal(root: base.appendingPathComponent("Invocations", isDirectory: true))
        let next = try CollaborationClient(endpoint: url, credentials: store, journal: journal, allowInsecureLocal: allowsLoopback)
        eventTask?.cancel()
        state = .disconnected
        client = next
        eventTask = Task { [weak self] in
            for await event in next.events {
                guard let self, !Task.isCancelled, self.client === next else { return }
                switch event {
                case .connection(let state):
                    self.state = state
                    if state == .online { self.error = nil }
                case .error(let error): self.fail(error)
                default: break
                }
            }
        }
        return next
    }

    private func sampleFolder() throws -> DemoFolder {
        let documents = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let root = documents.appendingPathComponent("AgentDemo", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let sample = root.appendingPathComponent("交接记录.txt")
        if !FileManager.default.fileExists(atPath: sample.path) {
            let content = Data("核对本周物资领用表\n补齐东区场地交接记录\n".utf8)
            do { try content.write(to: sample, options: [.withoutOverwriting]) }
            catch let error as CocoaError where error.code == .fileWriteFileExists {}
        }
        return .sample(root)
    }

    private func fail(_ error: Error) {
        let code = (error as? CollaborationError)?.code
        let messages = [
            "invalid_center_url": "请输入 HTTPS 中心地址。模拟器的 Debug 版本也支持本机 HTTP。",
            "invalid_pairing_code_format": "请输入完整的 48 位配对码。",
            "invalid_device_token": "设备凭证已失效，请清除凭证后重新配对。",
            "folder_permission_revoked": "目录授权已失效，请重新选择文件夹。",
            "scope_denied": "这个配对码没有工具权限，请使用 iOS 文件端配对码。"
        ]
        self.error = code.flatMap { messages[$0] } ?? code ?? "操作失败，请检查中心和目录权限。"
    }
}
