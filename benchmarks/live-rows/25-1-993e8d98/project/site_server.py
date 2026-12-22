#!/usr/bin/env python3
"""Fixture site: 10 pages over http.server, two pages fail their first hit with 500."""
import argparse
import http.server
import os
import threading
import time

LOG = None
ATTEMPTS = {}
LOCK = threading.Lock()


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        page = self.path.split('?')[0].lstrip('/') or 'index.html'
        with LOCK:
            n = ATTEMPTS.get(page, 0) + 1
            ATTEMPTS[page] = n
            if LOG:
                with open(LOG, 'a') as f:
                    f.write(f"{time.time():.4f} {page} {n}\n")
        if page in ('page-03.html', 'page-07.html') and n == 1:
            self.send_error(500, 'transient fixture failure')
            return
        super().do_GET()

    def log_message(self, *args):
        pass


def main():
    global LOG
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, required=True)
    ap.add_argument('--directory', default='site')
    ap.add_argument('--log', required=True)
    a = ap.parse_args()
    LOG = a.log
    handler = lambda *args, **kw: Handler(*args, directory=a.directory, **kw)
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', a.port), handler)
    srv.serve_forever()


if __name__ == '__main__':
    main()
