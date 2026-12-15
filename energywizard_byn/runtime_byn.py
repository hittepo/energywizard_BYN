"""Local-only process launcher for the Supervisor app, never installed globally."""
import os
import json
import re
import runpy
import sys
from urllib.parse import urlsplit


def network_policy(event, args):
    # Only the internal HA proxy, sibling processes and PostgreSQL are needed.
    if event == "socket.getaddrinfo":
        host, port = args[:2]
        if host is None:
            return
    elif event in ("socket.connect", "socket.sendto"):
        address = args[1]
        if not isinstance(address, tuple):  # local Unix sockets
            return
        host, port = address[:2]
    elif event in ("socket.gethostbyname", "socket.gethostbyaddr"):
        host, port = args[0], None
    else:
        return
    if isinstance(host, bytes):
        host = host.decode("ascii")
    if host in ("127.0.0.1", "localhost", "::1", "0.0.0.0"):
        return
    if host in ("supervisor", "172.30.32.2") and port in (80, "80", None):
        return
    raise PermissionError("BYN tillåter bara lokala anslutningar till Home Assistant")


def allowed_http(method, url):
    target = urlsplit(url)
    if target.scheme != "http":
        return False
    if target.netloc == "127.0.0.1:8502":
        return True
    if target.netloc != "supervisor":
        return False
    if method == "GET":
        return target.path.startswith("/core/api/")
    return method == "POST" and bool(re.fullmatch(
        r"/core/api/states/(?:binary_)?sensor\.byn_[a-z0-9_]+", target.path))


def discovery_read(service, request):
    """Allow only EnergyWizard's fixed, read-only HA discovery template and its pages."""
    if (service != "webdashboard" or request.method != "POST"
            or request.url != "http://supervisor/core/api/template"):
        return False
    import discovery
    try:
        body = json.loads(request.body)
        if not isinstance(body, dict) or set(body) != {"template"}:
            return False
        template = body["template"]
        if template == discovery._TEMPLATE:
            return True
        match = re.search(r"\{% for s in \(states \| list\)\[(\d{1,8}):(\d{1,8})\] %\}", template)
        if not match or int(match[2]) - int(match[1]) != 150:
            return False
        return template == discovery._TEMPLATE.replace("{% for s in states %}", match[0])
    except (TypeError, ValueError):
        return False


def launch(service):
    if service not in ("smartbox", "webdashboard", "ewapp"):
        raise ValueError(service)
    if not os.environ.get("SUPERVISOR_TOKEN"):
        raise RuntimeError("Ingen Supervisor-anslutning")
    os.environ.update(EW_LOCAL_ONLY="1", EW_BYN_ADDON="1", EW_PLANNER_MODE="local",
                      SHADOW_MODE="true", NO_PROXY="*", no_proxy="*")
    os.chdir("/" + service)
    sys.path.insert(0, os.getcwd())
    sys.addaudithook(network_policy)
    import requests
    send = requests.Session.send

    def send_local(session, request, **kwargs):
        if not allowed_http(request.method, request.url) and not discovery_read(service, request):
            if service != "smartbox":
                raise requests.ConnectionError("Tjänsten är avstängd i BYN")
            import byn_control
            if not byn_control.permits(request):
                raise requests.ConnectionError("BYN tillåter bara bekräftad F730-styrning")
        return send(session, request, **kwargs)

    requests.Session.send = send_local
    if service == "smartbox":
        runpy.run_path("/smartbox/main.py", run_name="__main__")
    else:
        import uvicorn
        web = service == "webdashboard"
        uvicorn.run("app:app", host="0.0.0.0" if web else "127.0.0.1",
                    port=8503 if web else 8502, proxy_headers=False, access_log=False)


if __name__ == "__main__":
    launch(sys.argv[1])
