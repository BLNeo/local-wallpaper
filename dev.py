#!/usr/bin/env python3
"""Run a nested GNOME Shell and restart it after extension files change."""

import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time


ROOT = Path(__file__).resolve().parent
IGNORED_DIRECTORIES = {"node_modules", "__pycache__"}
IGNORED_FILES = {"dev.py", "README.md"}


def snapshot():
    files = {}
    for directory, folders, names in os.walk(ROOT):
        folders[:] = [
            name for name in folders
            if not name.startswith(".") and name not in IGNORED_DIRECTORIES
        ]
        for name in names:
            if (name.startswith(".") or name.endswith("~") or
                    name in IGNORED_FILES or name == "gschemas.compiled"):
                continue
            path = Path(directory) / name
            try:
                stat = path.stat()
                files[str(path.relative_to(ROOT))] = (stat.st_mtime_ns, stat.st_size)
            except FileNotFoundError:
                pass  # Editors may replace a file while saving it.
    return files


def stop(process):
    # Also stop the private D-Bus daemon and development window.
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        pass
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait()


def main():
    for executable in ("gnome-shell", "dbus-run-session", "gsettings", "glib-compile-schemas"):
        if shutil.which(executable) is None:
            raise RuntimeError(f"缺少命令 {executable}")
    if not (shutil.which("mutter-devkit") or Path("/usr/libexec/mutter-devkit").is_file()):
        raise RuntimeError("请先运行 sudo apt install mutter-dev-bin")
    if not os.environ.get("WAYLAND_DISPLAY"):
        raise RuntimeError("请在 Wayland 桌面的终端中运行 python3 dev.py")

    uuid = json.loads((ROOT / "metadata.json").read_text())["uuid"]
    if not uuid or Path(uuid).name != uuid or uuid in {".", ".."}:
        raise RuntimeError("metadata.json 中的 uuid 不能包含路径")

    schema_directory = ROOT / "schemas"
    if schema_directory.is_dir():
        subprocess.run(
            ["glib-compile-schemas", "--strict", str(schema_directory)],
            check=True,
        )

    with tempfile.TemporaryDirectory(prefix="local-wallpaper-dev-") as temporary:
        directory = Path(temporary)
        extensions = directory / "data/gnome-shell/extensions"
        extensions.mkdir(parents=True)
        (extensions / uuid).symlink_to(ROOT, target_is_directory=True)
        environment = os.environ.copy()
        gdk_debug_flags = [
            flag for flag in environment.get("GDK_DEBUG", "").split(",")
            if flag and flag not in {"portals", "no-portals"}
        ]
        gdk_debug_flags.append("no-portals")
        environment.update({
            "XDG_DATA_HOME": str(directory / "data"),
            "XDG_CONFIG_HOME": str(directory / "config"),
            "XDG_CACHE_HOME": str(directory / "cache"),
            "GSETTINGS_BACKEND": "keyfile",
            "GDK_DEBUG": ",".join(gdk_debug_flags),
            "SHELL_DEBUG": "backtrace-warnings",
        })
        command = [
            "dbus-run-session", "--", "sh", "-ec",
            'gsettings set org.gnome.shell enabled-extensions "$1"\n'
            'gsettings set org.gnome.shell disable-user-extensions false\n'
            'exec gnome-shell --devkit --wayland',
            "local-wallpaper-dev", json.dumps([uuid]),
        ]

        print(f"[dev] 调试扩展 {uuid}，保存文件后自动重启，Ctrl+C 停止。", flush=True)
        process = None
        try:
            previous = snapshot()
            process = subprocess.Popen(command, env=environment, start_new_session=True)
            changed_at = None
            reported_exit = False
            while True:
                time.sleep(0.25)
                current = snapshot()
                if current != previous:
                    previous = current
                    changed_at = time.monotonic()
                if changed_at is not None and time.monotonic() - changed_at >= 0.5:
                    print("[dev] 文件已保存，正在重启调试桌面……", flush=True)
                    stop(process)
                    process = subprocess.Popen(command, env=environment, start_new_session=True)
                    changed_at = None
                    reported_exit = False
                if process.poll() is not None and not reported_exit:
                    print(
                        f"[dev] 调试桌面已退出（{process.returncode}），保存文件后重新启动。",
                        flush=True,
                    )
                    reported_exit = True
        except KeyboardInterrupt:
            print("\n[dev] 正在停止调试桌面。", flush=True)
        finally:
            if process is not None:
                stop(process)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, RuntimeError) as error:
        raise SystemExit(f"[dev] {error}")
