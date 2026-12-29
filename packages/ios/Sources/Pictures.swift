// Pictures in the message box and in a chat: choosing, taking and showing them.
import PhotosUI
import SwiftUI

/// Where a picture on screen comes from: the bytes this device holds, or a chat's file on the Mac.
enum PictureSource: Hashable {
    case sent(Data)
    case saved(chat: String, name: String)
}

// MARK: message box

/// Adds pictures to a draft from the library, or from the camera where there is one.
struct PictureButton: View {
    let draft: Draft
    let limits: PictureLimits
    @State private var choosing = false
    @State private var chosen: [PhotosPickerItem] = []
    @State private var takingPhoto = false
    @State private var problem: String?

    private var room: Int { limits.count - draft.pictures.count - draft.preparing }

    var body: some View {
        // The picker and the camera belong to this view, not to the menu, which closes before they open.
        ZStack {
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Menu {
                    Button("Photo Library", systemImage: "photo.on.rectangle") { choosing = true }
                    Button("Take Photo", systemImage: "camera") { takingPhoto = true }
                } label: { icon }
            } else {
                Button { choosing = true } label: { icon }
            }
        }
        .disabled(room < 1)
        // The system picker runs outside the app, so it needs no permission. `.current` leaves the file as it is.
        .photosPicker(isPresented: $choosing, selection: $chosen, maxSelectionCount: max(room, 1),
                      selectionBehavior: .ordered, matching: .images, preferredItemEncoding: .current)
        .onChange(of: chosen) {
            guard !chosen.isEmpty else { return }
            add(chosen.map { item in { (try? await item.loadTransferable(type: PickedPicture.self))?.data } })
            chosen = []
        }
        .fullScreenCover(isPresented: $takingPhoto) {
            CameraPicker { photo in
                takingPhoto = false
                // As a file, so that a photo is turned and shrunk like a library picture.
                if let photo { add([{ await Task.detached { photo.jpegData(compressionQuality: 0.95) }.value }]) }
            }
            .ignoresSafeArea()
        }
        .alert("Picture not added", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button("OK") {}
        } message: {
            Text(problem ?? "")
        }
    }

    private var icon: some View {
        Image(systemName: "photo.badge.plus").font(.system(size: 22)).frame(width: 36, height: 38).contentShape(Rectangle())
            .accessibilityLabel("Add pictures")
    }

    /// Read and shrink pictures one by one, in the order they were chosen.
    private func add(_ chosen: [() async -> Data?]) {
        // An unsent message can have come back into the box while the picker was open.
        let files = chosen.prefix(max(room, 0))
        if files.count < chosen.count { problem = "A message can have at most \(limits.count) pictures." }
        draft.preparing += files.count
        let limit = limits.bytes
        Task {
            for file in files {
                let original = await file()
                let picture = await Task.detached { original.flatMap { PictureCoder.jpeg(from: $0, limit: limit) } }.value
                draft.preparing -= 1
                if let picture { draft.pictures.append(picture) } else { problem = "It could not be read." }
            }
        }
    }
}

/// The original file of a chosen still picture.
private struct PickedPicture: Transferable {
    let data: Data

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(importedContentType: .image) { PickedPicture(data: $0) }
    }
}

/// The system camera, for one still photo. It hands over nil when cancelled.
private struct CameraPicker: UIViewControllerRepresentable {
    let done: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void

        init(done: @escaping (UIImage?) -> Void) { self.done = done }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

/// The pictures that go with the next message, each with a button to take it out again.
struct DraftPictures: View {
    let draft: Draft

    var body: some View {
        if !draft.pictures.isEmpty || draft.preparing > 0 {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(draft.pictures.indices, id: \.self) { index in
                        let source = PictureSource.sent(draft.pictures[index])
                        PictureView(api: nil, source: source, square: 64).id(source)
                            .accessibilityLabel("Picture \(index + 1)")
                            .overlay(alignment: .topTrailing) {
                                Button { draft.pictures.remove(at: index) } label: {
                                    Image(systemName: "xmark.circle.fill").font(.system(size: 20))
                                        .symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6))
                                        .padding(3).frame(width: 40, height: 40, alignment: .topTrailing)
                                        .contentShape(Rectangle())
                                }
                                .accessibilityLabel("Remove picture \(index + 1)")
                            }
                    }
                    ForEach(0..<draft.preparing, id: \.self) { _ in
                        ProgressView().frame(width: 64, height: 64)
                            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
                            .accessibilityLabel("Preparing a picture")
                    }
                }
            }
        }
    }
}

// MARK: chat

/// A sent message's pictures: one as it is, several as squares, two in a row.
struct MessagePictures: View {
    let api: AgentAPI
    let pictures: [PictureSource]

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            ForEach(Array(stride(from: 0, to: pictures.count, by: 2)), id: \.self) { first in
                HStack(spacing: 6) {
                    ForEach(first..<min(first + 2, pictures.count), id: \.self) { index in
                        PictureView(api: api, source: pictures[index], square: pictures.count == 1 ? nil : 117)
                            .id(pictures[index])
                            .accessibilityLabel("Your picture \(index + 1) of \(pictures.count)")
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// One picture, cut to a square of the given size or whole within 240 points. Its source never changes.
private struct PictureView: View {
    let api: AgentAPI?
    let source: PictureSource
    let square: CGFloat?
    @State private var image: UIImage?

    init(api: AgentAPI?, source: PictureSource, square: CGFloat?) {
        self.api = api
        self.source = source
        self.square = square
        // At once when it was shown before, so that a sent picture does not blink on its way into the chat.
        _image = State(initialValue: PictureCache.image(source))
    }

    var body: some View {
        Group {
            if let image {
                if let square {
                    Image(uiImage: image).resizable().scaledToFill().frame(width: square, height: square)
                } else {
                    let scale = min(240 / max(image.size.width, image.size.height), 1)
                    Image(uiImage: image).resizable().frame(width: image.size.width * scale, height: image.size.height * scale)
                }
            } else {
                ProgressView().frame(width: square ?? 240, height: square ?? 180).background(Color(.secondarySystemBackground))
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .contentShape(RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isImage)
        .task {
            // Reading is safe to repeat, and the Mac may be out of reach for a while.
            while image == nil, !Task.isCancelled {
                image = await PictureCache.load(source, api)
                if image == nil { try? await Task.sleep(for: .seconds(5)) }
            }
        }
    }
}

/// Small versions of pictures shown lately, in memory only.
@MainActor private enum PictureCache {
    private static let images = NSCache<NSObject, UIImage>()

    private static func key(_ source: PictureSource) -> NSObject {
        switch source {
        case .sent(let data): data as NSData
        case .saved(let chat, let name): "\(chat)/\(name)" as NSString
        }
    }

    static func image(_ source: PictureSource) -> UIImage? { images.object(forKey: key(source)) }

    static func load(_ source: PictureSource, _ api: AgentAPI?) async -> UIImage? {
        let data: Data?
        switch source {
        case .sent(let bytes): data = bytes
        case .saved(let chat, let name): data = try? await api?.picture(chat, name: name)
        }
        // 240 points on a 3x screen; the full picture is never held decoded.
        let image = await Task.detached { data.flatMap { PictureCoder.thumbnail($0, side: 720) }.map { UIImage(cgImage: $0) } }.value
        if let image { images.setObject(image, forKey: key(source)) }
        return image
    }
}
