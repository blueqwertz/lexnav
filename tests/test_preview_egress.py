import runpy
import socket
from pathlib import Path

import pytest

from ris_core.web import SOURCE_HOSTS

source_addresses = runpy.run_path(
    str(Path(__file__).resolve().parents[1] / "scripts" / "preview-egress.py")
)["source_addresses"]


def test_address_resolution_includes_all_source_hosts_and_both_ip_families(monkeypatch):
    hosts = set()

    def resolve(host, port, *, type):
        hosts.add(host)
        assert port == 443 and type == socket.SOCK_STREAM
        return [
            (socket.AF_INET, type, 0, "", ("93.184.215.14", port)),
            (socket.AF_INET6, type, 0, "", ("2606:4700::1", port, 0, 0)),
        ]

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    assert source_addresses() == ["2606:4700::1", "93.184.215.14"]
    assert hosts == SOURCE_HOSTS


def test_address_resolution_rejects_private_destinations(monkeypatch):
    def resolve(host, port, *, type):
        return [(socket.AF_INET, type, 0, "", ("192.168.1.1", port))]

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    with pytest.raises(ValueError, match="expected public source addresses"):
        source_addresses()
