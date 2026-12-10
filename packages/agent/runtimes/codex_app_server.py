"""Unregistered controller for the vendor-owned Codex app-server loop.

Only SDK input/control and typed tool results are sent here. Every model request
originates in the native client and crosses the mandatory confined gateway.
"""
import copy
import json
import os
import selectors
import subprocess
import threading
import time
from urllib.parse import urlsplit

from ...domain_api import generate, invoke
from .. import procs
from ..context import NativeHistoryUnavailable
from .base import Final, Native, Text
from .codex_gateway import CodexGateway, MODEL_HEADER, MODEL_TOKEN_ENV
from .codex_local import _failure
from .native_auth_proxy import NativeAuthProxy
from .native_protocol import NativeProtocolError

PROVIDER_NAME = "pa_native_bridge"
CODEX_AUTH_AUTHORITIES = frozenset({"auth.openai.com:443"})
CODEX_MODEL_AUTHORITIES = frozenset({"chatgpt.com:443", "api.openai.com:443"})


class CodexAppServer:
    """Own one fresh SDK thread and one app turn; not a registered runtime."""
    def __init__(self, context, *, upstream, model, effort, policy, context_update, account_binding=None):
        if CODEX_AUTH_AUTHORITIES & CODEX_MODEL_AUTHORITIES:
            raise NativeHistoryUnavailable()
        self.context, self.model, self.effort = context, model, effort
        self.gateway = CodexGateway(context, upstream=upstream, selected_model=model,
            policy=policy, context_update=context_update, account_binding=account_binding)
        try:
            self.auth_proxy = NativeAuthProxy(model_origin=upstream, authorities=CODEX_AUTH_AUTHORITIES)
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
        profile = ('(version 1)(allow default)(deny network*)'
                   f'(allow network-outbound (remote ip "localhost:{port}"))'
                   f'(allow network-outbound (remote ip "localhost:{auth_port}"))'
                   '(allow network-bind network-inbound (local ip "localhost:*"))')
        provider = {'name': PROVIDER_NAME, 'base_url': self.gateway.address+'/v1',
                    'wire_api': 'responses', 'requires_openai_auth': True, 'supports_websockets': False,
                    'env_http_headers': {MODEL_HEADER: MODEL_TOKEN_ENV}}
        # JSON strings/inline tables are valid for these TOML scalar overrides.
        inline = '{ '+', '.join(json.dumps(k)+' = '+self._toml(v) for k,v in provider.items())+' }'
        argv = ['/usr/bin/sandbox-exec', '-p', profile, executable, 'app-server',
                '-c', 'model_provider='+json.dumps(PROVIDER_NAME),
                '-c', 'model_providers.'+PROVIDER_NAME+'='+inline,
                '-c', 'model_reasoning_effort='+json.dumps(self.effort)]
        return argv

    @staticmethod
    def _toml(value):
        if isinstance(value, dict):
            return '{ '+', '.join(json.dumps(k)+' = '+json.dumps(v) for k,v in value.items())+' }'
        return json.dumps(value)

    def _send(self, message):
        with self._lock:
            if self._process is None or self._process.poll() is not None:
                raise NativeProtocolError()
            self._process.stdin.write((json.dumps(message)+'\n').encode())
            self._process.stdin.flush()

    def cancel(self):
        self._cancel.set()
        # Close model/effect admission before interrupting or killing the SDK.
        self.gateway.stop_admission()
        if self.gateway.journal.turn_id:
            try:
                self._send({'id':'interrupt','method':'turn/interrupt','params':{
                    'threadId':self.gateway.journal.thread_id,'turnId':self.gateway.journal.turn_id}})
            except (OSError, NativeProtocolError):
                pass
        self.gateway.close()

    def _tool(self, message):
        try:
            answer = self.gateway.invoke(message['params'])
            self._send({'id':message['id'],'result':answer})
        except Exception:
            self.gateway.failed = True
            try:
                self._send({'id':message['id'],'error':{'code':-32603,'message':'Assistant execution unavailable'}})
            except (OSError, NativeProtocolError):
                pass

    def run(self, executable, text, *, on_event=lambda event: None, env=None):
        if text != self.gateway.journal.user or self._process is not None or self._closed:
            raise NativeHistoryUnavailable()
        child_env = procs.clean_env(os.environ if env is None else env)
        child_env.update({MODEL_TOKEN_ENV:self.gateway._token,
                          **self.auth_proxy.environment(self.gateway.address),
                          # The native HTTP client matches a hostname here, not
                          # host:port. OS confinement still admits only the two
                          # owned listener ports; no other origin is bypassed.
                          'NO_PROXY':'127.0.0.1', 'no_proxy':'127.0.0.1'})
        # No credential value is read, interpreted, copied out, or retained.
        try:
            process = subprocess.Popen(self.command(executable), cwd=self.context.checkout, env=child_env,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
        except BaseException:
            self.close()
            raise
        self._process = process
        selector = selectors.DefaultSelector(); selector.register(process.stdout,selectors.EVENT_READ)
        buffer = b''
        final = Final(False, 'runtime_failed')
        phase, streamed = 'initialize', set()
        setup_deadline = time.monotonic()+60
        definitions = [invoke.loader_definition(), *generate.tools_document()['tools']]
        tools = [{'name':d['name'],'description':d['description'],'inputSchema':d['input_schema']} for d in definitions]
        try:
            self._send({'id':'initialize','method':'initialize','params':{
                'clientInfo':{'name':'personal-assistant-native','version':'1'},'capabilities':{'experimentalApi':True}}})
            while not self._cancel.is_set():
                if phase != 'turn' and time.monotonic() >= setup_deadline:
                    break
                if not selector.select(0.05):
                    if process.poll() is not None:
                        break
                    continue
                chunk = os.read(process.stdout.fileno(),65536)
                if not chunk:
                    break
                buffer += chunk
                ended = False
                while b'\n' in buffer:
                    line,buffer = buffer.split(b'\n',1)
                    if not line:
                        continue
                    message = json.loads(line)
                    method,identity = message.get('method'),message.get('id')
                    if identity == 'initialize':
                        if phase != 'initialize':
                            raise NativeProtocolError()
                        if 'error' in message:
                            final = Final(False,_failure(json.dumps(message['error']))); ended = True; break
                        self._send({'method':'initialized'})
                        self._send({'id':'thread','method':'thread/start','params':{
                            'model':self.model,'modelProvider':PROVIDER_NAME,'cwd':str(self.context.checkout),
                            'approvalPolicy':'never','sandbox':'read-only','dynamicTools':tools}})
                        phase = 'thread'
                    elif identity == 'thread':
                        if phase != 'thread':
                            raise NativeProtocolError()
                        if 'error' in message:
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
                            final = Final(False,_failure(json.dumps(message['error']))); ended = True; break
                        self.gateway.journal.bind_turn(self.gateway.journal.thread_id,message['result']['turn']['id'])
                        on_event(Native({'thread_id':self.gateway.journal.thread_id},input_accepted=True))
                    elif method == 'turn/started':
                        self.gateway.journal.bind_turn(message['params']['threadId'],message['params']['turn']['id'])
                    elif method == 'item/tool/call':
                        worker = threading.Thread(target=self._tool,args=(copy.deepcopy(message),),daemon=True)
                        self._workers.append(worker); worker.start()
                    elif method == 'item/agentMessage/delta':
                        params = message['params']
                        if params['threadId'] != self.gateway.journal.thread_id or params['turnId'] != self.gateway.journal.turn_id:
                            raise NativeProtocolError()
                        streamed.add(params['itemId']); on_event(Text(params['delta']))
                    elif method == 'item/completed' and message['params']['item'].get('type') == 'agentMessage':
                        params = message['params']
                        if params['threadId'] != self.gateway.journal.thread_id or params['turnId'] != self.gateway.journal.turn_id:
                            raise NativeProtocolError()
                        item = params['item']
                        on_event(Text(('' if item['id'] in streamed else item['text'])+'\n\n'))
                    elif method == 'turn/completed':
                        params = message['params']
                        if params['threadId'] != self.gateway.journal.thread_id or params['turn']['id'] != self.gateway.journal.turn_id:
                            raise NativeProtocolError()
                        if params['turn']['status'] == 'completed' and not self.gateway.failed:
                            final = Final(True)
                        else:
                            final = Final(False,self.gateway.failure_code or _failure(json.dumps(params['turn'].get('error'))))
                        ended = True; break
                    elif identity is not None and method is not None:
                        # No approval, command or other native server request can
                        # enter an execution path outside the typed registry call.
                        raise NativeProtocolError()
                if ended:
                    break
        except (OSError, ValueError, KeyError, NativeProtocolError):
            final = Final(False,self.gateway.failure_code or 'runtime_failed')
        finally:
            selector.close()
            if not final.ok and self.gateway.failure_code:
                final = Final(False,self.gateway.failure_code)
            if self._cancel.is_set():
                final = Final(False,'runtime_failed')
            try:
                self.close()
            except Exception:
                final = Final(False,'runtime_failed')
        return final

    def close(self):
        with self._lock:
            if self._closed:
                return
            self._closed = True
            process = self._process
        try:
            self.gateway.close()
        finally:
            try:
                if process is not None:
                    procs.terminate(process)
                    process.wait(timeout=3)
                    for stream in (process.stdin,process.stdout):
                        stream.close()
                for worker in self._workers:
                    worker.join(timeout=5)
                if any(worker.is_alive() for worker in self._workers):
                    raise RuntimeError('Native invocation drain unavailable')
            finally:
                self.auth_proxy.close()
