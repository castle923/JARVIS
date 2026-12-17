"""Supervise the stock launcher over the desktop process's stdin/stdout pipe."""

import ctypes
import http.client
import importlib.util
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import time


sys.dont_write_bytecode = True
LAUNCHER = Path(__file__).resolve().parent.parent / "launcher.py"
spec = importlib.util.spec_from_file_location("launcher", LAUNCHER)
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)
PORTS = {18743: "/api/tags", 18744: "/health"}
STOPPING = False


def emit(event, **fields):
    print(json.dumps(dict(event=event, **fields)), flush=True)


def request_stop(*_):
    global STOPPING
    STOPPING = True


def stopping():
    return STOPPING or bool(select.select([sys.stdin], [], [], 0)[0])


def identity(pid):
    try:
        stat = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        return None if stat[0] == "Z" else (int(stat[1]), int(stat[19]))
    except (OSError, IndexError):
        return None


def arguments(pid):
    return Path(f"/proc/{pid}/cmdline").read_bytes().rstrip(b"\0").split(b"\0")


def holder():
    try:
        lock = (launcher.RUN / "launcher.lock").stat()
    except FileNotFoundError:
        return None
    target = f"{os.major(lock.st_dev):02x}:{os.minor(lock.st_dev):02x}:{lock.st_ino}"
    for line in Path("/proc/locks").read_text().splitlines():
        fields = line.split()
        if fields[1:4] == ["FLOCK", "ADVISORY", "WRITE"] and fields[5] == target:
            return int(fields[4])
    return None


def trusted_launcher(pid):
    proc = Path(f"/proc/{pid}")
    try:
        args = arguments(pid)
        return (proc.stat().st_uid == os.getuid() and len(args) == 3
                and proc.joinpath("exe").resolve(strict=True) == Path(sys.executable).resolve()
                and (proc.joinpath("cwd").resolve(strict=True) / os.fsdecode(args[1])).resolve() == LAUNCHER
                and args[2] in (b"run", b"verify"))
    except OSError:
        return False


def listeners():
    sockets = {port: set() for port in PORTS}
    for table in ("tcp", "tcp6"):
        for line in Path(f"/proc/net/{table}").read_text().splitlines()[1:]:
            fields = line.split()
            addr, port = fields[1].split(":")
            port = int(port, 16)
            if fields[3] == "0A" and port in sockets:
                if table != "tcp" or addr != "0100007F":
                    raise RuntimeError(f"지원되지 않는 주소에 포트 {port}가 열려 있습니다.")
                sockets[port].add(fields[9])
    return sockets


def service_sockets(owner):
    proc = Path(f"/proc/{owner}")
    sockets = {port: set() for port in PORTS}
    children = proc / "task" / str(owner) / "children"
    try:
        child_pids = children.read_text().split()
    except FileNotFoundError:
        return sockets
    for pid in child_pids:
        child = Path(f"/proc/{pid}")
        try:
            args = arguments(pid)
            if args[:2] == [os.fsencode(launcher.ROOT / "tools/ollama/bin/ollama"), b"serve"]:
                port = 18743
            elif args[1:3] == [os.fsencode(launcher.JARVIS), b"serve"]:
                port = 18744
            else:
                continue
            for fd in (child / "fd").iterdir():
                try:
                    link = os.readlink(fd)
                except FileNotFoundError:
                    continue
                if link.startswith("socket:["):
                    sockets[port].add(link[8:-1])
        except FileNotFoundError:
            continue
    return sockets


def available(port):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=0.6)
    try:
        connection.request("GET", PORTS[port])
        return connection.getresponse().status == 200
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def inspect_session():
    owner = holder()
    started = identity(owner) if owner else None
    if started and not trusted_launcher(owner):
        if identity(owner) != started or holder() != owner:
            return None
        raise RuntimeError("기존 WSL 실행기의 소유권을 확인할 수 없습니다.")
    opened = listeners()
    known = service_sockets(owner) if started else {port: set() for port in PORTS}
    if owner != holder() or (started and identity(owner) != started):
        return None
    for port in PORTS:
        if opened[port] - known[port] or len(opened[port]) > 1:
            raise RuntimeError(f"포트 {port}를 사용하는 프로세스의 소유권을 확인할 수 없습니다.")
    return owner, started, opened


def arm_parent_exit(parent):
    # The owned stock launcher runs its normal SIGTERM cleanup if supervision disappears.
    if ctypes.CDLL(None, use_errno=True).prctl(1, signal.SIGTERM, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl failed")
    if os.getppid() != parent:
        os._exit(1)


def run():
    child = None
    observed = None
    ready = False
    stage = None
    deadline = time.monotonic() + 285
    try:
        while not stopping():
            if not ready and time.monotonic() >= deadline:
                raise RuntimeError("OpenJarvis의 시작 시간이 초과되었습니다.")
            current = inspect_session()
            if current is None:
                time.sleep(0.1)
                continue
            owner, started, opened = current
            if ready and ((owner, started) != observed or not all(opened.values())):
                raise RuntimeError("OpenJarvis WSL 세션이 종료되었습니다.")

            if not ready and not owner and child is None:
                parent = os.getpid()
                with (launcher.LOG / "desktop-launcher.log").open("a") as log:
                    child = subprocess.Popen([sys.executable, str(LAUNCHER), "verify"],
                                             stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                             preexec_fn=lambda: arm_parent_exit(parent))
            if not ready and not owner and child is not None and child.poll() is not None:
                raise RuntimeError("OpenJarvis 실행이 중단되었습니다. desktop-launcher.log를 확인하세요.")

            if not ready and owner:
                owned = child is not None and owner == child.pid and child.poll() is None
                # A listening Ollama socket can precede its first successful API response.
                engine_ready = stage == "jarvis"
                if all(opened.values()) or (owned and opened[18743] and not engine_ready):
                    engine_ready = available(18743)
                next_stage = ("jarvis" if engine_ready else "ollama") if owned else "attached"
                if stage != next_stage:
                    stage = next_stage
                    emit("stage", stage=stage)
                if all(opened.values()) and engine_ready and available(18744):
                    verified = inspect_session()
                    if verified == current:
                        observed = (owner, started)
                        ready = True
                        launcher.record("attach" if not owned else "ready", "desktop", owner,
                                        owned=owned, start_ticks=started[1])
                        emit("ready", owned=owned)
            time.sleep(0.5 if ready else 0.2)
    finally:
        if child is not None:
            if child.poll() is None:
                child.terminate()
            launcher.record("exit", "desktop-launcher", child.pid, result=child.wait())


def main():
    os.umask(0o077)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, request_stop)
    launcher.record("start", "desktop", os.getpid(), exe=sys.executable,
                    parent=os.getppid(), start_ticks=identity(os.getpid())[1])
    try:
        run()
    except (OSError, RuntimeError) as error:
        message = str(error) if isinstance(error, RuntimeError) else "WSL 실행 상태를 확인할 수 없습니다."
        try:
            emit("error", message=message)
        except BrokenPipeError:
            pass
        return 1
    finally:
        launcher.record("exit", "desktop", os.getpid())
    return 0


if __name__ == "__main__":
    sys.exit(main())
