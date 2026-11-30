"""Resolve the web source allowlist and verify the Tailnet preview."""

import argparse
import asyncio
import ipaddress
import json
import socket
import ssl

import websockets

from ris_core.web import SOURCE_HOSTS


def source_addresses():
    addresses = set()
    for host in sorted(SOURCE_HOSTS):
        resolved = {
            ipaddress.ip_address(result[4][0])
            for result in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        }
        if not resolved or any(not address.is_global for address in resolved):
            raise ValueError(f"{host}: expected public source addresses")
        addresses.update(resolved)
    return sorted(map(str, addresses))


def probe_tls():
    context = ssl.create_default_context()
    for host in sorted(SOURCE_HOSTS):
        with socket.create_connection((host, 443), timeout=5) as conn:
            with context.wrap_socket(conn, server_hostname=host):
                print(f"{host}: TLS OK", flush=True)


async def probe_rpc(origin):
    queries = (
        ("RIS", "§ 16 ABGB"),
        ("Findok", "findok umsatzsteuer"),
        ("EUR-Lex", "eur-lex datenschutz"),
        ("Parlament", "rv 1 xxvii"),
    )
    async with websockets.connect(origin.replace("https://", "wss://", 1) + "/rpc",
                                  origin=origin) as ws:
        for request_id, (source, query) in enumerate(queries):
            await ws.send(json.dumps({
                "id": request_id, "op": "search", "data": {"text": query, "ai": False},
            }))
            async with asyncio.timeout(45):
                async for raw in ws:
                    reply = json.loads(raw)
                    if reply.get("id") != request_id or not {"result", "error"} & reply.keys():
                        continue
                    result = reply.get("result", {})
                    count = len(result.get("hits", [])) or int(bool(result.get("open_hit")))
                    if not result.get("ok") or not count:
                        raise RuntimeError(f"{source}: search returned no usable result")
                    print(f"{source}: {count} result(s)", flush=True)
                    break
                else:
                    raise RuntimeError(f"{source}: WebSocket closed before search result")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("addresses")
    commands.add_parser("tls")
    commands.add_parser("rpc").add_argument("origin")
    args = parser.parse_args()
    if args.command == "addresses":
        print(" ".join(source_addresses()))
    elif args.command == "tls":
        probe_tls()
    else:
        asyncio.run(probe_rpc(args.origin))
