"""Run the stock WSL backend and its bundled web UI with a private Ollama."""
import datetime
import fcntl
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time
import urllib.request

ROOT = Path("/home/user/openjarvis-local")
RUN = ROOT / "run"
LOG = ROOT / "evidence"
OLLAMA = "http://127.0.0.1:18743"
UI = "http://127.0.0.1:18744"
JARVIS = ROOT / "src/.venv/bin/jarvis"
OFF = RUN / "stop"


def environment():
    lib = ROOT / "tools/ubuntu/usr/lib/x86_64-linux-gnu"
    return {
        "PATH": f"{JARVIS.parent}:{ROOT}/tools/ollama/bin:{ROOT}/tools/ubuntu/usr/bin:/usr/lib/wsl/lib:/usr/bin:/bin",
        "HOME": str(ROOT / "home"), "LANG": "C.UTF-8", "TZ": "Asia/Seoul",
        "OPENJARVIS_HOME": str(ROOT / "data"),
        "XDG_CACHE_HOME": str(ROOT / "cache"),
        "PLAYWRIGHT_BROWSERS_PATH": str(ROOT / "cache/ms-playwright"),
        "LD_LIBRARY_PATH": f"{lib}:/usr/lib/wsl/lib",
        "ESPEAK_DATA_PATH": str(lib / "espeak-ng-data"),
        "PHONEMIZER_ESPEAK_LIBRARY": str(lib / "libespeak-ng.so.1"),
        "OLLAMA_HOST": OLLAMA, "OLLAMA_MODELS": str(ROOT / "models"),
        "OLLAMA_NO_CLOUD": "1", "OLLAMA_NOPRUNE": "1", "OLLAMA_MAX_LOADED_MODELS": "1", "OLLAMA_KEEP_ALIVE": "10m",
        # Engine discovery otherwise probes the public NVIDIA catalog even without a key.
        "NIM_HOST": "http://127.0.0.1:1",
        "HF_HOME": str(ROOT / "cache/huggingface"), "HF_HUB_OFFLINE": "1",
        "HF_HUB_DISABLE_TELEMETRY": "1", "DO_NOT_TRACK": "1", "OMP_NUM_THREADS": "4",
        "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1", "PULSE_SERVER": "unix:/mnt/wslg/PulseServer",
    }


def record(event, name, pid, **info):
    entry = dict(time=datetime.datetime.now().astimezone().isoformat(), event=event,
                 role=name, pid=pid, owner=os.getpid(), **info)
    with (LOG / "runtime.jsonl").open("a") as log:
        print(json.dumps(entry), file=log)


def ready(url):
    try:
        with urllib.request.urlopen(url, timeout=1) as response:
            return response.status == 200
    except OSError:
        return False


def run(open_browser):
    processes = []
    with (RUN / "launcher.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print(f"OpenJarvis is already starting or running. {UI}")
            if open_browser and ready(UI + "/health"):
                subprocess.run(["/mnt/c/Windows/explorer.exe", UI + "/"])
            return
        for port in (18743, 18744):
            with socket.socket() as test:
                test.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                test.bind(("127.0.0.1", port))
                test.listen()
        OFF.unlink(missing_ok=True)
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, lambda *_: OFF.touch())
        record("start", "launcher", os.getpid(), exe=sys.executable, parent=os.getppid())
        try:
            for name, command, probe in [
                ("ollama", [ROOT / "tools/ollama/bin/ollama", "serve"], OLLAMA + "/api/tags"),
                ("openjarvis", [JARVIS, "serve", "--host", "127.0.0.1", "--port", "18744",
                                "--engine", "ollama"], UI + "/health"),
            ]:
                print(f"Starting {name}...", flush=True)
                with (LOG / f"{name}.log").open("a") as log:
                    child = subprocess.Popen(command, env=environment(), cwd=ROOT / "work",
                                             stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                             start_new_session=True)
                processes.append((name, child))
                record("start", name, child.pid, exe=str(Path(f"/proc/{child.pid}/exe").resolve()),
                       command=str(command[0]), parent=os.getpid(), stop="SIGTERM")
                for _ in range(240):
                    if OFF.exists():
                        return
                    if child.poll() is not None:
                        raise RuntimeError(f"{name} stopped. See {LOG}/{name}.log")
                    if ready(probe):
                        break
                    time.sleep(0.5)
                else:
                    raise RuntimeError(f"{name} did not become ready. See {LOG}/{name}.log")
            print(f"OpenJarvis ready: {UI}/  |  Press Ctrl+C or run Stop-OpenJarvis.cmd to stop.", flush=True)
            if open_browser:
                subprocess.run(["/mnt/c/Windows/explorer.exe", UI + "/"])
            while not OFF.exists():
                for name, child in processes:
                    if child.poll() is not None:
                        raise RuntimeError(f"{name} stopped. See {LOG}/{name}.log")
                time.sleep(0.5)
        finally:
            for name, child in reversed(processes):
                if child.poll() is None:
                    child.terminate()
                child.wait()
                record("exit", name, child.pid, result=child.returncode)
            OFF.unlink(missing_ok=True)
            record("exit", "launcher", os.getpid())


if __name__ == "__main__":
    os.umask(0o077)
    mode = sys.argv[1] if len(sys.argv) > 1 else "run"
    if mode == "stop":
        with (RUN / "launcher.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                OFF.touch()
                fcntl.flock(lock, fcntl.LOCK_EX)
            print("OpenJarvis stopped.")
    elif mode == "cli":
        os.chdir(ROOT / "work")
        os.execve(JARVIS, [str(JARVIS), *sys.argv[2:]], environment())
    elif mode in ("run", "verify"):
        run(mode == "run")
    else:
        sys.exit("Use run, stop, or cli.")
