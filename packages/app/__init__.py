"""The browser app: the files a browser loads to use the agent service.

This package holds only what runs in the browser. ``web/`` is one flat folder:
the page, its script and stylesheet, and the Markdown parser they load with its
licence. Nothing here imports the agent service or knows how it works; the
service serves these files by name and owns every route, check and saved record.

``WEB_DIR`` is where the files are, found from this module's own location, so it
is right wherever the repository checkout lies.
"""
from pathlib import Path

WEB_DIR = Path(__file__).resolve().parent / "web"
