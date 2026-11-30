"""Read-only TLS certificate check of the HTTPS endpoint the Tailnet preview serves."""

import argparse
import json
import socket
import ssl
import sys
import time
from urllib.parse import urlsplit

DAY = 86400
# Tailscale certificates are Let's Encrypt certificates with 90 days of validity and
# tailscaled renews them roughly 30 days before expiry. Fewer than 14 days left means
# the renewal has failed for over two weeks; fewer than 5 days leaves no weekend margin.
WARN_DAYS, CRIT_DAYS = 14.0, 5.0
RANK = {"ok": 0, "warn": 1, "unknown": 2, "crit": 3}
EXIT = {"ok": 0, "warn": 1, "crit": 2, "unknown": 3}
ACTION = {
    "ok": "Keine Maßnahme nötig.",
    "warn": "Erneuerung prüfen: tailscale status, journalctl -u tailscaled, tailscale serve status; danach erneut ausführen.",
    "crit": "Sofort handeln: Zertifikat ist abgelaufen, ungültig oder passt nicht zum Hostnamen (tailscale cert, HTTPS in der Admin-Konsole, tailscale serve status).",
    "unknown": "Endpunkt nicht erreichbar: lexnav-preview.service, tailscaled und /health prüfen, danach erneut ausführen.",
}


def inspect(url, cafile=None, now=None, timeout=10.0):
    """Handshake with full chain and hostname verification; return the measurement."""
    parts = urlsplit(url)
    host, port = parts.hostname, parts.port or 443
    if parts.scheme != "https" or not host:
        return {"state": "unknown", "reason": "not an https URL"}
    context = ssl.create_default_context(cafile=cafile)
    try:
        with socket.create_connection((host, port), timeout=timeout) as conn:
            with context.wrap_socket(conn, server_hostname=host) as tls:
                cert = tls.getpeercert()
    except ssl.SSLCertVerificationError as error:
        return {"state": "crit", "host": host, "reason": f"verification failed: {error.verify_message}"}
    except ssl.SSLError as error:
        return {"state": "crit", "host": host, "reason": f"TLS error: {error.reason or type(error).__name__}"}
    except OSError as error:
        return {"state": "unknown", "host": host, "reason": type(error).__name__}
    days = (ssl.cert_time_to_seconds(cert["notAfter"]) - (time.time() if now is None else now)) / DAY
    state = "ok"
    if days < WARN_DAYS:
        state = "warn"
    if days < CRIT_DAYS:
        state = "crit"
    return {"state": state, "host": host, "days_left": round(days, 1), "not_after": cert["notAfter"]}


def render(result):
    state = result["state"]
    if "days_left" in result:
        detail = f"{result['host']} expires {result['not_after']} ({result['days_left']} days left)"
    else:
        detail = f"{result.get('host', '-')}: {result['reason']}"
    return f"cert {state.upper()}: {detail}. {ACTION[state]}"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="https://preview.example.ts.net:8443")
    parser.add_argument("--cafile", help="extra trust anchor for isolated tests")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    result = inspect(args.url, args.cafile)
    if args.json:
        print(json.dumps({**result, "action": ACTION[result["state"]]}))
    else:
        print(render(result))
    return EXIT[result["state"]]


if __name__ == "__main__":
    sys.exit(main())
