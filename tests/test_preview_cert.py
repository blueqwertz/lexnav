import datetime
import importlib.util
import ipaddress
import json
import ssl
import threading
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "preview-cert.py"
spec = importlib.util.spec_from_file_location("preview_cert", SCRIPT)
cert_check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cert_check)


def make_pki(tmp_path, *, days=60, names=("localhost",)):
    now = datetime.datetime.now(datetime.timezone.utc)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Test CA")])
    ca = (x509.CertificateBuilder().subject_name(ca_name).issuer_name(ca_name)
          .public_key(ca_key.public_key()).serial_number(1)
          .not_valid_before(now - datetime.timedelta(days=1))
          .not_valid_after(now + datetime.timedelta(days=365))
          .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
          .sign(ca_key, hashes.SHA256()))
    key = ec.generate_private_key(ec.SECP256R1())
    sans = [x509.DNSName(n) for n in names] + [x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
    leaf = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, names[0])]))
            .issuer_name(ca_name).public_key(key.public_key()).serial_number(2)
            .not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=days))
            .add_extension(x509.SubjectAlternativeName(sans), critical=False)
            .sign(ca_key, hashes.SHA256()))
    cafile, certfile, keyfile = (tmp_path / n for n in ("ca.pem", "leaf.pem", "leaf.key"))
    cafile.write_bytes(ca.public_bytes(serialization.Encoding.PEM))
    certfile.write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
    keyfile.write_bytes(key.private_bytes(serialization.Encoding.PEM,
                                          serialization.PrivateFormat.PKCS8,
                                          serialization.NoEncryption()))
    return cafile, certfile, keyfile


@pytest.fixture
def serve(tmp_path):
    import socket
    servers = []

    def start(**pki):
        cafile, certfile, keyfile = make_pki(tmp_path, **pki)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(certfile, keyfile)
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        servers.append(sock)

        def loop():
            while True:
                try:
                    conn, _ = sock.accept()
                except OSError:
                    return
                try:
                    context.wrap_socket(conn, server_side=True).close()
                except OSError:
                    conn.close()

        threading.Thread(target=loop, daemon=True).start()
        return cafile, sock.getsockname()[1]

    yield start
    for sock in servers:
        sock.close()


def run(capsys, cafile, port, host="localhost"):
    code = cert_check.main(["--url", f"https://{host}:{port}", "--cafile", str(cafile), "--json"])
    return code, json.loads(capsys.readouterr().out)


def test_valid_certificate_is_ok(serve, capsys):
    cafile, port = serve(days=60)
    code, out = run(capsys, cafile, port)
    assert (code, out["state"]) == (0, "ok") and 58 < out["days_left"] < 61


def test_approaching_expiry_warns_then_goes_critical(serve, capsys):
    cafile, port = serve(days=10)
    code, out = run(capsys, cafile, port)
    assert (code, out["state"]) == (1, "warn") and "Erneuerung" in out["action"]
    cafile, port = serve(days=3)
    code, out = run(capsys, cafile, port)
    assert (code, out["state"]) == (2, "crit")


def test_hostname_mismatch_is_critical(serve, capsys):
    cafile, port = serve(days=60, names=("other.example",))
    code, out = run(capsys, cafile, port)
    assert code == 2 and out["state"] == "crit" and "verification failed" in out["reason"]


def test_untrusted_chain_is_critical(serve, tmp_path, capsys):
    _, port = serve(days=60)
    other = tmp_path / "other"
    other.mkdir()
    cafile, _, _ = make_pki(other)
    code, out = run(capsys, cafile, port)
    assert code == 2 and out["state"] == "crit"


def test_expired_certificate_is_critical(serve, capsys):
    cafile, port = serve(days=-1)
    code, out = run(capsys, cafile, port)
    assert code == 2 and out["state"] == "crit"


def test_unreachable_endpoint_is_unknown_not_ok(capsys):
    import socket
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    code = cert_check.main(["--url", f"https://localhost:{port}"])
    text = capsys.readouterr().out
    assert code == 3 and "UNKNOWN" in text and "ConnectionRefusedError" in text


def test_non_https_url_is_rejected(capsys):
    assert cert_check.main(["--url", "http://localhost:80"]) == 3
