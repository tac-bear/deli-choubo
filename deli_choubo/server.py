"""Local web app for delivery income, expenses, and tax bookkeeping.

Run through the repository launcher or the installed ``deli-choubo`` command.
The existing ~/delivery_manager.db is used in place.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import sqlite3
import threading
import webbrowser
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse


ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get("DELIVERY_DB_PATH", Path.home() / "delivery_manager.db"))
PLATFORMS = ("Uber Eats", "出前館")
DELIVERY_TYPES = ("配達売上", "クエスト")
EXPENSE_CATEGORIES = ("100%事業用", "家事按分対象")
EXPENSE_SUBJECTS = (
    "ガソリン代", "駐輪場代", "通信費", "消耗品費", "修繕費", "保険料", "雑費", "その他"
)


class Database:
    """SQLite access layer that keeps the original table layout compatible."""

    def __init__(self, path: Path = DB_PATH):
        self.connection = sqlite3.connect(path, timeout=10)
        self.connection.row_factory = sqlite3.Row
        self.connection.execute("PRAGMA foreign_keys = ON")
        self.connection.execute("PRAGMA journal_mode = WAL")
        self.connection.execute("PRAGMA synchronous = NORMAL")
        self._initialize()

    def _initialize(self) -> None:
        db = self.connection
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS deliveries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,
                start_time TEXT NOT NULL DEFAULT '',
                duration INTEGER NOT NULL DEFAULT 0,
                platform TEXT NOT NULL,
                type TEXT NOT NULL DEFAULT '配達売上',
                amount INTEGER NOT NULL DEFAULT 0,
                count INTEGER DEFAULT 0,
                distance REAL DEFAULT 0,
                note TEXT DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS income (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,
                platform TEXT NOT NULL,
                amount INTEGER NOT NULL,
                note TEXT DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS expenses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,
                description TEXT NOT NULL,
                subject TEXT NOT NULL DEFAULT '雑費',
                amount INTEGER NOT NULL,
                vendor TEXT DEFAULT '',
                category TEXT NOT NULL DEFAULT '100%事業用'
            );
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT
            );
            """
        )
        columns = {row["name"] for row in db.execute("PRAGMA table_info(expenses)")}
        if "subject" not in columns:
            db.execute("ALTER TABLE expenses ADD COLUMN subject TEXT NOT NULL DEFAULT '雑費'")
        db.executemany(
            "INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)",
            (("odo_start", "0"), ("odo_end", "0"), ("parking_monthly", "0"),
             ("distance_factor", "1.0")),
        )
        db.execute("CREATE INDEX IF NOT EXISTS idx_deliveries_date ON deliveries(date)")
        db.execute("CREATE INDEX IF NOT EXISTS idx_income_date ON income(date)")
        db.execute("CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date)")
        db.commit()

    def list_rows(self, table: str) -> list[dict]:
        if table not in {"deliveries", "income", "expenses"}:
            raise ValueError("不明なデータ種別です")
        order = "date DESC, start_time DESC" if table == "deliveries" else "date DESC, id DESC"
        return [dict(row) for row in self.connection.execute(f"SELECT * FROM {table} ORDER BY {order}")]

    def get_settings(self) -> dict[str, str]:
        return {row["key"]: row["value"] for row in self.connection.execute("SELECT key, value FROM settings")}

    def set_settings(self, values: dict[str, str]) -> None:
        with self.connection:
            self.connection.executemany(
                "INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)", values.items()
            )

    def save(self, table: str, values: dict, row_id: int | None = None) -> None:
        fields = {
            "deliveries": ("date", "start_time", "duration", "platform", "type", "amount", "count", "distance", "note"),
            "income": ("date", "platform", "amount", "note"),
            "expenses": ("date", "description", "subject", "amount", "vendor", "category"),
        }
        if table not in fields:
            raise ValueError("不明なデータ種別です")
        keys = fields[table]
        data = validate_record(table, values)
        if row_id is None:
            placeholders = ",".join("?" for _ in keys)
            self.connection.execute(
                f"INSERT INTO {table}({','.join(keys)}) VALUES({placeholders})",
                tuple(data[key] for key in keys),
            )
        else:
            assignments = ",".join(f"{key}=?" for key in keys)
            cursor = self.connection.execute(
                f"UPDATE {table} SET {assignments} WHERE id=?",
                (*[data[key] for key in keys], row_id),
            )
            if not cursor.rowcount:
                raise ValueError("対象の記録が見つかりません")
        self.connection.commit()

    def delete(self, table: str, row_id: int) -> None:
        if table not in {"deliveries", "income", "expenses"}:
            raise ValueError("不明なデータ種別です")
        cursor = self.connection.execute(f"DELETE FROM {table} WHERE id=?", (row_id,))
        self.connection.commit()
        if not cursor.rowcount:
            raise ValueError("対象の記録が見つかりません")

    def import_csv(self, table: str, content: str) -> int:
        if table not in {"deliveries", "income", "expenses"}:
            raise ValueError("不明なデータ種別です")
        reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff")))
        if not reader.fieldnames:
            raise ValueError("CSVにヘッダー行がありません")
        aliases = CSV_ALIASES[table]
        normalized = {name.strip().lstrip("\ufeff"): name for name in reader.fieldnames}
        columns = {key: next((normalized[a] for a in names if a in normalized), None)
                   for key, names in aliases.items()}
        required = {
            "deliveries": ("date", "platform", "amount"),
            "income": ("date", "platform", "amount"),
            "expenses": ("date", "description", "amount"),
        }[table]
        missing = [key for key in required if columns[key] is None]
        if missing:
            raise ValueError(f"CSVに必須列がありません: {', '.join(missing)}")
        count = 0
        with self.connection:
            for line_number, row in enumerate(reader, start=2):
                values = {
                    key: (row.get(column, "") or "").strip() if column else ""
                    for key, column in columns.items()
                }
                try:
                    data = validate_record(table, values)
                except ValueError as exc:
                    raise ValueError(f"{line_number}行目: {exc}") from exc
                fields = tuple(data)
                self.connection.execute(
                    f"INSERT INTO {table}({','.join(fields)}) VALUES({','.join('?' for _ in fields)})",
                    tuple(data[field] for field in fields),
                )
                count += 1
        return count

    def close(self) -> None:
        self.connection.close()


