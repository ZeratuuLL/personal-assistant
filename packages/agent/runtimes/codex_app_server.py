"""Unregistered controller for the vendor-owned Codex app-server loop.

Only SDK input/control and typed tool results are sent here. Every model request
originates in the native client and crosses the mandatory confined gateway.
"""
import copy
import hashlib
import json
import os
import selectors
import threading
import time
from urllib.parse import urlsplit

from ...domain_api import generate, invoke
from ..context import NativeHistoryUnavailable
from .base import Final, Text
from .codex_gateway import CodexDiscovery, CodexGateway, MODEL_HEADER, MODEL_TOKEN_ENV
from .codex_local import _failure
from .native_auth_proxy import NativeAuthProxy
from .native_protocol import NativeProtocolError

PROVIDER_NAME = "pa_native_bridge"
SETUP_SECONDS = 60
CODEX_AUTH_AUTHORITIES = frozenset({"auth.openai.com:443"})
CODEX_MODEL_AUTHORITIES = frozenset({"chatgpt.com:443", "api.openai.com:443"})
PRODUCTION_ROUTES = {'chatgpt': 'https://chatgpt.com/backend-api/codex', 'api': 'https://api.openai.com/v1'}


class AccountBindingError(Exception):
    def __init__(self, code='runtime_failed'):
        self.code = code
        super().__init__(code)


class _DriverStopped(NativeProtocolError):
    """An owned cancellation prevented a control-pipe write; no protocol claim."""


