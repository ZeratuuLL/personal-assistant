"""Keep native model traffic on the receipt-gated loopback route."""
import os
import sys
from ..context import NativeHistoryUnavailable

SANDBOX="/usr/bin/sandbox-exec"
PROFILE="""(version 1)
(allow default)
(deny network*)
(allow network-outbound (remote ip "localhost:*"))
(allow network-bind network-inbound (local ip "localhost:*"))
"""

def command_prefix():
    if sys.platform!="darwin" or not os.access(SANDBOX,os.X_OK):
        raise NativeHistoryUnavailable()
    return (SANDBOX,"-p",PROFILE)
