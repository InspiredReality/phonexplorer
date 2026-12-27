"""
Shared async HTTP client (httpx).

Import `client` anywhere in the app. It is created once at startup and
closed at shutdown via the FastAPI lifespan, so connections are reused
across requests (connection pooling).
"""
import httpx

client = httpx.AsyncClient(
    timeout=httpx.Timeout(10.0, connect=5.0),
    follow_redirects=True,
    # ESPN can reject the default "python-httpx/x.y" User-Agent from hosted
    # (datacenter) IPs; a normal browser-style UA avoids that.
    headers={
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        ),
        "Accept": "application/json",
    },
)
