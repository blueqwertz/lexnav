import importlib.util
import json
import os
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "preview-storage.py"
spec = importlib.util.spec_from_file_location("preview_storage", SCRIPT)
storage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storage)

GIB = 1024**3


def fake_statvfs(free, total=50 * GIB):
    def statvfs(_path):
        return os.statvfs_result((4096, 4096, total // 4096, free // 4096, free // 4096, 0, 0, 0, 0, 255))
    return statvfs


def run(monkeypatch, tmp_path, capsys, free):
    monkeypatch.setattr(storage.os, "statvfs", fake_statvfs(free))
    code = storage.main(["--data", str(tmp_path), "--backups", str(tmp_path),
                         "--releases", str(tmp_path), "--json"])
    return code, json.loads(capsys.readouterr().out)


def test_sufficient_reserve_is_ok(monkeypatch, tmp_path, capsys):
    code, out = run(monkeypatch, tmp_path, capsys, 20 * GIB)
    assert (code, out["state"]) == (0, "ok")


def test_tight_reserve_warns_then_goes_critical(monkeypatch, tmp_path, capsys):
    code, out = run(monkeypatch, tmp_path, capsys, 4 * GIB)
    assert (code, out["state"]) == (1, "warn")
    code, out = run(monkeypatch, tmp_path, capsys, GIB)
    assert (code, out["state"]) == (2, "crit")
    assert "Platz" in out["action"]


def test_percent_threshold_applies_on_large_disks(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(storage.os, "statvfs", fake_statvfs(8 * GIB, 100 * GIB))
    result = storage.measure("data", tmp_path)
    assert result["state"] == "warn"


def test_unmeasurable_path_is_unknown_not_ok(tmp_path, capsys):
    code = storage.main(["--data", str(tmp_path / "missing"), "--backups", str(tmp_path / "missing"),
                         "--releases", str(tmp_path / "missing")])
    out = capsys.readouterr().out
    assert code == 3 and "UNKNOWN" in out and "missing" not in out


def test_one_unknown_does_not_hide_critical(monkeypatch, tmp_path):
    monkeypatch.setattr(storage.os, "statvfs", fake_statvfs(GIB))
    worst, _ = storage.check([("data", tmp_path), ("backups", tmp_path / "missing")])
    assert worst == "crit"
