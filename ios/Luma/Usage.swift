import SwiftUI

struct ProviderNotice: View {
    let service: AIService?

    var body: some View {
        if let service {
            VStack(alignment: .leading, spacing: 4) {
                Label(service.label, systemImage: service.external ? "arrow.up.right.circle" : "desktopcomputer")
                    .font(.footnote.weight(.semibold)).foregroundStyle(service.external ? Color.ink : Color.lagoon)
                if service.external {
                    Text("Your provider’s rates and limits apply. No extra Luma subscription.")
                        .font(.footnote).foregroundStyle(Color.muted)
                }
            }.accessibilityElement(children: .combine)
        }
    }
}

struct RunReceipt: View {
    let turn: ChatSession

    private func metric(_ label: String, _ value: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) {
                Text(label).fixedSize()
                Spacer(minLength: 12)
                Text(value).fontWeight(.medium).fixedSize()
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(label)
                Text(value).fontWeight(.medium)
            }
        }
        .font(.subheadline).monospacedDigit()
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }

    private func details(_ run: AgentRun, _ usage: RunUsage) -> some View {
        let missing = usage[.unpriced]
        return VStack(alignment: .leading, spacing: 10) {
            Divider()
            metric("Model calls", usage[.calls].formatted())
            metric("External attempts", usage[.external].formatted())
            metric("Failed attempts", usage[.failed].formatted())
            if usage[.unavailable] > 0 { metric("Unavailable", usage[.unavailable].formatted()) }
            metric("Model time", usage[.ms].formatted() + " ms")
            Divider()
            metric("Input tokens", usage.tokensUnknown ? "Unknown" : usage[.input].formatted())
            metric("Output tokens", usage.tokensUnknown ? "Unknown" : usage[.output].formatted())
            metric("Cached input", usage[.cached].formatted())
            metric("Cache write tokens", usage[.cacheWrite].formatted())
            Divider()
            metric(missing > 0 && usage.priced ? "Subtotal · USD" : "API cost · USD", usage.recordedCost(for: turn))
            VStack(alignment: .leading, spacing: 6) {
                if run.rounds > 0 { Text(run.roundLabel) }
                if !usage.sourceLabel.isEmpty { Text("Token counts by call · " + usage.sourceLabel) }
                if usage[.cached] > 0 || usage[.cacheWrite] > 0 {
                    Text("Input includes cache reads and writes.")
                }
                if missing > 0 {
                    Text("Cost unknown for " + missing.formatted() + (missing == 1 ? " external attempt." : " external attempts."))
                }
                if usage[.external] > 0 && usage.priced && usage[.calls] > 0 {
                    Text("External costs are estimates. Your provider’s bill may differ.")
                }
            }.font(.footnote).foregroundStyle(Color.muted)
                .fixedSize(horizontal: false, vertical: true)
        }.foregroundStyle(Color.ink)
    }

    var body: some View {
        if let run = turn.agent, let usage = run.usage {
            DisclosureGroup {
                details(run, usage)
            } label: {
                VStack(alignment: .leading, spacing: 5) {
                    Label(turn.active ? "Usage so far" : "Run usage", systemImage: "chart.bar.doc.horizontal")
                        .font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink)
                    if let total = run.workLabel(active: turn.active) {
                        Text(total).font(.footnote.weight(.medium)).monospacedDigit().foregroundStyle(Color.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Text(usage.summary(for: turn))
                        .font(.footnote).monospacedDigit().foregroundStyle(Color.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .accessibilityElement(children: .combine)
            }
            .tint(Color.ink)
            .padding(.horizontal, 16).padding(.vertical, 12)
            .background(Color.foam, in: RoundedRectangle(cornerRadius: 18))
            .id(turn.turnId)
        } else if let total = turn.agent?.workLabel(active: turn.active) {
            Label(total, systemImage: "clock").font(.footnote).monospacedDigit()
                .foregroundStyle(Color.ink).fixedSize(horizontal: false, vertical: true)
        }
    }
}

struct UsageView: View {
    let workspace: Workspace
    @Environment(\.dismiss) private var dismiss

    private func summary(_ title: String, totals: UsageTotals, highlighted: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.headline).accessibilityAddTraits(.isHeader)
            Text(totals.tokenLabel)
                .font(.title2.bold()).foregroundStyle(Color.lagoon)
            LabeledContent("Input", value: totals.input.formatted())
            LabeledContent("Output", value: totals.output.formatted())
            Divider()
            LabeledContent("Requests", value: totals.requests.formatted())
            LabeledContent("Model calls", value: totals.calls.formatted())
            if let measured = totals.measured, totals.calls > 0 {
                LabeledContent("Calls with measured tokens", value: measured.formatted())
            }
            if let missing = totals.missingUsage, missing > 0 {
                LabeledContent("Missing token reports", value: missing.formatted())
            }
            if let failed = totals.failed, failed > 0 { LabeledContent("Failed calls", value: failed.formatted()) }
            if let ms = totals.ms, ms > 0 { LabeledContent("Time in model calls", value: ms.formatted() + " ms") }
            LabeledContent("Cost in USD", value: totals.costLabel)
        }
        .font(.subheadline).monospacedDigit()
        .padding(18)
        .background(highlighted ? Color.foam : Color.surface, in: RoundedRectangle(cornerRadius: 20))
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
                Text("\(item.totals.tokenLabel) · \(item.totals.costLabel)")
                    .monospacedDigit().foregroundStyle(Color.lagoon)
            }.font(.subheadline).foregroundStyle(Color.ink)
        }.card()
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                ProviderNotice(service: workspace.snapshot?.intelligence)
                if let turn = workspace.chat { RunReceipt(turn: turn) }
                if let report = workspace.snapshot?.metrics {
                    summary("This chat", totals: report.current(workspace.chatID) ?? .zero, highlighted: true)
                    Text("≈ marks estimated token counts. Partial totals have missing reports. External costs use configured rates and may differ from the provider’s bill.")
                        .font(.footnote).foregroundStyle(Color.muted)
                    summary("Account total", totals: report.total)
                    if !report.sessions.isEmpty {
                        Text("Recent sessions").font(.headline).accessibilityAddTraits(.isHeader)
                        ForEach(report.sessions.sorted { $0.updatedAt > $1.updatedAt }) { entry($0) }
                    }
                } else {
                    Text(workspace.online ? "Chat and account totals aren’t available yet." : "Connect to the coordinator to see usage.")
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