CSV_ALIASES = {
    "deliveries": {
        "date": ("date", "日付"), "start_time": ("start_time", "開始時刻", "開始"),
        "duration": ("duration", "所要時間(分)", "時間(分)"), "platform": ("platform", "PF", "プラットフォーム"),
        "type": ("type", "種別"), "amount": ("amount", "金額(円)", "金額"),
        "count": ("count", "件数"), "distance": ("distance", "距離(km)", "距離"),
        "note": ("note", "備考"),
    },
    "income": {
        "date": ("date", "振込日", "日付"), "platform": ("platform", "PF", "プラットフォーム"),
        "amount": ("amount", "金額(円)", "金額"), "note": ("note", "備考"),
    },
    "expenses": {
        "date": ("date", "日付"), "subject": ("subject", "科目"), "description": ("description", "摘要"),
        "amount": ("amount", "金額(円)", "金額"), "vendor": ("vendor", "取引先"),
        "category": ("category", "区分"),
    },
}


def _integer(value, label: str, default: int = 0, allow_negative: bool = False) -> int:
    try:
        number = int(str(value or default).replace(",", "").strip())
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label}は整数で入力してください") from exc
    if number < 0 and not allow_negative:
        raise ValueError(f"{label}は0以上で入力してください")
    return number


def _number(value, label: str, default: float = 0) -> float:
    try:
        number = float(str(value or default).replace(",", "").strip())
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label}は数値で入力してください") from exc
    if number < 0:
        raise ValueError(f"{label}は0以上で入力してください")
    return number


