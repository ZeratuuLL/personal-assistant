"""Device-local API key storage through the macOS Security framework.

Routine reads never permit an OS authentication dialog. This module does not
use a shell, environment variables, or delete-and-recreate replacement.
"""
from contextlib import contextmanager
import ctypes
import sys
import threading

from .models import RouteError

SERVICE = "personal-assistant.routes.google"
ACCOUNT = "default"
ERR_NOT_FOUND = -25300
_INTERACTION_LOCK = threading.RLock()


def _status_error(status: int, operation: str) -> RouteError:
    if status == ERR_NOT_FOUND and operation == "read":
        return RouteError("setup_required", "No Google Maps API key is enrolled. Run bin/route-plan auth enroll in a terminal.")
    errors = {
        -25308: ("keychain_interaction_required", "Keychain needs authorization or unlocking. Unlock your login Keychain in Keychain Access and review this process's access to the saved item, then retry."),
        -25293: ("keychain_access_denied", "Keychain denied this process access. Open Keychain Access and review this process's permissions for the saved item, then retry."),
        -128: ("keychain_cancelled", "Keychain authorization was cancelled; run bin/route-plan auth enroll when ready."),
        -25291: ("keychain_unavailable", "macOS Keychain is unavailable. Sign in to a macOS desktop session and retry."),
        -25299: ("keychain_conflict", "The Keychain item changed during enrollment; retry bin/route-plan auth enroll."),
        -26275: ("keychain_invalid_item", "The saved Keychain item could not be decoded. Replace it with bin/route-plan auth enroll."),
    }
    code, message = errors.get(status, ("keychain_error", "Keychain could not complete this operation. Check macOS Keychain access and retry."))
    return RouteError(code, message)


def _valid_key(key) -> bool:
    return (isinstance(key, str) and 0 < len(key) <= 4096 and key.isascii()
            and all(32 < ord(c) < 127 for c in key))


