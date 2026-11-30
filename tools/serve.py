"""시험판 로컬 실행용 간단 서버.

사용법 (시험판 폴더에서):
    python tools/serve.py           # http://localhost:8765
    python tools/serve.py --open    # 실행하면서 브라우저도 열기 (시험판 실행.bat이 이걸 씀)
    python tools/serve.py --lan     # 같은 와이파이의 휴대폰에서 PC 주소로 접속 가능하게

주의: 앱 데이터는 브라우저에 '주소(포트 포함)' 기준으로 저장돼요. 포트(8765)를 바꾸면 다른 앱처럼 비어 보여요.
--lan 으로 휴대폰에서 열면 휴대폰 데이터는 따로 저장되고, '앱 설치'와 오프라인 기능은 https 주소(배포)에서만 돼요.
"""
import functools
import http.server
import pathlib
import socket
import sys
import threading
import webbrowser

ROOT = pathlib.Path(__file__).resolve().parent.parent


class Handler(http.server.SimpleHTTPRequestHandler):
    # 윈도우 레지스트리 설정과 상관없이 올바른 형식으로 보내기 (모듈 스크립트는 text/javascript여야 함)
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".webmanifest": "application/manifest+json",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".pdf": "application/pdf",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, format, *args):  # 요청마다 찍히는 로그는 숨김
        pass


class Server(http.server.ThreadingHTTPServer):
    # 윈도우에서는 주소 재사용을 켜면 이미 쓰는 포트에도 겹쳐서 열려 버리므로 끔
    allow_reuse_address = sys.platform != "win32"
    daemon_threads = True


def already_running(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return True
    except OSError:
        return False


def lan_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))  # 실제로 보내지는 않음 — 내 PC의 내부 IP 확인용
            return s.getsockname()[0]
    except OSError:
        return None


def main():
    try:  # 창이 아닌 곳으로 출력을 보낼 때도 한글이 깨지지 않고 바로 보이게
        sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    except Exception:
        pass
    if sys.platform == "win32":  # 실행 창 제목
        try:
            import ctypes
            ctypes.windll.kernel32.SetConsoleTitleW("시험판")
        except Exception:
            pass
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    port = int(args[0]) if args else 8765
    lan = "--lan" in sys.argv
    url = f"http://localhost:{port}/"
    if already_running(port):
        print(f"시험판이 이미 실행 중이에요: {url}")
        if "--open" in sys.argv:
            webbrowser.open(url)
        return
    try:
        server = Server(
            ("0.0.0.0" if lan else "127.0.0.1", port),
            functools.partial(Handler, directory=str(ROOT)),
        )
    except OSError as e:
        print(f"{port}번 포트를 열 수 없어요: {e}")
        print("다른 프로그램이 이 포트를 쓰고 있을 수 있어요. PC를 다시 켜거나 그 프로그램을 끈 뒤 다시 실행해 주세요.")
        return
    print("시험판 실행 중이에요.")
    print(f"  PC에서: {url}")
    if lan:
        ip = lan_ip()
        if ip:
            print(f"  같은 와이파이의 휴대폰에서: http://{ip}:{port}/")
    print("이 창을 닫거나 Ctrl+C를 누르면 꺼져요. (데이터는 브라우저에 그대로 남아요)")
    if "--open" in sys.argv:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
