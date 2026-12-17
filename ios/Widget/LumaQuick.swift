import SwiftUI
import WidgetKit

private struct QuickEntry: TimelineEntry { let date: Date }

private struct QuickProvider: TimelineProvider {
    func placeholder(in context: Context) -> QuickEntry { QuickEntry(date: Date()) }
    func getSnapshot(in context: Context, completion: @escaping (QuickEntry) -> Void) {
        completion(placeholder(in: context))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<QuickEntry>) -> Void) {
        completion(Timeline(entries: [placeholder(in: context)], policy: .never))
    }
}

private struct QuickView: View {
    @Environment(\.widgetFamily) private var family
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Orb(size: 35)
                Text("Luma").font(.headline)
                Spacer()
            }
            Spacer(minLength: 0)
            if family == .systemMedium {
                HStack(spacing: 12) {
                    quick("Note", "square.and.pencil", "note")
                    quick("5 min", "timer", "timer")
                    quick("Review", "tray", "inbox")
                }
            } else {
                HStack {
                    Text("Ask Luma").font(.headline)
                    Spacer()
                    Image(systemName: "arrow.up.right")
                }.foregroundStyle(Color.lagoon)
            }
        }
        .foregroundStyle(Color.ink)
        .containerBackground(Color.canvas, for: .widget)
        .widgetURL(URL(string: "lumaquick://compose"))
    }

    private func quick(_ name: String, _ symbol: String, _ path: String) -> some View {
        Link(destination: URL(string: "lumaquick://" + path)!) {
            VStack(spacing: 6) {
                Image(systemName: symbol)
                Text(name).font(.caption.bold())
            }.foregroundStyle(Color.lagoon)
                .frame(maxWidth: .infinity, minHeight: 55)
                .background(Color.foam, in: RoundedRectangle(cornerRadius: 17))
        }
    }
}

@main
struct LumaQuick: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "LumaQuick", provider: QuickProvider()) { _ in QuickView() }
            .configurationDisplayName("Ask Luma")
            .description("Open Luma to review requests or prepare a note or timer.")
            .supportedFamilies([.systemSmall, .systemMedium])
    }
}
