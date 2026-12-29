// Shrinks pictures. ImageIO only, so it also compiles into the macOS checks.
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum PictureCoder {
    /// A picture as it is sent: a JPEG at most `side` pixels long, turned upright, without the
    /// original's location and camera details. Nil when it cannot be read or stays over `limit` bytes.
    static func jpeg(from data: Data, side: Int = 2000, limit: Int) -> Data? {
        guard let image = thumbnail(data, side: side) else { return nil }
        for quality in [0.8, 0.65, 0.5, 0.35, 0.2] {
            let encoded = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(encoded, UTType.jpeg.identifier as CFString, 1, nil)
            else { return nil }
            CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            guard CGImageDestinationFinalize(destination) else { return nil }
            if encoded.length <= limit { return encoded as Data }
        }
        return nil
    }

    /// The picture upright and at most `side` pixels long, never enlarged. A large one is not decoded in full.
    static func thumbnail(_ data: Data, side: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, CGImageSourceGetPrimaryImageIndex(source), [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
        ] as CFDictionary)
    }
}
