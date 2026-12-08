"""Production entry point. Run with: waitress-serve --listen=0.0.0.0:5000 wsgi:app"""

from app import app

__all__ = ["app"]