def _valid_date(value: str) -> str:
    value = str(value or "").strip()
    try:
        parsed = datetime.strptime(value, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError("日付は YYYY-MM-DD 形式で入力してください") from exc
    if parsed.date().isoformat() != value:
        raise ValueError("日付は YYYY-MM-DD 形式で入力してください")
    return value


def validate_record(table: str, values: dict) -> dict:
    date_value = _valid_date(values.get("date"))
    platform = str(values.get("platform") or PLATFORMS[0]).strip()
    if table in {"deliveries", "income"} and platform not in PLATFORMS:
        raise ValueError("プラットフォームを選択してください")
    if table == "deliveries":
        sale_type = str(values.get("type") or DELIVERY_TYPES[0]).strip()
        if sale_type not in DELIVERY_TYPES:
            raise ValueError("種別を選択してください")
        start_time = str(values.get("start_time") or "").strip()
        if start_time:
            try:
                datetime.strptime(start_time, "%H:%M")
            except ValueError as exc:
                raise ValueError("開始時刻は HH:MM 形式で入力してください") from exc
        return {
            "date": date_value, "start_time": start_time,
            "duration": _integer(values.get("duration"), "所要時間"),
            "platform": platform, "type": sale_type,
            "amount": _integer(values.get("amount"), "金額", allow_negative=True),
            "count": _integer(values.get("count"), "件数", 1),
            "distance": _number(values.get("distance"), "距離"),
            "note": str(values.get("note") or "").strip(),
        }
    if table == "income":
        return {
            "date": date_value, "platform": platform,
            "amount": _integer(values.get("amount"), "金額", allow_negative=True),
            "note": str(values.get("note") or "").strip(),
        }
    subject = str(values.get("subject") or "雑費").strip()
    category = str(values.get("category") or EXPENSE_CATEGORIES[0]).strip()
    if category not in EXPENSE_CATEGORIES:
        raise ValueError("経費区分を選択してください")
    description = str(values.get("description") or "").strip()
    if not description:
        raise ValueError("摘要を入力してください")
    return {
        "date": date_value, "description": description, "subject": subject or "雑費",
        "amount": _integer(values.get("amount"), "金額", allow_negative=True),
        "vendor": str(values.get("vendor") or "").strip(), "category": category,
    }


def json_bytes(value) -> bytes:
    return json.dumps(value, ensure_ascii=False).encode("utf-8")


class AppServer(HTTPServer):
    allow_reuse_address = True


class RequestHandler(BaseHTTPRequestHandler):
    server_version = "DeliChoubo/1.0"
    db: Database

    def log_message(self, fmt, *args):
        print(f"[{self.log_date_time_string()}] {fmt % args}")

    def _send(self, status: int, payload, content_type: str = "application/json; charset=utf-8") -> None:
        body = payload if isinstance(payload, bytes) else json_bytes(payload)
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length > 12_000_000:
            raise ValueError("リクエストが大きすぎます")
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError("リクエストの形式が正しくありません") from exc
        if not isinstance(payload, dict):
            raise ValueError("リクエストの形式が正しくありません")
        return payload

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/bootstrap":
            self._send(200, {
                "deliveries": self.db.list_rows("deliveries"),
                "income": self.db.list_rows("income"),
                "expenses": self.db.list_rows("expenses"),
                "settings": self.db.get_settings(),
                "today": date.today().isoformat(),
            })
            return
        assets = {
            "/": ("index.html", "text/html; charset=utf-8"),
            "/app.js": ("app.js", "text/javascript; charset=utf-8"),
            "/style.css": ("style.css", "text/css; charset=utf-8"),
        }
        asset = assets.get(parsed.path)
        if asset:
            path = ROOT / "web" / asset[0]
            if not path.is_file():
                self._send(500, {"error": f"UIファイルがありません: web/{asset[0]}"})
                return
            self._send(200, path.read_bytes(), asset[1])
            return
        self._send(404, {"error": "ページが見つかりません"})

    def do_POST(self):
        try:
            payload = self._body()
            path = urlparse(self.path).path.rstrip("/")
            if path == "/api/settings":
                settings = payload.get("settings", {})
                self.db.set_settings(validate_settings(settings))
                self._send(200, {"settings": self.db.get_settings()})
                return
            if path == "/api/import":
                count = self.db.import_csv(str(payload.get("type", "")), str(payload.get("content", "")))
                self._send(200, {"imported": count})
                return
            table = path.removeprefix("/api/")
            if table not in {"deliveries", "income", "expenses"}:
                self._send(404, {"error": "APIが見つかりません"})
                return
            self.db.save(table, payload)
            self._send(201, {"records": self.db.list_rows(table)})
        except (ValueError, sqlite3.Error) as exc:
            self._send(400, {"error": str(exc)})

    def do_PUT(self):
        self._save_update()

    def _save_update(self):
        try:
            path = urlparse(self.path).path.strip("/").split("/")
            if len(path) != 3 or path[0] != "api" or path[1] not in {"deliveries", "income", "expenses"}:
                self._send(404, {"error": "APIが見つかりません"})
                return
            self.db.save(path[1], self._body(), int(path[2]))
            self._send(200, {"records": self.db.list_rows(path[1])})
        except (ValueError, sqlite3.Error) as exc:
            self._send(400, {"error": str(exc)})

    def do_DELETE(self):
        try:
            path = urlparse(self.path).path.strip("/").split("/")
            if len(path) != 3 or path[0] != "api" or path[1] not in {"deliveries", "income", "expenses"}:
                self._send(404, {"error": "APIが見つかりません"})
                return
            self.db.delete(path[1], int(path[2]))
            self._send(200, {"records": self.db.list_rows(path[1])})
        except (ValueError, sqlite3.Error) as exc:
            self._send(400, {"error": str(exc)})


def validate_settings(values: dict) -> dict[str, str]:
    result = {}
    for key in ("odo_start", "odo_end", "parking_monthly"):
        result[key] = str(_number(values.get(key, 0), key.replace("_", " ")))
    factor = _number(values.get("distance_factor", 1), "配達距離補正倍率")
    if factor <= 0:
        raise ValueError("配達距離補正倍率は0より大きい数値で入力してください")
    result["distance_factor"] = str(factor)
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="配達員向け収支・帳簿管理アプリ")
    parser.add_argument("--port", type=int, default=8765, help="ローカルWebサーバーのポート")
    parser.add_argument("--no-browser", action="store_true", help="ブラウザーを自動で開かない")
    args = parser.parse_args()
    database = Database()
    RequestHandler.db = database
    server = AppServer(("127.0.0.1", args.port), RequestHandler)
    url = f"http://127.0.0.1:{server.server_port}"
    print(f"配達員収支管理アプリを起動しました: {url}")
    print(f"データベース: {DB_PATH}")
    if not args.no_browser:
        threading.Timer(0.8, webbrowser.open, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nアプリを終了します")
    finally:
        server.server_close()
        database.close()


if __name__ == "__main__":
    main()
