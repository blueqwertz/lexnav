"""Vercel entry point for the web app behind the App-Login gate (LEXNAV_APP_LOGIN, LEXNAV_APP_USERS,
LEXNAV_SESSION_SECRET). Other settings come from the environment as in ``Config.from_env``."""

import dataclasses
from pathlib import Path
from tempfile import gettempdir

from ris_core.web import Config, create_app

# The only disk-backed state is the disposable cache of public source responses.
app = create_app(dataclasses.replace(
    Config.from_env(),
    data_dir=Path(gettempdir()) / "lexnav-demo",
    proxy_hops=1,
    app_login=True,
))