class _Security:
    """Small binding with explicit CoreFoundation ownership and OSStatus results."""
    def __init__(self):
        if sys.platform != "darwin":
            raise RouteError("unsupported_platform", "Route API key storage requires macOS Keychain; run this tool on macOS.")
        try:
            self.cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
            self.sec = ctypes.CDLL("/System/Library/Frameworks/Security.framework/Security")
            self._configure()
        except (OSError, AttributeError, ValueError):
            raise RouteError("keychain_unavailable", "The macOS Security framework could not be loaded; retry from a macOS desktop session.") from None

    def _configure(self):
        ptr, status, index = ctypes.c_void_p, ctypes.c_int32, ctypes.c_long
        functions = {
            "CFStringCreateWithCString": (ptr, [ptr, ctypes.c_char_p, ctypes.c_uint32]),
            "CFDictionaryCreateMutable": (ptr, [ptr, index, ptr, ptr]),
            "CFDictionarySetValue": (None, [ptr, ptr, ptr]),
            "CFDataCreate": (ptr, [ptr, ptr, index]),
            "CFDataGetLength": (index, [ptr]),
            "CFDataGetBytePtr": (ptr, [ptr]),
            "CFDataGetTypeID": (ctypes.c_ulong, []),
            "CFGetTypeID": (ctypes.c_ulong, [ptr]),
            "CFRelease": (None, [ptr]),
        }
        for name, (result, args) in functions.items():
            function = getattr(self.cf, name)
            function.restype, function.argtypes = result, args
        for name, args in {
            "SecKeychainGetUserInteractionAllowed": [ctypes.POINTER(ctypes.c_ubyte)],
            "SecKeychainSetUserInteractionAllowed": [ctypes.c_ubyte],
            "SecItemCopyMatching": [ptr, ctypes.POINTER(ptr)],
            "SecItemUpdate": [ptr, ptr], "SecItemAdd": [ptr, ctypes.POINTER(ptr)],
        }.items():
            function = getattr(self.sec, name)
            function.restype, function.argtypes = status, args
        self._keys = {name: ptr.in_dll(self.sec, name).value for name in (
            "kSecClass", "kSecClassGenericPassword", "kSecAttrService", "kSecAttrAccount",
            "kSecAttrSynchronizable", "kSecValueData", "kSecReturnData", "kSecMatchLimit",
            "kSecMatchLimitOne", "kSecUseAuthenticationUI", "kSecUseAuthenticationUIFail")}
        self._true = ptr.in_dll(self.cf, "kCFBooleanTrue").value
        self._false = ptr.in_dll(self.cf, "kCFBooleanFalse").value
        self._dict_keys = ctypes.addressof(ctypes.c_byte.in_dll(self.cf, "kCFTypeDictionaryKeyCallBacks"))
        self._dict_values = ctypes.addressof(ctypes.c_byte.in_dll(self.cf, "kCFTypeDictionaryValueCallBacks"))

    @contextmanager
    def _objects(self):
        owned = []
        try:
            yield owned
        finally:
            for value in reversed(owned):
                self.cf.CFRelease(value)

    @staticmethod
    def _own(value, owned):
        if not value:
            raise RouteError("keychain_error", "Could not prepare the Keychain operation; retry.")
        owned.append(value)
        return value

    def _string(self, value: str, owned):
        return self._own(self.cf.CFStringCreateWithCString(None, value.encode("utf-8"), 0x08000100), owned)

    def _data(self, value: str, owned):
        raw = value.encode("utf-8")
        buffer = ctypes.create_string_buffer(raw)
        return self._own(self.cf.CFDataCreate(None, buffer, len(raw)), owned)

    def _dictionary(self, values, owned):
        dictionary = self._own(self.cf.CFDictionaryCreateMutable(None, 0, self._dict_keys, self._dict_values), owned)
        for key, value in values.items():
            self.cf.CFDictionarySetValue(dictionary, self._keys[key], value)
        return dictionary

    def _query_values(self, owned):
        return {"kSecClass": self._keys["kSecClassGenericPassword"],
                "kSecAttrService": self._string(SERVICE, owned),
                "kSecAttrAccount": self._string(ACCOUNT, owned),
                "kSecAttrSynchronizable": self._false}

    def interaction_allowed(self):
        value = ctypes.c_ubyte()
        status = self.sec.SecKeychainGetUserInteractionAllowed(ctypes.byref(value))
        return status, bool(value.value)

    def set_interaction(self, allowed: bool):
        return self.sec.SecKeychainSetUserInteractionAllowed(allowed)

    def read(self):
        with self._objects() as owned:
            values = self._query_values(owned)
            values.update({"kSecReturnData": self._true, "kSecMatchLimit": self._keys["kSecMatchLimitOne"],
                           "kSecUseAuthenticationUI": self._keys["kSecUseAuthenticationUIFail"]})
            query = self._dictionary(values, owned)
            result = ctypes.c_void_p()
            status = self.sec.SecItemCopyMatching(query, ctypes.byref(result))
            if result.value:
                owned.append(result.value)
            if status != 0:
                return status, None
            if not result.value or self.cf.CFGetTypeID(result) != self.cf.CFDataGetTypeID():
                return -26275, None
            length = self.cf.CFDataGetLength(result)
            if not 0 < length <= 4096:
                return -26275, None
            pointer = self.cf.CFDataGetBytePtr(result)
            if not pointer:
                return -26275, None
            return 0, ctypes.string_at(pointer, length)

    def update(self, key: str):
        with self._objects() as owned:
            query = self._dictionary(self._query_values(owned), owned)
            attributes = self._dictionary({"kSecValueData": self._data(key, owned)}, owned)
            return self.sec.SecItemUpdate(query, attributes)

    def add(self, key: str):
        with self._objects() as owned:
            values = self._query_values(owned)
            values["kSecValueData"] = self._data(key, owned)
            return self.sec.SecItemAdd(self._dictionary(values, owned), None)


def _binding():
    return _Security()


@contextmanager
def _interaction(binding, allowed: bool):
    # Security's setting is process-wide, so serialize this module's accesses.
    with _INTERACTION_LOCK:
        status, original = binding.interaction_allowed()
        if status:
            raise _status_error(status, "interaction")
        try:
            status = binding.set_interaction(allowed)
            if status:
                raise _status_error(status, "interaction")
            yield
        finally:
            status = binding.set_interaction(original)
            if status:
                raise _status_error(status, "restore")


def get_key() -> str:
    binding = _binding()
    with _interaction(binding, False):
        status, raw = binding.read()
        if status:
            raise _status_error(status, "read")
        try:
            key = raw.decode("utf-8") if isinstance(raw, bytes) else None
        except UnicodeError:
            key = None
        if not _valid_key(key):
            raise _status_error(-26275, "read")
        return key


def store_key(key: str) -> None:
    if not _valid_key(key):
        raise RouteError("invalid_key", "Enter a nonempty API key containing only visible ASCII characters, without spaces.")
    binding = _binding()
    with _interaction(binding, True):
        status = binding.update(key)
        if status == ERR_NOT_FOUND:
            status = binding.add(key)
        if status:
            raise _status_error(status, "write")
