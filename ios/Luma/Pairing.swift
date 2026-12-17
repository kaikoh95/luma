import AVFoundation
import SwiftUI
import VisionKit

struct PairingView: View {
    let workspace: Workspace
    @State private var name = "My iPhone"
    @State private var input = ""
    @State private var scanning = false
    @State private var cameraDenied = false
    private var invite: Invitation? { try? Invitation(input) }
    private var deviceName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        ScrollView {
            VStack(spacing: 28) {
                Companion(size: 110, working: workspace.working, attentive: invite != nil).padding(.top, 26)
                VStack(spacing: 10) {
                    Text("Meet Luma").font(.largeTitle.bold())
                    Text("Pairing allows your account to run supported actions on this iPhone while Luma is open. You review requests from other accounts.")
                        .foregroundStyle(Color.muted)
                        .multilineTextAlignment(.center)
                }
                VStack(alignment: .leading, spacing: 16) {
                    Text("Name this device").font(.subheadline.weight(.semibold))
                    TextField("My iPhone", text: $name)
                        .onChange(of: name) { _, value in name = String(value.prefix(32)) }
                    Divider()
                    Text("Invitation from your coordinator").font(.subheadline.weight(.semibold))
                    if let invite {
                        HStack {
                            VStack(alignment: .leading, spacing: 5) {
                                Label(invite.base.host ?? "Coordinator", systemImage: "lock.shield")
                                    .font(.headline).foregroundStyle(Color.lagoon)
                                if invite.cloud {
                                    Text("Luma sync").font(.caption).foregroundStyle(Color.muted)
                                } else {
                                    Text("Certificate  " + invite.pin.prefix(12) + "…")
                                        .font(.caption.monospaced()).foregroundStyle(Color.muted)
                                }
                            }
                            Spacer()
                            Button("Clear") { input = "" }.font(.subheadline)
                        }
                        if invite.cloud {
                            Text("The Luma sync relay can see routing and connection details. Task content is encrypted between your iPhone and coordinator. Clipboard sharing starts off. Screen sharing needs your approval here.")
                                .font(.footnote).foregroundStyle(Color.muted)
                        }
                        Text("Only pair with a coordinator you trust. While Luma is open, this iPhone shares CPU and memory readings and whether on-device AI is available.")
                            .font(.footnote).foregroundStyle(Color.muted)
                        if PhoneModel.current == .ready {
                            Text("On an owner pairing, your workspace can ask Apple Intelligence questions and receive the answers.")
                                .font(.footnote).foregroundStyle(Color.muted)
                        }
                    } else {
                        Text("Scan the QR code, enter the 24-character pairing code or paste a private link.")
                            .font(.footnote).foregroundStyle(Color.muted)
                        if cameraDenied {
                            Button("Check camera access in Settings") { openPhoneSettings() }
                                .font(.subheadline)
                        }
                        Button {
                            Task {
                                guard DataScannerViewController.isSupported,
                                      await AVCaptureDevice.requestAccess(for: .video),
                                      DataScannerViewController.isAvailable else {
                                    cameraDenied = AVCaptureDevice.authorizationStatus(for: .video) == .denied
                                    workspace.issue = "Camera scanning isn’t available. Paste your pairing link instead."
                                    return
                                }
                                scanning = true
                            }
                        } label: {
                            Label("Scan QR code", systemImage: "qrcode.viewfinder")
                                .font(.headline).frame(maxWidth: .infinity).padding(.vertical, 8)
                        }.buttonStyle(.bordered).buttonBorderShape(.capsule)
                        SecureField("Pairing code or private link", text: $input)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        if !input.isEmpty {
                            Button("Clear entry") { input = "" }.font(.footnote)
                        }
                    }
                }.card()
                if let invite {
                    VStack(alignment: .leading, spacing: 8) {
                        Label("Access on this iPhone", systemImage: "hand.raised")
                            .font(.subheadline.weight(.semibold))
                        if !invite.cloud {
                            Text("Allow Local Network if asked to reach your coordinator. Clipboard history starts off. You choose any files or photos to share.")
                        }
                        Text("Timer alerts and Reminders are optional. Set up access now or skip to pairing. You can change it later under Devices.")
                        NavigationLink {
                            PhoneAccessView(direct: !invite.cloud)
                        } label: {
                            Label("Review iPhone access", systemImage: "slider.horizontal.3")
                                .font(.subheadline.weight(.semibold)).frame(minHeight: 40)
                        }.disabled(workspace.working)
                    }.font(.footnote).foregroundStyle(Color.muted).frame(maxWidth: .infinity, alignment: .leading)
                }
                Button {
                    if let invite { Task { await workspace.pair(invite, name: deviceName) } }
                } label: {
                    Group {
                        if workspace.working { ProgressView().tint(.white) }
                        else { Text("Pair iPhone").font(.headline) }
                    }.frame(maxWidth: .infinity).frame(minHeight: 44)
                }
                .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                .disabled(invite == nil || workspace.working || deviceName.isEmpty)
                Text(invite?.cloud == true ? "Keep your invitation private. Both devices need internet access."
                     : "Use a Wi-Fi, Tailscale or Luma sync invitation. Direct pairing may require Local Network access.")
                    .font(.footnote).multilineTextAlignment(.center).foregroundStyle(Color.muted)
                VStack(alignment: .leading, spacing: 14) {
                    PhoneModelView()
                    Divider()
                    Label(PhoneAccessView.aiHint, systemImage: "desktopcomputer")
                        .font(.footnote).foregroundStyle(Color.muted)
                }.frame(maxWidth: .infinity, alignment: .leading).card()
            }.padding(.horizontal, 22).padding(.bottom, 30)
        }
        .scrollDismissesKeyboard(.interactively)
        .sheet(isPresented: $scanning) {
            NavigationStack {
                Scanner { result in
                    scanning = false
                    if let result { input = result }
                    else { workspace.issue = "Couldn’t scan a code. Paste the full link from your coordinator." }
                }
                .navigationTitle("Scan the pairing code").navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("Cancel") { scanning = false } }
            }
        }
    }
}

