"""Serve the built app with controlled upstream responses for the browser outage test."""

import json
import socket
import sys
from pathlib import Path

import httpx
import uvicorn

from ris_core.web import Config, create_app

FIXTURES = Path(__file__).parent / "fixtures"
WEB = FIXTURES.parents[1] / "apps" / "desktop" / "dist" / "web"


def upstream(findok_down: Path):
    dsgvo = (FIXTURES / "eu" / "32016R0679.html").read_bytes()

    def reply(request: httpx.Request) -> httpx.Response:
        url = request.url
        if url.host == "findok.bmf.gv.at" and url.path == "/findok/api/dokumente":
            if findok_down.exists():
                return httpx.Response(502)
            result = {"dokumentId": "findok-fixture", "title": "Findok-Testtreffer"}
            event = {"registerName": "BFG", "pageResults": {"totalSize": 1, "searchResults": [result]}}
            return httpx.Response(200, text=f"data: {json.dumps(event)}\n\n")
        if url.host == "publications.europa.eu" and url.path == "/webapi/rdf/sparql":
            rows = [{"celex": {"value": "32016R0679"}, "t": {"value": "Datenschutz-Grundverordnung"}}]
            if "SELECT ?celex ?w" not in url.params["query"]:
                rows = []
            return httpx.Response(200, json={"results": {"bindings": rows}})
        if url.host == "publications.europa.eu":
            if url.path == "/resource/celex/32016R0679":
                return httpx.Response(303, headers={
                    "Location": "http://publications.europa.eu/resource/cellar/dsgvo-fixture/DOC_1"})
            if url.path == "/resource/cellar/dsgvo-fixture/DOC_1":
                return httpx.Response(200, content=dsgvo, headers={"Content-Type": "text/html; charset=utf-8"})
        raise AssertionError(f"Unerwartete Testanfrage an {url.host}{url.path}")

    return httpx.MockTransport(reply)


if __name__ == "__main__":
    data = Path(sys.argv[1])
    if not (WEB / "index.html").is_file():
        sys.exit("Web-Build fehlt. Zuerst pnpm build:web ausführen.")
    app = create_app(Config(data_dir=data, web_dir=WEB), inner_transport=upstream(data / "findok-down"))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        print(f"http://127.0.0.1:{listener.getsockname()[1]}", flush=True)
        server = uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="warning"))
        server.run(sockets=[listener])
