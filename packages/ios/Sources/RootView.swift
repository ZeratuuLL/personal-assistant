import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Group {
            if app.server == nil {
                NavigationStack { ServerForm(first: true) }
            } else {
                Tabs()
            }
        }
        .tint(.accent)
        .onChange(of: phase, initial: true) {
            app.voice.inFront = phase == .active
            if phase == .background { app.enteredBackground() }
        }
        // Text from the server may carry any link; only web and mail links leave the app.
        .environment(\.openURL, OpenURLAction { url in
            ["http", "https", "mailto"].contains(url.scheme?.lowercased()) ? .systemAction : .discarded
        })
    }
}

extension Color {
    static let accent = Color(UIColor {
        $0.userInterfaceStyle == .dark ? UIColor(red: 0.44, green: 0.55, blue: 1, alpha: 1)
            : UIColor(red: 0.18, green: 0.34, blue: 0.85, alpha: 1)
    })
    static let userBubble = Color(UIColor {
        $0.userInterfaceStyle == .dark ? UIColor(red: 0.21, green: 0.32, blue: 0.79, alpha: 1)
            : UIColor(red: 0.18, green: 0.34, blue: 0.85, alpha: 1)
    })
}
