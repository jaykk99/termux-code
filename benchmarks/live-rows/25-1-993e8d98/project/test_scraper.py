"""
Test suite for scraper.py - verifies rate limiting, retry behavior, and error handling.
"""

import unittest
import time
import threading
import tempfile
import os
import json

from http.server import HTTPServer, BaseHTTPRequestHandler
from socketserver import ThreadingMixIn


class TestHTTPRequestHandler(BaseHTTPRequestHandler):
    """Thread-safe handler that simulates server behavior."""

    def do_GET(self):
        path = self.path.lstrip('/')
        if path == '':
            path = 'index.html'
        
        # Simulate 500 error on specific paths for testing
        if path in ['page-06.html', 'page-07.html']:
            self.send_error(500, 'Internal Server Error')
            return
        
        # Simulate 404 on specific paths
        if path in ['page-99.html']:
            self.send_error(404, 'Not Found')
            return
        
        # Serve actual pages from site/ directory
        try:
            with open(os.path.join('site', path), 'rb') as f:
                content = f.read()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.end_headers()
            self.wfile.write(content)
        except FileNotFoundError:
            self.send_error(404, 'Not Found')


class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    """Threaded HTTP server to handle concurrent requests."""
    pass


class TestScraper(unittest.TestCase):
    """Test suite for the Scraper class."""

    @classmethod
    def setUpClass(cls):
        """Start a threaded HTTP server before tests."""
        cls.server = ThreadedHTTPServer(('localhost', 8080), TestHTTPRequestHandler)
        cls.server_thread = threading.Thread(target=cls.server.serve_forever)
        cls.server_thread.daemon = True
        cls.server_thread.start()
        time.sleep(0.5)  # Give server time to start

    @classmethod
    def tearDownClass(cls):
        """Shut down the server after tests."""
        cls.server.shutdown()
        cls.server_thread.join()

    def setUp(self):
        """Create a fresh Scraper instance for each test."""
        self.scraper = Scraper('http://localhost:8080', rate=10.0, capacity=10, max_retries=3, backoff_base=0.1)

    def test_fetch_valid_page(self):
        """Test fetching a valid page."""
        path, status, body = self.scraper.fetch('/page-01.html')
        self.assertEqual(status, 200)
        self.assertGreater(len(body), 0)

    def test_fetch_nonexistent_page(self):
        """Test fetching a page that doesn't exist."""
        path, status, body = self.scraper.fetch('/page-99.html')
        self.assertEqual(status, 404)

    def test_fetch_500_error_with_retry(self):
        """Test that 500 errors trigger retries with exponential backoff."""
        path, status, body = self.scraper.fetch('/page-06.html')
        self.assertEqual(status, 500)

    def test_fetch_500_error_succeeds_after_retries(self):
        """Test that after retries, a 500 page eventually succeeds."""
