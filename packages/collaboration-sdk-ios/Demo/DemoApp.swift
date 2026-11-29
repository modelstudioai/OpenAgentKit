import SwiftUI
import UniformTypeIdentifiers

@main
struct DemoApp: App {
    @Environment(\.scenePhase) private var phase
    @StateObject private var model = DemoModel()

    var body: some Scene {
        WindowGroup {
            DemoView(model: model)
                .task {
                    await model.setup()
                    await model.phase(phase)
                }
                .onChange(of: phase) { value in Task { await model.phase(value) } }
        }
    }
}

private struct DemoView: View {
    @ObservedObject var model: DemoModel
    @State private var showingPicker = false

    private var status: String {
        switch model.state {
        case .disconnected: model.paired ? "已配对 · 工具离线" : "等待配对"
        case .connecting: "正在连接"
        case .online: "文件工具在线"
        case .reconnecting: "等待中心重连"
        case .rejected: "中心拒绝连接"
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("协同中心") {
                    Label(status, systemImage: model.state == .online ? "checkmark.circle.fill" : "circle.dotted")
                        .foregroundStyle(model.state == .online ? Color.green : Color.secondary)
                        .accessibilityIdentifier("connection-status")
                    HStack {
                        TextField("https://center.example.com", text: $model.endpoint)
                            .textContentType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .disabled(model.paired || model.busy)
                            .accessibilityIdentifier("center-url")
                        if !model.paired && !model.endpoint.isEmpty {
                            Button { model.endpoint = "" } label: {
                                Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("清空中心地址")
                            .disabled(model.busy)
                        }
                    }
                    if model.paired {
                        Button("清除配对", role: .destructive) { Task { await model.forget() } }
                            .disabled(model.busy)
                    } else {
                        SecureField("一次性配对码", text: $model.pairingCode)
                            .keyboardType(.asciiCapable)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .accessibilityIdentifier("pairing-code")
                        Button("配对") { Task { await model.pair() } }
                            .disabled(model.busy || model.pairingCode.isEmpty)
                    }
                }
                Section {
                    if let folder = model.folder { Label(folder.name, systemImage: "folder") }
                    Button("选择其他文件夹") { showingPicker = true }.disabled(model.enabled)
                    Button("使用示例目录") { model.useSampleFolder() }.disabled(model.enabled)
                    Button(model.enabled ? "停止文件工具" : "开启文件工具") {
                        Task { await model.setEnabled(!model.enabled) }
                    }
                    .disabled(!model.paired || model.folder == nil || model.busy)
                } header: {
                    Text("授权目录")
                } footer: {
                    Text("演示时保持此 App 在前台。示例目录可在「文件 → 我的 iPhone → OpenAgentKit」查看。")
                }
                if let operation = model.lastOperation {
                    Section("最近操作") { Label(operation, systemImage: "doc.text") }
                }
                if let message = model.error {
                    Section { Text(message).foregroundStyle(.red) }
                }
            }
            .navigationTitle("OpenAgentKit")
            .sheet(isPresented: $showingPicker) {
                FolderPicker { url in
                    showingPicker = false
                    if let url { model.chooseFolder(url) }
                }
                .ignoresSafeArea()
            }
        }
    }
}

private struct FolderPicker: UIViewControllerRepresentable {
    let completion: (URL?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(completion) }

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIDocumentPickerViewController, context: Context) {}

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        let completion: (URL?) -> Void
        init(_ completion: @escaping (URL?) -> Void) { self.completion = completion }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            completion(urls.first)
        }
        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { completion(nil) }
    }
}
