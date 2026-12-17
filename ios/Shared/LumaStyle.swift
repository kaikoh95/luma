import SwiftUI
import UIKit

extension Color {
    private static func adaptive(_ light: Int, _ dark: Int) -> Color {
        Color(uiColor: UIColor { traits in
            let rgb = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(rgb >> 16) / 255,
                           green: CGFloat(rgb >> 8 & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }
    static let canvas = adaptive(0xf7faf8, 0x101617)
    static let surface = adaptive(0xffffff, 0x1b2528)
    static let ink = adaptive(0x162c29, 0xedf5f3)
    static let lagoon = adaptive(0x076e61, 0x85e1c7)
    static let foam = adaptive(0xe1f4ef, 0x1f4039)
    static let muted = adaptive(0x4b605b, 0xb5c6c3)
}

struct Orb: View {
    var size: CGFloat = 66
    var body: some View {
        Image("orb").resizable().interpolation(.high).scaledToFit()
            .frame(width: size, height: size)
            .shadow(color: .lagoon.opacity(0.2), radius: size * 0.22, y: size * 0.11)
            .accessibilityHidden(true)
    }
}

extension View {
    func card() -> some View {
        padding(18).background(Color.surface, in: RoundedRectangle(cornerRadius: 22))
            .overlay(RoundedRectangle(cornerRadius: 22).stroke(Color.ink.opacity(0.1)))
    }
}
