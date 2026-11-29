import Darwin
import Foundation
import OpenAgentKitCollaboration
import UIKit

enum DemoFolder: Sendable {
    case sample(URL)
    case picked(URL, bookmark: Data)

    var name: String {
        switch self {
        case .sample(let url), .picked(let url, _): url.lastPathComponent
        }
    }

    static func picked(_ url: URL) throws -> Self {
        guard url.startAccessingSecurityScopedResource() else { throw CollaborationError("folder_permission_revoked") }
        defer { url.stopAccessingSecurityScopedResource() }
        return .picked(url, bookmark: try url.bookmarkData())
    }

    static func restore(_ bookmark: Data) throws -> Self {
        var stale = false
        let url = try URL(resolvingBookmarkData: bookmark, options: [.withoutUI], bookmarkDataIsStale: &stale)
        guard !stale else { throw CollaborationError("folder_permission_revoked") }
        return .picked(url, bookmark: bookmark)
    }
}

actor FileTools {
    private static let maxTextBytes = 16_000
    private let folder: DemoFolder

    init(folder: DemoFolder) { self.folder = folder }

    nonisolated func definitions(report: @escaping @Sendable (String) async -> Void) -> [ToolDefinition] {
        let path: JSONValue = .object(["type": .string("string"), "maxLength": .number(160)])
        let text: JSONValue = .object(["type": .string("string"), "maxLength": .number(Double(Self.maxTextBytes))])
        return [
            ToolDefinition("list_files", "列出 iOS 授权目录第一层的文件与文件夹", parameters: schema([:]), approval: false) { _ in
                try await Self.requireForeground()
                let result = try await self.list()
                await report("已列出授权目录")
                return result
            },
            ToolDefinition("read_text", "读取 iOS 授权目录中 UTF-8 的 .txt 或 .md 文件，path 为文件名", parameters: schema(["path": path]), approval: false) { call in
                try await Self.requireForeground()
                let name = try Self.filename(call.arguments["path"])
                let result = try await self.read(name)
                await report("已读取 " + name)
                return result
            },
            ToolDefinition("write_text", "在 iOS 授权目录新建 UTF-8 .txt 或 .md 文件，path 为文件名。同名文件保持原样", parameters: schema(["path": path, "text": text]), approval: true, connectionBound: true) { call in
                try await Self.requireForeground()
                let name = try Self.filename(call.arguments["path"])
                guard let content = call.arguments["text"]?.string else { throw CollaborationError("invalid_text") }
                let result = try await self.write(name, content)
                await report("已写入 " + name)
                return result
            }
        ]
    }

    @MainActor private static func requireForeground() throws {
        try Task.checkCancellation()
        guard UIApplication.shared.applicationState == .active else { throw CollaborationError("ios_app_in_background") }
    }

    private nonisolated func schema(_ properties: JSONObject) -> JSONObject {
        [
            "type": .string("object"), "properties": .object(properties),
            "required": .array(properties.keys.sorted().map(JSONValue.string)), "additionalProperties": .bool(false)
        ]
    }

    private static func filename(_ value: JSONValue?) throws -> String {
        guard let name = value?.string, !name.hasPrefix("."), (1...160).contains(name.utf8.count),
              !name.contains("/"), !name.contains("\\"), name.rangeOfCharacter(from: .controlCharacters) == nil
        else { throw CollaborationError("invalid_relative_path") }
        guard ["txt", "md"].contains((name as NSString).pathExtension.lowercased()) else {
            throw CollaborationError("unsupported_file_type")
        }
        return name
    }

    private func list() throws -> JSONValue {
        try withFolder { root in
            let keys: Set<URLResourceKey> = [.isDirectoryKey, .isSymbolicLinkKey, .isRegularFileKey]
            guard let iterator = FileManager.default.enumerator(
                at: root, includingPropertiesForKeys: Array(keys),
                options: [.skipsSubdirectoryDescendants, .skipsHiddenFiles]
            ) else { throw CollaborationError("folder_unavailable") }
            var files: [(name: String, directory: Bool)] = []
            for case let url as URL in iterator {
                let values = try url.resourceValues(forKeys: keys)
                guard values.isSymbolicLink != true, values.isDirectory == true || values.isRegularFile == true else { continue }
                files.append((url.lastPathComponent, values.isDirectory == true))
                if files.count == 100 { break }
            }
            let items = files.sorted { $0.name < $1.name }.map { item in
                JSONValue.object(["name": .string(item.name), "directory": .bool(item.directory)])
            }
            return .object(["entries": .array(items)])
        }
    }

    private func read(_ name: String) throws -> JSONValue {
        try withFolder { root in
            let directory = try openDirectory(root)
            defer { close(directory) }
            let fd = openat(directory, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
            guard fd >= 0 else { throw CollaborationError(errno == ENOENT ? "file_not_found" : "file_unavailable") }
            let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            defer { try? file.close() }
            var stat = stat()
            guard fstat(fd, &stat) == 0, stat.st_mode & S_IFMT == S_IFREG else { throw CollaborationError("not_regular_file") }
            guard stat.st_size <= Self.maxTextBytes else { throw CollaborationError("file_too_large") }
            let data = try file.read(upToCount: Self.maxTextBytes + 1) ?? Data()
            guard data.count <= Self.maxTextBytes else { throw CollaborationError("file_too_large") }
            guard let text = String(data: data, encoding: .utf8) else { throw CollaborationError("invalid_utf8") }
            return .object(["path": .string(name), "text": .string(text)])
        }
    }

    private func write(_ name: String, _ text: String) throws -> JSONValue {
        let data = Data(text.utf8)
        guard data.count <= Self.maxTextBytes else { throw CollaborationError("text_too_large") }
        return try withFolder(writing: true) { root in
            let directory = try openDirectory(root)
            defer { close(directory) }
            let temporary = ".openagentkit-" + UUID().uuidString
            let fd = openat(directory, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode_t(0o600))
            guard fd >= 0 else { throw CollaborationError("file_write_failed") }
            defer { _ = unlinkat(directory, temporary, 0) }
            let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            try file.write(contentsOf: data)
            try file.synchronize()
            try file.close()
            guard renameatx_np(directory, temporary, directory, name, UInt32(RENAME_EXCL)) == 0 else {
                throw CollaborationError(errno == EEXIST ? "file_already_exists" : "file_write_failed")
            }
            return .object(["path": .string(name), "bytes": .number(Double(data.count))])
        }
    }

    private func openDirectory(_ root: URL) throws -> Int32 {
        let fd = root.withUnsafeFileSystemRepresentation { path in
            path.map { open($0, O_RDONLY | O_DIRECTORY | O_NOFOLLOW) } ?? -1
        }
        guard fd >= 0 else { throw CollaborationError("folder_unavailable") }
        return fd
    }

    private func withFolder<T>(writing: Bool = false, _ operation: (URL) throws -> T) throws -> T {
        let root: URL
        switch folder {
        case .sample(let url): return try operation(url)
        case .picked(_, let bookmark):
            guard case .picked(let resolved, _) = try DemoFolder.restore(bookmark),
                  resolved.startAccessingSecurityScopedResource()
            else { throw CollaborationError("folder_permission_revoked") }
            root = resolved
        }
        defer { root.stopAccessingSecurityScopedResource() }
        var coordinationError: NSError?
        var result: Result<T, Error>?
        let coordinator = NSFileCoordinator()
        if writing {
            coordinator.coordinate(writingItemAt: root, options: [], error: &coordinationError) { url in result = Result { try operation(url) } }
        } else {
            coordinator.coordinate(readingItemAt: root, options: [], error: &coordinationError) { url in result = Result { try operation(url) } }
        }
        if let coordinationError { throw coordinationError }
        guard let result else { throw CollaborationError("folder_unavailable") }
        return try result.get()
    }
}

private extension ToolDefinition {
    init(
        _ name: String, _ description: String, parameters: JSONObject, approval: Bool,
        connectionBound: Bool = false, execute: @escaping @Sendable (ToolInvocation) async throws -> JSONValue
    ) {
        self.init(name: name, description: description, parameters: parameters, approval: approval, connectionBound: connectionBound, execute: execute)
    }
}
