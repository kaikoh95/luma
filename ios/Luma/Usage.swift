import SwiftUI

extension UsageTotals {
    var costLabel: String {
        cost.formatted(.currency(code: "USD").precision(.fractionLength(2...6)))
    }
}

struct UsageView: View {
    let workspace: Workspace
    @Environment(\.dismiss) private var dismiss

    private func summary(_ title: String, totals: UsageTotals, highlighted: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.headline).accessibilityAddTraits(.isHeader)
            Text("≈ \(totals.tokenCount.formatted()) tokens")
                .font(.title2.bold()).foregroundStyle(Color.lagoon)
            LabeledContent("Input", value: totals.input.formatted())
            LabeledContent("Output", value: totals.output.formatted())
            Divider()
            LabeledContent("Requests", value: totals.requests.formatted())
            LabeledContent("Model calls", value: totals.calls.formatted())
            if let failed = totals.failed, failed > 0 { LabeledContent("Failed calls", value: failed.formatted()) }
            if let ms = totals.ms, ms > 0 { LabeledContent("Time in model calls", value: ms.formatted() + " ms") }
            LabeledContent("Cost in USD", value: totals.costLabel)
        }
        .font(.subheadline).monospacedDigit()
        .padding(18)
        .background(highlighted ? Color.foam : Color.white, in: RoundedRectangle(cornerRadius: 20))
    }

    private func entry(_ item: UsageEntry) -> some View {
        let date = (try? Date(item.updatedAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
            ?? (try? Date(item.updatedAt, strategy: .iso8601))
        let current = item.here != false && UUID(uuidString: item.id) == workspace.chatID
        let title = current ? "This chat" : item.category.capitalized + " · " + item.id.prefix(6)
        return DisclosureGroup {
            summary("Session totals", totals: item.totals)
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                Text(title)
                    .font(.headline)
                if let date { Text(date.formatted(date: .abbreviated, time: .shortened)) }
                if let here = item.here { Text(here ? "This iPhone" : "Another device").font(.caption) }
                Text("≈ \(item.totals.tokenCount.formatted()) tokens · \(item.totals.costLabel)")
                    .monospacedDigit().foregroundStyle(Color.lagoon)
            }.font(.subheadline).foregroundStyle(Color.ink)
        }.card()
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                if let report = workspace.snapshot?.metrics {
                    summary("This chat", totals: report.current(workspace.chatID) ?? .zero, highlighted: true)
                    Text("Token counts are estimates. Apple Intelligence runs locally on the Mac at no API cost. Simple commands can use zero model calls.")
                        .font(.footnote).foregroundStyle(Color.muted)
                    summary("Account total", totals: report.total)
                    if !report.sessions.isEmpty {
                        Text("Recent sessions").font(.headline).accessibilityAddTraits(.isHeader)
                        ForEach(report.sessions.sorted { $0.updatedAt > $1.updatedAt }) { entry($0) }
                    }
                } else {
                    Text(workspace.online ? "This Mac isn’t reporting usage yet." : "Connect to the Mac to see usage.")
                        .foregroundStyle(Color.muted)
                }
            }.padding(20)
        }
        .background(Color.canvas)
        .navigationTitle("Usage")
        .toolbar {
            Button("New chat") {
                workspace.newChat()
                dismiss()
            }
            .disabled(workspace.working)
            .accessibilityHint("Starts a new count. Keeps your draft and activity.")
        }
        .refreshable { await workspace.refresh() }
    }
}
