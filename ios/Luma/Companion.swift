import SwiftUI

/// A single timeline drives the bob, gaze and blink. The shadow stays on the ground.
struct Companion: View {
    let size: CGFloat
    let working: Bool
    var attentive = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var greetingStart = Date.distantPast

    var body: some View {
        Button {
            greetingStart = .now
        } label: {
            if reduceMotion || phase != .active {
                frame(at: 0, greetingTime: 0, still: true)
            } else {
                TimelineView(.animation(minimumInterval: 1.0 / 30)) { tick in
                    frame(at: tick.date.timeIntervalSinceReferenceDate,
                          greetingTime: tick.date.timeIntervalSince(greetingStart), still: false)
                }
            }
        }
        .buttonStyle(.plain).disabled(reduceMotion).accessibilityHidden(reduceMotion)
        .accessibilityLabel("Luma").accessibilityHint("Say hello")
        .onChange(of: working) { previous, current in
            if previous && !current { greetingStart = .now }
        }
    }

    private func frame(at time: TimeInterval, greetingTime: TimeInterval, still: Bool) -> some View {
        let wave = still ? 0 : sin(time * 1.65)
        let greeting = greetingTime > 0 && greetingTime < 1.2
        let progress = greeting ? greetingTime / 1.2 : 0
        let bounce = pow(sin(progress * .pi * 2), 2) * (1 - 0.65 * progress)
        let lift = size * (0.033 * wave + 0.075 * bounce)
        let tilt = sin(progress * .pi * 4) * sin(progress * .pi) * 7
        let angle = still ? 0 : (working ? sin(time * 4) * 5 : wave * 2 + tilt)
        return ZStack {
            Ellipse().fill(Color.lagoon.opacity(0.18))
                .frame(width: size * 0.65 - lift, height: size * 0.10)
                .blur(radius: size * 0.07).offset(y: size * 0.49)
            Orb(size: size)
                .overlay { face(at: time, greeting: greeting, still: still) }
                .overlay {
                    ForEach([-1.0, 1.0], id: \.self) { side in
                        Ellipse()
                            .fill(RadialGradient(colors: [Color(red: 0.93, green: 1, blue: 0.99),
                                                          Color(red: 0.52, green: 0.91, blue: 0.84),
                                                          Color(red: 0.1, green: 0.63, blue: 0.56)],
                                                 center: .topLeading, startRadius: 0, endRadius: size * 0.25))
                            .frame(width: size * 0.21, height: size * 0.18)
                            .shadow(color: .black.opacity(0.14), radius: size * 0.018, y: size * 0.016)
                            .rotationEffect(.degrees(side * -24))
                            .offset(x: size * side * 0.23, y: size * (0.37 - 0.063 * bounce))
                    }
                }
                .rotationEffect(.degrees(angle))
                .offset(y: -lift)
            Image(systemName: "sparkle")
                .font(.system(size: size * 0.18, weight: .medium))
                .foregroundStyle(Color(red: 0.98, green: 0.69, blue: 0.24))
                .scaleEffect(1 + bounce * 0.3)
                .offset(x: size * 0.4, y: size * -0.37 - lift * 0.4)
        }
        .frame(width: size, height: size)
    }

    private func face(at time: TimeInterval, greeting: Bool, still: Bool) -> some View {
        Canvas { context, size in
            // Coordinates use a 100-point square for all avatar sizes.
            context.scaleBy(x: size.width / 100, y: size.height / 100)
            let glance = still ? 0 : sin(time * (working ? 4.3 : 0.83)) * (working ? 5 : 2)
            context.translateBy(x: glance + (attentive ? -3 : 0), y: working ? -3 : attentive ? 2 : 0)
            let dark = Color(red: 0.025, green: 0.18, blue: 0.19)
            let blink = abs(time.truncatingRemainder(dividingBy: 4.8) - 2.35)
            let amount = still ? 1 : min(1, max(0, (blink - 0.026) / 0.09))
            for side in [-1.0, 1.0] {
                let x = 50 + 14 * side
                let blush = CGPoint(x: x + 7 * side, y: 56)
                context.fill(Path(ellipseIn: CGRect(x: blush.x - 9, y: 51, width: 18, height: 10)),
                             with: .radialGradient(Gradient(colors: [.orange.opacity(greeting ? 0.55 : 0.34), .clear]),
                                                   center: blush, startRadius: 0, endRadius: 9))
                if greeting {
                    var joy = Path()
                    joy.move(to: CGPoint(x: x - 4, y: 47))
                    joy.addQuadCurve(to: CGPoint(x: x + 4, y: 47), control: CGPoint(x: x, y: 38))
                    context.stroke(joy, with: .color(dark), style: StrokeStyle(lineWidth: 3.3, lineCap: .round))
                } else {
                    let height = 2 + 10 * amount
                    let eye = CGRect(x: x - 4.2, y: 45 - height / 2, width: 8.4, height: height)
                    context.fill(Path(ellipseIn: eye), with: .color(dark))
                    if amount > 0.6 {
                        context.fill(Path(ellipseIn: CGRect(x: x - 2.5, y: 41, width: 3.1, height: 3.1)),
                                     with: .color(.white.opacity(0.95)))
                    }
                }
            }
            if working {
                context.fill(Path(ellipseIn: CGRect(x: 47.5, y: 54, width: 5, height: 6)), with: .color(dark))
            } else {
                var smile = Path()
                smile.move(to: CGPoint(x: 43, y: 55))
                smile.addQuadCurve(to: CGPoint(x: 57, y: 55), control: CGPoint(x: 50, y: greeting ? 69 : 64))
                context.stroke(smile, with: .color(dark), style: StrokeStyle(lineWidth: 2.8, lineCap: .round))
            }
        }
    }
}
