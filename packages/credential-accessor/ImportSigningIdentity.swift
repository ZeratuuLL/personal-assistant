// One-time signing bootstrap, not a credential API. Transport passphrase arrives
// only on the anonymous stdin pipe; no secret arguments, environment, or output.
import Foundation
import Security

func execute() -> OSStatus {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard input.count < 16384,
          let json = try? JSONSerialization.jsonObject(with: input) as? [String:String],
          let file = json["file"], let password = json["password"],
          let data = try? Data(contentsOf: URL(fileURLWithPath:file)) else { return errSecParam }
    var keychain: SecKeychain?
    var trusted: SecTrustedApplication?
    var access: SecAccess?
    guard SecKeychainCopyDefault(&keychain) == errSecSuccess,
          SecTrustedApplicationCreateFromPath("/usr/bin/codesign", &trusted) == errSecSuccess,
          let trusted else { return errSecParam }
    guard SecAccessCreate("Personal Assistant Local Code Signing" as CFString, [trusted] as CFArray, &access) == errSecSuccess else { return errSecParam }
    var parameters = SecItemImportExportKeyParameters()
    parameters.version = UInt32(SEC_KEY_IMPORT_EXPORT_PARAMS_VERSION)
    let passphrase = password as CFString
    parameters.passphrase = Unmanaged.passUnretained(passphrase)
    parameters.accessRef = access.map { Unmanaged.passUnretained($0) }
    var format = SecExternalFormat.formatPKCS12
    var type = SecExternalItemType.itemTypeAggregate
    return withExtendedLifetime((passphrase, access)) {
        SecItemImport(data as CFData, nil, &format, &type, [], &parameters, keychain, nil)
    }
}
let status = execute()
if status == errSecSuccess { print("imported") }
else { print("signing-import-failed \(status)") }
exit(status == errSecSuccess ? 0 : 1)
