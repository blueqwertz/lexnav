# Build the shared browser renderer and the Python core into one deployable image.
FROM node:24-bookworm-slim AS renderer
WORKDIR /src/apps/desktop
RUN npm install --global pnpm@11.25.0
COPY apps/desktop/package.json apps/desktop/pnpm-lock.yaml apps/desktop/pnpm-workspace.yaml ./
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile --ignore-scripts
COPY apps/desktop/ ./
COPY docs/legal/ /src/docs/legal/
COPY docs/marketing/assets/web/ /src/docs/marketing/assets/web/
RUN pnpm exec vite build --config vite.web.config.ts

FROM python:3.12-slim AS build
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
WORKDIR /src
COPY pyproject.toml uv.lock README.md LICENSE ./
COPY packages/ris_core/ packages/ris_core/
RUN UV_PROJECT_ENVIRONMENT=/opt/venv uv sync --locked --no-dev --extra web --no-editable
COPY scripts/third_party_notices.py scripts/
COPY --from=renderer /src/apps/desktop/dist/web/ /srv/web/
RUN --mount=from=renderer,source=/src/apps/desktop,target=/src/apps/desktop \
    /opt/venv/bin/python scripts/third_party_notices.py --web --out /srv/web/drittlizenzen

FROM python:3.12-slim
RUN useradd --system --uid 10001 --home-dir /data lexnav && mkdir /data && chown lexnav /data
COPY --from=build /opt/venv /opt/venv
COPY --from=build /srv/web /srv/web
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    LEXNAV_DATA_DIR=/data \
    LEXNAV_WEB_DIR=/srv/web \
    LEXNAV_PORT=8080
USER lexnav
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health', timeout=2)"
CMD ["python", "-m", "ris_core.web"]
