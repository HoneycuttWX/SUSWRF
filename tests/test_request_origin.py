"""Another website open in this PC's browser may not send the viewer commands (server.Handler.do_POST)."""
import http.client
import json
import threading
import unittest

from arhtmodelviewer import server


class RequestOrigin(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = server._Server(("127.0.0.1", 0), server.Handler)
        cls.port = cls.srv.server_port
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def post(self, origin=None, host=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        headers = {"Content-Type": "text/plain", "Host": host or f"127.0.0.1:{self.port}"}
        if origin is not None:
            headers["Origin"] = origin
        try:
            c.request("POST", "/api/sounding/analytic", json.dumps({}), headers)
            r = c.getresponse()
            r.read()
            return r.status
        finally:
            c.close()

    def test_other_sites_are_refused(self):
        for origin in ("https://example.com", "null", f"http://127.0.0.1:{self.port + 1}", f"http://localhost:{self.port}",
                       "file://", "http://127.0.0.1"):
            self.assertEqual(self.post(origin), 403, origin)

    def test_our_own_pages_and_programs_are_served(self):
        self.assertEqual(self.post(f"http://127.0.0.1:{self.port}"), 200)
        self.assertEqual(self.post(f"http://localhost:{self.port}", f"LOCALHOST:{self.port}"), 200)
        self.assertEqual(self.post(), 200)              # a program on this PC sends no Origin


if __name__ == "__main__":
    unittest.main()
