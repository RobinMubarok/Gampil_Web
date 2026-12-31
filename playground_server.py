#!/usr/bin/env python3
"""Serve the Gampil playground and run programs with the local compiler."""

import json
import os
import shutil
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


WEB_ROOT = Path(__file__).resolve().parent
COMPILER = WEB_ROOT / "gampil.exe"
RUNTIME = WEB_ROOT / "gampil_runtime.py"
HOST = "0.0.0.0"
PORT = 8765
MAX_SOURCE_BYTES = 128 * 1024
COMPILE_TIMEOUT_SECONDS = 30
RUN_TIMEOUT_SECONDS = 5
run_lock = threading.Lock()
STATIC_FILES = {
    "/": (WEB_ROOT / "playground.html", "text/html; charset=utf-8"),
    "/playground.html": (WEB_ROOT / "playground.html", "text/html; charset=utf-8"),
    "/playground.css": (WEB_ROOT / "playground.css", "text/css; charset=utf-8"),
    "/playground.js": (WEB_ROOT / "playground.js", "text/javascript; charset=utf-8"),
    "/guide.html": (WEB_ROOT / "guide.html", "text/html; charset=utf-8"),
    "/gampil.tmLanguage.json": (
        WEB_ROOT / "gampil.tmLanguage.json",
        "application/json; charset=utf-8",
    ),
}


class PlaygroundHandler(BaseHTTPRequestHandler):
    server_version = "GampilPlayground/1.0"

    def _send(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8")

    def _request_is_local(self):
        expected_hosts = {f"{HOST}:{PORT}", f"localhost:{PORT}"}
        expected_origins = {f"http://{HOST}:{PORT}", f"http://localhost:{PORT}"}
        return (
            self.headers.get("Host") in expected_hosts
            and self.headers.get("Origin") in expected_origins
        )

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/api/status":
            self._send_json(200, {
                "compiler_available": COMPILER.is_file() and RUNTIME.is_file(),
                "gcc_available": shutil.which("gcc") is not None,
                "message": "Compiler atau runtime Gampil tidak ditemukan.",
            })
            return

        static_file = STATIC_FILES.get(path)
        if static_file is None:
            self._send(404, b"Not found", "text/plain; charset=utf-8")
            return

        file_path, content_type = static_file
        content = file_path.read_bytes()
        self._send(200, content, content_type)

    def do_POST(self):
        if urlsplit(self.path).path != "/api/run":
            self._send_json(404, {"error": "Endpoint tidak ditemukan."})
            return
        if not self._request_is_local():
            self._send_json(403, {"error": "Permintaan harus berasal dari halaman lokal Gampil."})
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Ukuran permintaan tidak valid."})
            return
        if content_length <= 0 or content_length > MAX_SOURCE_BYTES:
            self._send_json(413, {"error": "Kode kosong atau melebihi batas 128 KB."})
            return

        try:
            payload = json.loads(self.rfile.read(content_length))
        except (json.JSONDecodeError, UnicodeDecodeError):
            self._send_json(400, {"error": "Isi permintaan harus berupa JSON UTF-8 yang valid."})
            return
        if not isinstance(payload, dict) or not isinstance(payload.get("source"), str):
            self._send_json(400, {"error": "Properti 'source' harus berupa teks."})
            return
        if len(payload["source"].encode("utf-8")) > MAX_SOURCE_BYTES:
            self._send_json(413, {"error": "Kode melebihi batas 128 KB."})
            return
        if not COMPILER.is_file() or not RUNTIME.is_file():
            self._send_json(503, {"error": "Compiler atau runtime Gampil tidak ditemukan."})
            return
        if shutil.which("gcc") is None:
            self._send_json(503, {"error": "GCC tidak ditemukan. Instal GCC dan pastikan tersedia di PATH."})
            return

        with run_lock:
            result = self._compile_and_run(payload["source"])
        self._send_json(200, result)

    @staticmethod
    def _compile_and_run(source):
        env = os.environ.copy()
        env.pop("GAMPIL_ASSEMBLER", None)
        env["GAMPIL_PYTHON"] = "python"
        env["GAMPIL_RUNTIME"] = str(RUNTIME)

        with tempfile.TemporaryDirectory(prefix="gampil-playground-") as temp_dir:
            workdir = Path(temp_dir)
            source_path = workdir / "main.ga"
            output_path = workdir / ("program.exe" if os.name == "nt" else "program")
            source_path.write_text(source, encoding="utf-8")

            try:
                compiled = subprocess.run(
                    [str(COMPILER), str(source_path), "-o", str(output_path)],
                    cwd=workdir,
                    env=env,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=COMPILE_TIMEOUT_SECONDS,
                    check=False,
                )
            except subprocess.TimeoutExpired:
                return {
                    "ok": False,
                    "exit_code": None,
                    "output": "Kompilasi melewati batas waktu 30 detik.",
                }
            except OSError as error:
                return {
                    "ok": False,
                    "exit_code": None,
                    "output": f"Compiler tidak dapat dijalankan: {error}",
                }

            compiler_output = (compiled.stdout or "") + (compiled.stderr or "")
            if compiled.returncode != 0:
                return {
                    "ok": False,
                    "exit_code": compiled.returncode,
                    "output": compiler_output or "Kompilasi gagal tanpa pesan error.",
                }

            try:
                executed = subprocess.run(
                    [str(output_path)],
                    cwd=workdir,
                    env=env,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=RUN_TIMEOUT_SECONDS,
                    check=False,
                )
            except subprocess.TimeoutExpired as error:
                partial_output = error.stdout or ""
                if isinstance(partial_output, bytes):
                    partial_output = partial_output.decode("utf-8", errors="replace")
                return {
                    "ok": False,
                    "exit_code": None,
                    "output": partial_output + "\nProgram dihentikan setelah melewati batas 5 detik.",
                }
            except OSError as error:
                return {
                    "ok": False,
                    "exit_code": None,
                    "output": f"Program hasil kompilasi tidak dapat dijalankan: {error}",
                }

            output = (executed.stdout or "") + (executed.stderr or "")
            return {
                "ok": executed.returncode == 0,
                "exit_code": executed.returncode,
                "output": output,
            }


def main():
    if not COMPILER.is_file():
        raise SystemExit(f"Compiler Gampil tidak ditemukan: {COMPILER}")
    if not RUNTIME.is_file():
        raise SystemExit(f"Runtime Gampil tidak ditemukan: {RUNTIME}")
    if shutil.which("gcc") is None:
        raise SystemExit("GCC tidak ditemukan. Instal GCC dan pastikan tersedia di PATH.")

    server = ThreadingHTTPServer((HOST, PORT), PlaygroundHandler)
    print(f"Gampil Studio berjalan di http://{HOST}:{PORT}")
    print("Tekan Ctrl+C untuk menghentikan server.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer Gampil Studio dihentikan.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