def account_source(result, *, discovery_origin=None):
    """Classify only the native account receipt; retain no raw identity fields."""
    if not isinstance(result, dict) or 'account' not in result:
        raise AccountBindingError()
    account = result['account']
    if account is None:
        raise AccountBindingError('runtime_not_logged_in')
    if (not isinstance(account, dict) or result.get('requiresOpenaiAuth') is not True
            or 'workspaceRouting' not in result):
        raise AccountBindingError()
    user = result.get('userId')
    if user is not None and (not isinstance(user, str) or not user):
        raise AccountBindingError()
    routing = result['workspaceRouting']
    if account.get('type') == 'apiKey' and routing is None and user is None:
        return 'api', None
    if account.get('type') != 'chatgpt':
        raise AccountBindingError()
    if routing is None:
        return 'chatgpt', None
    if (not isinstance(routing, dict)
            or set(routing) != {'chatgptAccountId', 'backendOrigin', 'accountRoutingOverride'}
            or routing['accountRoutingOverride'] != 'NO_CONSTRAINT'
            or not isinstance(routing['chatgptAccountId'], str) or not routing['chatgptAccountId']
            or not isinstance(routing['backendOrigin'], str)):
        raise AccountBindingError()
    try:
        origin = urlsplit(routing['backendOrigin'])
        valid = (origin.scheme == 'https' and origin.hostname == 'chatgpt.com' and origin.port in (None, 443)
                 and origin.username is None and origin.password is None and origin.path in ('', '/')
                 and not origin.query and not origin.fragment)
        if not valid and discovery_origin is not None:
            alias = urlsplit(discovery_origin)
            valid = (alias.scheme == 'https' and alias.hostname == 'localhost' and alias.port is not None
                     and alias.username is None and alias.password is None and not alias.path
                     and not alias.query and not alias.fragment
                     and origin.scheme == alias.scheme and origin.netloc == alias.netloc
                     and origin.path in ('', '/') and not origin.query and not origin.fragment)
    except ValueError:
        valid = False
    if not valid:
        raise AccountBindingError()
    marker = None
    if user is not None:
        preimage = ['personal-assistant/codex-account/v1', user, routing['chatgptAccountId'],
                    'https', 'chatgpt.com', 443]
        marker = 'native-account-v1:sha256:' + hashlib.sha256(
            json.dumps(preimage, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
    return 'chatgpt', marker


class CodexAppServer:
    """Own one fresh SDK thread and one app turn; not a registered runtime."""
    def __init__(self, context, *, routes, model, effort, policy, context_update):
        if (CODEX_AUTH_AUTHORITIES & CODEX_MODEL_AUTHORITIES or
                {urlsplit(url).netloc+':443' for url in PRODUCTION_ROUTES.values()} != CODEX_MODEL_AUTHORITIES):
            raise NativeHistoryUnavailable()
        self.context, self.model, self.effort = context, model, effort
        self.gateway = CodexGateway(context, routes=routes, selected_model=model,
            policy=policy, context_update=context_update)
        try:
            self.auth_proxy = NativeAuthProxy(model_origin=routes['chatgpt'], authorities=CODEX_AUTH_AUTHORITIES)
            try:
                self.discovery = CodexDiscovery(context.private_dir)
            except BaseException:
                self.auth_proxy.close()
                raise
        except BaseException:
            self.gateway.close()
            raise
        self._lock = threading.RLock()
        self._cancel = threading.Event()
        self._process = None
        self._workers = []
        self._closed = False

    def command(self, executable):
        # Model requests reach only the gateway. Native-owned refresh can use
        # the opaque, authority-pinned tunnel; neither permits model bypass.
        port = self.gateway._server.server_port
        auth_port = urlsplit(self.auth_proxy.address).port
        discovery_port = urlsplit(self.discovery.origin).port
        profile = ('(version 1)(allow default)(deny network*)'
                   f'(allow network-outbound (remote ip "localhost:{port}"))'
                   f'(allow network-outbound (remote ip "localhost:{auth_port}"))'
                   f'(allow network-outbound (remote ip "localhost:{discovery_port}"))'
                   '(allow network-bind network-inbound (local ip "localhost:*"))')
        provider = {'name': PROVIDER_NAME, 'base_url': self.gateway.address+'/v1',
                    'wire_api': 'responses', 'requires_openai_auth': True, 'supports_websockets': False,
                    'env_http_headers': {MODEL_HEADER: MODEL_TOKEN_ENV}}
        # JSON strings/inline tables are valid for these TOML scalar overrides.
        inline = '{ '+', '.join(json.dumps(k)+' = '+self._toml(v) for k,v in provider.items())+' }'
        argv = ['/usr/bin/sandbox-exec', '-p', profile, executable, 'app-server',
                '-c', 'model_provider='+json.dumps(PROVIDER_NAME),
                '-c', 'model_providers.'+PROVIDER_NAME+'='+inline,
                '-c', 'chatgpt_base_url='+json.dumps(self.discovery.address),
                '-c', 'tool_registry.error_on_tool_collisions=true',
                '-c', 'model_reasoning_effort='+json.dumps(self.effort)]
        return argv

    @staticmethod
    def _toml(value):
        if isinstance(value, dict):
            return '{ '+', '.join(json.dumps(k)+' = '+json.dumps(v) for k,v in value.items())+' }'
        return json.dumps(value)

    def _send(self, message):
        with self._lock:
            if self._cancel.is_set():
                raise _DriverStopped()
            if self._process is None or self._closed:
                raise NativeProtocolError()
            payload = json.dumps(message)+'\n'
            try:
                self._process.stdin.write(payload)
                self._process.stdin.flush()
            except OSError:
                if self._cancel.is_set():
                    raise _DriverStopped() from None
                raise

    def environment(self):
        return {MODEL_TOKEN_ENV:self.gateway._token, **self.auth_proxy.environment(self.gateway.address),
                'NO_PROXY':'127.0.0.1,localhost', 'no_proxy':'127.0.0.1,localhost',
                'CODEX_CA_CERTIFICATE':str(self.discovery.ca_file)}

    def cancel(self):
        # The runner owns signals and reaping. This callback must never block
        # on a request, invocation, pipe write or listener shutdown.
        self._cancel.set()
        self.discovery.stop_admission()
        self.gateway._stopping = True

    def _tool(self, message):
        try:
            answer = self.gateway.invoke(message['params'])
            self._send({'id':message['id'],'result':answer})
        except _DriverStopped:
            pass  # The admitted outcome is already durable; delivery was stopped.
        except Exception:
            self.gateway.failed = True
            try:
                self._send({'id':message['id'],'error':{'code':-32603,'message':'Assistant execution unavailable'}})
            except (OSError, ValueError, NativeProtocolError):
                pass

    def drive(self, process, text, on_event, cancel):
        if text != self.gateway.journal.user or self._process is not None or self._closed:
            raise NativeHistoryUnavailable()
        self._process = process
        unregister = cancel.register(self.cancel)
        selector = selectors.DefaultSelector()
        buffer = b''
        final = Final(False, 'runtime_failed')
        phase, streamed, completed = 'initialize', {}, set()
        segments, emitted = [], []

        def emit(text):
            emitted.append(text)
            on_event(Text(text))
        setup_deadline = time.monotonic()+SETUP_SECONDS
        definitions = [invoke.loader_definition(), *generate.tools_document()['tools']]
        tools = [{'name':d['name'],'description':d['description'],'inputSchema':d['input_schema']} for d in definitions]
        try:
            selector.register(process.stdout,selectors.EVENT_READ)
            self._send({'id':'initialize','method':'initialize','params':{
                'clientInfo':{'name':'personal-assistant-native','version':'1'},'capabilities':{'experimentalApi':True}}})
            while not self._cancel.is_set():
                if phase != 'turn' and time.monotonic() >= setup_deadline:
                    if not self._cancel.is_set():
                        self.gateway.failed = True
                    break
                if not selector.select(0.05):
                    continue
                try:
                    chunk = os.read(process.stdout.fileno(),65536)
                except OSError:
                    if self._cancel.is_set():
                        raise _DriverStopped() from None
                    raise
                if not chunk:
                    if not self._cancel.is_set():
                        self.gateway.failed = True
                    break
                buffer += chunk
                ended = False
                while b'\n' in buffer:
                    if self._cancel.is_set():
                        ended = True; break
                    line,buffer = buffer.split(b'\n',1)
                    if not line:
                        continue
                    message = json.loads(line)
                    method,identity = message.get('method'),message.get('id')
                    if identity == 'initialize':
                        if phase != 'initialize':
                            raise NativeProtocolError()
                        if 'error' in message:
                            self.gateway.failed = True
                            final = Final(False,_failure(json.dumps(message['error']))); ended = True; break
                        self._send({'method':'initialized'})
                        self._send({'id':'account','method':'account/read','params':{}})
                        phase = 'account'
                    elif identity == 'account':
                        if phase != 'account' or 'error' in message:
                            raise AccountBindingError()
                        route, marker = account_source(message['result'], discovery_origin=self.discovery.origin)
                        if self._cancel.is_set():
                            break
                        self.gateway.bind(route, marker)
                        self._send({'id':'thread','method':'thread/start','params':{
                            'model':self.model,'modelProvider':PROVIDER_NAME,'cwd':str(self.context.checkout),
                            'approvalPolicy':'never','sandbox':'read-only','dynamicTools':tools}})
                        phase = 'thread'
                    elif identity == 'thread':
                        if phase != 'thread':
                            raise NativeProtocolError()
                        if 'error' in message:
                            self.gateway.failed = True
                            final = Final(False,_failure(json.dumps(message['error']))); ended = True; break
                        result = message['result']
                        if result.get('modelProvider',result['thread'].get('modelProvider')) != PROVIDER_NAME:
                            raise NativeProtocolError()
                        self.gateway.journal.bind_input(thread=result['thread'],text=text)
                        self._send({'id':'turn','method':'turn/start','params':{
                            'threadId':self.gateway.journal.thread_id,'input':[{'type':'text','text':text}]}})
                        phase = 'turn'
                    elif identity == 'turn':
                        if 'error' in message:
                            self.gateway.failed = True
                            final = Final(False,_failure(json.dumps(message['error']))); ended = True; break
                        self.gateway.journal.bind_turn(self.gateway.journal.thread_id,message['result']['turn']['id'])
                    elif method == 'turn/started':
                        self.gateway.journal.bind_turn(message['params']['threadId'],message['params']['turn']['id'])
                    elif method == 'item/tool/call':
                        worker = threading.Thread(target=self._tool,args=(copy.deepcopy(message),),daemon=True)
                        self._workers.append(worker); worker.start()
                    elif method == 'item/agentMessage/delta':
                        params = message['params']
                        if (params['threadId'] != self.gateway.journal.thread_id or params['turnId'] != self.gateway.journal.turn_id
                                or not isinstance(params['itemId'],str) or not params['itemId']
                                or params['itemId'] in completed or not isinstance(params['delta'],str)):
                            raise NativeProtocolError()
                        streamed.setdefault(params['itemId'],[]).append(params['delta'])
                        emit(params['delta'])
                    elif method == 'item/completed' and message['params']['item'].get('type') == 'agentMessage':
                        params = message['params']
                        if params['threadId'] != self.gateway.journal.thread_id or params['turnId'] != self.gateway.journal.turn_id:
                            raise NativeProtocolError()
                        item = params['item']
                        if (not isinstance(item['id'],str) or not item['id'] or item['id'] in completed
                                or not isinstance(item['text'],str)
                                or item['id'] in streamed and ''.join(streamed[item['id']]) != item['text']):
                            raise NativeProtocolError()
                        completed.add(item['id'])
                        segments.append(item['text']+'\n\n')
                        emit(('' if item['id'] in streamed else item['text'])+'\n\n')
                    elif method == 'turn/completed':
                        params = message['params']
                        if params['threadId'] != self.gateway.journal.thread_id or params['turn']['id'] != self.gateway.journal.turn_id:
                            raise NativeProtocolError()
                        if params['turn']['status'] == 'completed' and not self.gateway.failed:
                            if set(streamed)-completed:
                                raise NativeProtocolError()
                            self.gateway.confirm_completion(segments,''.join(emitted))
                            final = Final(True)
                        else:
                            self.gateway.failed = True
                            final = Final(False,self.gateway.failure_code or _failure(json.dumps(params['turn'].get('error'))))
                        ended = True; break
                    elif identity is not None and method is not None:
                        # No approval, command or other native server request can
                        # enter an execution path outside the typed registry call.
                        raise NativeProtocolError()
                if ended:
                    break
        except _DriverStopped:
            final = Final(False,'runtime_failed')
        except AccountBindingError as exc:
            self.gateway.failed = True
            final = Final(False, exc.code)
        except OSError:
            # Only owned pipe operations translate Stop-induced errors above.
            # Source/storage errors remain fatal even when Stop arrived first.
            self.gateway.failed = True
            final = Final(False,self.gateway.failure_code or 'runtime_failed')
        except (ValueError, KeyError, NativeProtocolError):
            self.gateway.failed = True
            final = Final(False,self.gateway.failure_code or 'runtime_failed')
        finally:
            selector.close()
            unregister()
            if not final.ok and self.gateway.failure_code:
                final = Final(False,self.gateway.failure_code)
            if self._cancel.is_set():
                final = Final(False,'runtime_failed')
            if not final.ok and not self._cancel.is_set():
                self.gateway.failed = True
        return final

    def close(self):
        with self._lock:
            if self._closed:
                return
            self._closed = True
        self.discovery.stop_admission()
        try:
            self.gateway.close()
        finally:
            try:
                for worker in self._workers:
                    worker.join(timeout=5)
                if any(worker.is_alive() for worker in self._workers):
                    raise RuntimeError('Native invocation drain unavailable')
            finally:
                try:
                    self.discovery.close()
                finally:
                    self.auth_proxy.close()
