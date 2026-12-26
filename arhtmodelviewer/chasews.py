"""Same-origin WebSocket transport for small, authenticated position messages."""
import base64
import hashlib
import json
import struct
import time
from urllib.parse import urlsplit
from .chaseperf import players, stats, weather

def _send(h, op, data):
    n = len(data)
    size = bytes([n]) if n < 126 else (struct.pack('!BH',126,n) if n < 65536 else struct.pack('!BQ',127,n))
    h.wfile.write(bytes([128 | op]) + size + data)

def _receive(h):
    data = bytearray()
    read = h.rfile.read
    while True:
        first, second = struct.unpack('!BB', read(2))
        op = first & 15
        n = second & 127
        if first & 112 or not second & 128 or (op >= 8 and (n > 125 or first < 128)):
            raise ValueError()
        if n == 126:
            n, = struct.unpack('!H', read(2))
        elif n == 127:
            n, = struct.unpack('!Q', read(8))
        if n > 16384 or (op < 8 and n + len(data) > 16384):
            raise ValueError()
        mask = read(4)
        raw = read(n)
        if len(mask)!=4 or len(raw)!=n:
            raise EOFError()
        payload = bytes(v ^ mask[i%4] for i,v in enumerate(raw))
        if op == 8:
            return None
        if op == 9:
            _send(h,10,payload)
            continue
        if op == 10:
            continue
        if op != (0 if data else 1):
            raise ValueError()
        data.extend(payload)
        if first & 128:
            return json.loads(data.decode('utf8'))

def serve(h):
    headers = h.headers
    origin = urlsplit(headers.get('Origin',''))
    key = headers.get('Sec-WebSocket-Key','')
    try:
        valid = len(base64.b64decode(key,validate=True)) == 16
    except ValueError:
        valid = False
    if (not valid or origin.scheme not in ('http','https') or
        origin.netloc.lower() != headers.get('Host','').lower() or
        headers.get('Upgrade','').lower() != 'websocket' or
        'upgrade' not in headers.get('Connection','').lower() or
        headers.get('Sec-WebSocket-Version') != '13'):
        return h._error(400,'WebSocket handshake required')
    local = h._is_local()
    if not local and not players.call('enabled'):
        return h._error(403,'Hosting disabled')
    value = hashlib.sha1((key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode('ascii'),usedforsecurity=False)
    h.send_response(101)
    h.send_header('Upgrade','websocket')
    h.send_header('Connection','Upgrade')
    h.send_header('Sec-WebSocket-Accept',base64.b64encode(value.digest()).decode())
    h.end_headers()
    h.close_connection = True
    h.connection.settimeout(8)
    token = None
    last = -1
    code = 1000
    try:
        while True:
            msg = _receive(h)
            if msg is None:
                break
            if not isinstance(msg,dict):
                raise ValueError()
            if token is None:
                token = msg.get('token')
                if not isinstance(token,str) or not token or (not local and not players.call('allowed','/api/c/sync','POST',token)):
                    raise PermissionError()
                h.connection.settimeout(45)
            seq = msg['seq']
            if type(seq) is not int or seq <= last:
                continue
            last = seq
            start = time.perf_counter()
            result = players.call('sync',token,msg)
            if not local and msg.get('sky_load') in (1,2):
                weather.slow(token,int(msg['sky_load']))
            ms = (time.perf_counter()-start)*1000
            with stats.lock:
                stats.sync += (ms-stats.sync)*.2
            result.update(seq=seq,sync_ms=round(ms,1))
            _send(h,1,json.dumps(result,separators=(',',':'),allow_nan=False).encode())
    except PermissionError:
        code = 1008
    except (ValueError,KeyError,TypeError,struct.error,RecursionError):
        code = 1002
    except (EOFError,OSError):
        return
    try:
        _send(h,8,struct.pack('!H',code))
    except OSError:
        pass
