import SwiftUI

/// The only view that can be shared is the task panel mounted on this phone.
/// Never capture a window, the workspace, a text field or a system prompt.
@MainActor @Observable
final class PhonePreviews {
    static let explanation = "Show the task name and progress in the requesting chat while Luma is active. This stays on for this pairing until you stop. Other apps and task contents stay private."
    private var preference: String?
    private(set) var reviewed = false
    private(set) var enabled = false
    fileprivate private(set) var activity: Activity?
    @ObservationIgnored fileprivate weak var panel: UIHostingController<Panel>?
    @ObservationIgnored private var sends: [String: (Hub, Task<Void, Never>)] = [:]

    func configure(for device: String) {
        pause()
        let key = "taskPreviews." + device
        preference = key
        reviewed = UserDefaults.standard.object(forKey: key) != nil
        enabled = UserDefaults.standard.bool(forKey: key)
    }

    func choose(_ share: Bool) {
        guard let preference else { return }
        if !share { pause() }
        reviewed = true
        enabled = share
        UserDefaults.standard.set(share, forKey: preference)
    }

    func forget() {
        pause()
        if let preference { UserDefaults.standard.removeObject(forKey: preference) }
        preference = nil
        reviewed = false
        enabled = false
    }

    func pause() {
        activity = nil
        for (id, (hub, sender)) in sends {
            sender.cancel()
            Task { try? await hub.phoneFrame(jobID: id, jpeg: nil) }
        }
        sends.removeAll()
    }

    func begin(id: String, action: String, label: String, hub: Hub) {
        guard enabled, sends[id] == nil else { return }
        activity = Activity(id: id, title: label, symbol: Capability.symbol(action))
        // Never wait on the network to execute a command or send its receipt.
        // One in-flight frame at a time. Short jobs can finish before first paint.
        let sender = Task { [weak self] in
            var attempts = 0
            while !Task.isCancelled, self?.activity?.id == id {
                // Allow the real mounted view to finish its first layout.
                guard let frame = self?.capture(id) else {
                    attempts += 1
                    if attempts >= 10 { break }
                    try? await Task.sleep(for: .milliseconds(50))
                    continue
                }
                let final = self?.activity?.success != nil
                do { try await hub.phoneFrame(jobID: id, jpeg: frame) }
                catch { break }
                try? await Task.sleep(for: .seconds(1))
                if final { break }
            }
            if self?.activity?.id == id { self?.activity = nil }
            // Stop can still revoke the last frame until the coordinator expires it.
            try? await Task.sleep(for: .seconds(12))
            self?.sends[id] = nil
        }
        sends[id] = (hub, sender)
    }

    func finish(id: String, success: Bool) {
        if activity?.id == id { activity?.success = success }
    }

    private func capture(_ id: String) -> Data? {
        guard enabled, activity?.id == id, let panel, panel.rootView.activity?.id == id,
              let view = panel.viewIfLoaded, let window = view.window, window.isKeyWindow,
              window.windowScene?.activationState == .foregroundActive, UIApplication.shared.applicationState == .active,
              window.rootViewController?.presentedViewController == nil, !view.isHidden, !view.bounds.isEmpty,
              window.bounds.contains(view.convert(view.bounds, to: window)) else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.opaque = true
        format.scale = min(2, 400 / view.bounds.width, 800 / view.bounds.height)
        let renderer = UIGraphicsImageRenderer(size: view.bounds.size, format: format)
        var valid = false
        let image = renderer.image { _ in valid = view.drawHierarchy(in: view.bounds, afterScreenUpdates: true) }
        guard valid else { return nil }
        for quality in [0.78, 0.5, 0.3] {
            if let jpeg = image.jpegData(compressionQuality: quality), jpeg.count <= 15_000 { return jpeg }
        }
        return nil
    }
}

private struct Activity {
    let id, title, symbol: String
    let start = Date.now
    var success: Bool?
}

private struct Panel: View {
    let activity: Activity?
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: activity?.symbol ?? "iphone")
                .font(.title3).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 5) {
                    Image(systemName: activity == nil ? "circle" : "circle.fill").font(.caption2)
                    if let activity {
                        if let success = activity.success { Text(success ? "Completed" : "Failed") }
                        else {
                            Text("Sharing")
                            Text(activity.start, style: .timer).monospacedDigit()
                        }
                    } else { Text("Task previews on") }
                }.font(.caption.weight(.semibold))
                Text(activity?.title ?? "Waiting for a task").font(.subheadline.weight(.medium))
                    .foregroundStyle(Color.ink).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .foregroundStyle(Color.lagoon).padding(12).background(Color.foam)
    }
}

// Isolate the visible panel in its own native view. No command text, identifiers,
// notes or model output are rendered, even when other views contain private data.
private struct SharedPanel: UIViewControllerRepresentable {
    let previews: PhonePreviews
    let content: Panel
    func makeUIViewController(context: Context) -> UIHostingController<Panel> {
        let host = UIHostingController(rootView: content)
        host.safeAreaRegions = []
        previews.panel = host
        return host
    }

    func updateUIViewController(_ host: UIHostingController<Panel>, context: Context) {
        host.rootView = content
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiViewController host: UIHostingController<Panel>,
                      context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
        return host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
    }
}

struct PhonePreviewBar: View {
    let previews: PhonePreviews
    var body: some View {
        HStack(spacing: 8) {
            SharedPanel(previews: previews, content: Panel(activity: previews.activity))
            Button("Stop") { previews.choose(false) }
                .accessibilityLabel("Stop sharing task previews")
                .buttonStyle(.bordered).frame(minHeight: 44).fixedSize().padding(.trailing, 12)
        }.background(Color.foam)
    }
}

struct PhonePreviewOffer: View {
    let previews: PhonePreviews
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(PhonePreviews.explanation).font(.footnote).foregroundStyle(Color.ink)
            ViewThatFits(in: .horizontal) {
                HStack { buttons }.fixedSize()
                VStack(alignment: .leading) { buttons }
            }
        }
        .font(.subheadline.weight(.medium)).padding(14)
        .frame(maxWidth: .infinity, alignment: .leading).background(Color.foam)
    }

    @ViewBuilder private var buttons: some View {
        Button("Share task previews") { previews.choose(true) }.buttonStyle(.borderedProminent)
        Button("Not now") { previews.choose(false) }.buttonStyle(.bordered)
    }
}
