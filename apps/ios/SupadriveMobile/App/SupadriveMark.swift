import SwiftUI

struct SupadriveMark: View {
    var size: Double = 64

    var body: some View {
        Image("SupadriveMark")
            .resizable()
            .scaledToFit()
            .frame(width: size, height: size)
            .accessibilityLabel("Supadrive")
    }
}
