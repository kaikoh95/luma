import SwiftUI

extension Color {
    static let canvas = Color(red: 248/255, green: 248/255, blue: 245/255)
    static let ink = Color(red: 34/255, green: 37/255, blue: 35/255)
    static let lagoon = Color(red: 8/255, green: 127/255, blue: 115/255)
    static let foam = Color(red: 228/255, green: 244/255, blue: 238/255)
    static let muted = Color(red: 0.34, green: 0.39, blue: 0.37)
}

struct Orb: View {
    var size: CGFloat = 66
    var body: some View {
        Image("orb").resizable().scaledToFit()
            .frame(width: size, height: size)
            .shadow(color: .lagoon.opacity(0.2), radius: size * 0.22, y: size * 0.11)
            .accessibilityHidden(true)
    }
}

extension View {
    func card() -> some View {
        padding(18).background(.white, in: RoundedRectangle(cornerRadius: 24))
            .overlay(RoundedRectangle(cornerRadius: 24).stroke(Color.ink.opacity(0.08)))
    }
}
