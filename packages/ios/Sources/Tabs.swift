import SwiftUI

enum AppTab { case chats, reminders }

/// The bar at the bottom. An open chat hides it, as its message box takes that place.
struct Tabs: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase

    var body: some View {
        @Bindable var app = app
        TabView(selection: $app.tab) {
            ChatList()
                .tabItem { Label("Chats", systemImage: "bubble.left.and.bubble.right") }
                .tag(AppTab.chats)
            ReminderScreen()
                .tabItem { Label("Reminders", systemImage: "bell") }
                .badge(app.reminders.unseen)
                .tag(AppTab.reminders)
        }
        .task(id: Watching(server: app.server, active: phase == .active)) {
            if phase == .active { await app.reminders.watch() }
        }
    }

    private struct Watching: Equatable {
        let server: URL?
        let active: Bool
    }
}
