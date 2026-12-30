"""
Rate-limited web scraper with token bucket and exponential-backoff retry.
"""
import time
import urllib.request
import urllib.error
import threading


class TokenBucket:
    """Thread-safe token bucket rate limiter."""

    def __init__(self, rate: float, capacity: int):
        self.rate = rate          # tokens per second
        self.capacity = capacity  # max burst
        self.tokens = float(capacity)
        self.last = time.monotonic()
        self.lock = threading.Lock()

    def _refill(self):
        now = time.monotonic()
        elapsed = now - self.last
        self.tokens = min(self.capacity, self.tokens + elapsed * self.rate)
        self.last = now
        return self.tokens

    def is_empty(self):
        """True when fewer than one token is available right now."""
        with self.lock:
            return self._refill() < 1.0

    def consume(self, n: int = 1):
        """Block until n tokens are available, then consume them."""
        with self.lock:
            while True:
                if self._refill() >= n:
                    self.tokens -= n
                    return
                wait = (n - self.tokens) / self.rate
                time.sleep(wait)


class Scraper:
    """Fetches pages with rate limiting and exponential-backoff retry."""

    def __init__(self, base_url: str, rate: float = 5.0, capacity: int = 5,
                 max_retries: int = 3, backoff_base: float = 0.5):
        self.base_url = base_url.rstrip('/')
        self.bucket = TokenBucket(rate, capacity)
        self.max_retries = max_retries
        self.backoff_base = backoff_base
        self.results = {}   # path -> status
        self.errors = []

    def fetch(self, path: str) -> tuple:
        """
        Fetch a single path. Returns (path, status_code, body_bytes).
        Retries on 5xx with exponential backoff.
        """
        url = f"{self.base_url}/{path.lstrip('/')}"
        for attempt in range(1, self.max_retries + 1):
            self.bucket.consume(1)
            try:
                req = urllib.request.Request(url)
                with urllib.request.urlopen(req, timeout=10) as resp:
                    body = resp.read()
                    return (path, resp.status, body)
            except urllib.error.HTTPError as e:
                if e.code >= 500 and attempt < self.max_retries:
                    wait = self.backoff_base * (2 ** (attempt - 1))
                    time.sleep(wait)
                    continue
                return (path, e.code, b'')
            except Exception as e:
                if attempt < self.max_retries:
                    wait = self.backoff_base * (2 ** (attempt - 1))
                    time.sleep(wait)
                    continue
                return (path, 0, str(e).encode())
        return (path, 0, b'')

    def run(self, paths: list):
        """Fetch all paths sequentially (rate-limited)."""
        for p in paths:
            path, status, body = self.fetch(p)
            self.results[path] = status
            if status >= 400 or status == 0:
                self.errors.append((path, status))
        return self.results


if __name__ == '__main__':
    import sys
    base = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8080'
    paths = sys.argv[2:] or ['/', '/index.html']
    s = Scraper(base, rate=5.0, capacity=5)
    results = s.run(paths)
    for p, st in results.items():
        print(f"{st} {p}")
    if s.errors:
        print(f"\nErrors: {s.errors}")
