# LexNav web server (plan W.3). Build: docker build -t lexnav-web .
# Configuration only through environment variables (see ris_core/web.py, Config.from_env).
FROM python:3.12-slim AS build
COPY --from=ghcr.io/astral-sh/uv:0.5 /uv /usr/local/bin/uv
WORKDIR /src
COPY pyproject.toml uv.lock ./
COPY packages/ris_core/pyproject.toml packages/ris_core/pyproject.toml
COPY packages/ris_core/src packages/ris_core/src
COPY README.md LICENSE ./
RUN uv venv /opt/venv && VIRTUAL_ENV=/opt/venv uv pip install --no-cache "./packages/ris_core[web]"

FROM python:3.12-slim
RUN useradd --system --uid 10001 --home-dir /data lexnav && mkdir /data && chown lexnav /data
COPY --from=build /opt/venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    LEXNAV_DATA_DIR=/data \
    LEXNAV_WEB_DIR=/srv/web \
    LEXNAV_PORT=8080
# the static web build (W.2) is mounted or copied to /srv/web
USER lexnav
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request,os;urllib.request.urlopen('http://127.0.0.1:%s/health'%os.environ.get('LEXNAV_PORT','8080'))"
CMD ["python", "-m", "ris_core.web"]
