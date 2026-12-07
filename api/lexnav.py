"""Vercel entry point for the public guest demo."""

from pathlib import Path
from tempfile import gettempdir

from ris_core.web import Config, create_app

# The only disk-backed state is the disposable cache of public source responses.
app = create_app(Config(data_dir=Path(gettempdir()) / "lexnav-demo", proxy_hops=1))