private struct Scanner: UIViewControllerRepresentable {
    let finish: (String?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(finish: finish) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                                recognizesMultipleItems: false, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        Task { @MainActor in
            do { try scanner.startScanning() }
            catch { finish(nil) }
        }
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {}
    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    @MainActor final class Coordinator: DataScannerViewControllerDelegate {
        var finish: ((String?) -> Void)?
        init(finish: @escaping (String?) -> Void) { self.finish = finish }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem],
                         allItems: [RecognizedItem]) {
            for case let .barcode(code) in items {
                if let link = code.payloadStringValue {
                    scanner.stopScanning()
                    finish?(link)
                    finish = nil
                    return
                }
            }
        }
    }
}

@MainActor
private func openPhoneSettings() {
    if let url = URL(string: UIApplication.openSettingsURLString) {
        UIApplication.shared.open(url)
    }
}

struct PhoneAccessView: View {
    static let aiHint = "To find providers on your coordinator, open Settings → Luma intelligence → Scan this computer there."
    let direct: Bool
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @State private var permissions: [PhoneFeature: PhonePermission] = [:]
    @State private var requesting: PhoneFeature?
    @State private var notice: String?
    @State private var changed = false

    var body: some View {
        Form {
            Section {
                Text("Choose only the features you’ll use. You can skip both and still send requests or save notes.")
                    .foregroundStyle(Color.muted)
            }
            Section("Optional permissions") {
                feature(.timers, "Timer notifications", "bell",
                        "Show an alert and play a sound when a Luma timer ends. You can also set a timer in Clock.")
                feature(.reminders, "Reminders", "checklist",
                        "iOS requires full access to add reminders to your default list. Luma adds the requested item without importing your lists. You can save a Luma note instead.")
                if let notice { Text(notice).font(.footnote).foregroundStyle(Color.muted) }
                Button("Open Settings") { openPhoneSettings() }
                    .accessibilityHint("Manage or revoke access for Luma.")
            }
            if direct {
                Section("Direct connection") {
                    Label("Local Network", systemImage: "wifi")
                    Text("iOS may ask when you connect to your coordinator. If you declined, allow Local Network for Luma in Settings before pairing again.")
                        .font(.footnote).foregroundStyle(Color.muted)
                }
            }
            Section("Sharing") {
                Label("Clipboard history", systemImage: "clipboard")
                Text("Open Clipboard after pairing to enable history and choose whether to sync copied items. iOS may ask for paste access.")
                    .font(.footnote).foregroundStyle(Color.muted)
                Label("Screen sharing", systemImage: "rectangle.on.rectangle")
                Text("Review each request on this iPhone. You can share task names and progress separately without sharing your screen.")
                    .font(.footnote).foregroundStyle(Color.muted)
            }
            Section("On the coordinator") {
                Label(Self.aiHint, systemImage: "sparkles")
                    .font(.subheadline)
            }
            Section("On this iPhone") {
                PhoneModelView()
            }
        }
        .navigationTitle("iPhone access")
        .navigationBarTitleDisplayMode(.inline)
        .scrollContentBackground(.hidden).background(Color.canvas)
        .toolbar {
            Button(changed ? "Done" : "Skip for now") { dismiss() }.disabled(requesting != nil)
        }
        .task(id: phase) {
            guard phase == .active else { return }
            for item in PhoneFeature.allCases {
                let result = await item.status()
                if !Task.isCancelled { permissions[item] = result }
            }
        }
    }

    private func feature(_ item: PhoneFeature, _ name: String, _ symbol: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(name, systemImage: symbol).font(.headline)
            Text(detail).font(.footnote).foregroundStyle(Color.muted)
            switch permissions[item] {
            case nil: ProgressView().accessibilityLabel("Checking access")
            case .ask:
                Button("Set up " + name) {
                    guard requesting == nil else { return }
                    requesting = item
                    notice = nil
                    Task {
                        _ = await item.authorize(prompt: true)
                        let result = await item.status()
                        permissions[item] = result
                        if result == .ask { notice = "Couldn’t request access. Try again later." }
                        changed = true
                        requesting = nil
                    }
                }.buttonStyle(.bordered).disabled(requesting != nil)
            case .allowed:
                Label("Allowed", systemImage: "checkmark.circle.fill")
                    .font(.subheadline).foregroundStyle(Color.lagoon)
            case .settings:
                Label("Off · Use Open Settings to allow access.", systemImage: "minus.circle")
                    .font(.subheadline).foregroundStyle(Color.muted)
            case .restricted:
                Text("This iPhone restricts access. You can skip this feature.")
                    .font(.subheadline).foregroundStyle(Color.muted)
            }
        }.padding(.vertical, 6)
    }
}
