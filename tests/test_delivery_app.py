import sqlite3
import tempfile
import unittest
from pathlib import Path

from deli_choubo.server import Database, validate_record


class DatabaseCompatibilityTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.path = Path(self.temp_dir.name) / "delivery_manager.db"

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_existing_database_data_and_settings_are_preserved(self):
        connection = sqlite3.connect(self.path)
        connection.executescript(
            """
            CREATE TABLE deliveries (
                id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL,
                start_time TEXT NOT NULL DEFAULT '', duration INTEGER NOT NULL DEFAULT 0,
                platform TEXT NOT NULL, type TEXT NOT NULL DEFAULT '配達売上',
                amount INTEGER NOT NULL DEFAULT 0, count INTEGER DEFAULT 0,
                distance REAL DEFAULT 0, note TEXT DEFAULT ''
            );
            CREATE TABLE income (
                id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL,
                platform TEXT NOT NULL, amount INTEGER NOT NULL, note TEXT DEFAULT ''
            );
            CREATE TABLE expenses (
                id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL,
                description TEXT NOT NULL, amount INTEGER NOT NULL,
                vendor TEXT DEFAULT '', category TEXT NOT NULL DEFAULT '100%事業用'
            );
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
            INSERT INTO deliveries(date, platform, amount, distance) VALUES('2025-03-01', 'Uber Eats', 1200, 8.5);
            INSERT INTO income(date, platform, amount) VALUES('2025-03-02', 'Uber Eats', 1100);
            INSERT INTO expenses(date, description, amount) VALUES('2025-03-03', '燃料', 500);
            INSERT INTO settings(key, value) VALUES('odo_start', '1200');
            """
        )
        connection.commit()
        connection.close()

        db = Database(self.path)
        try:
            self.assertEqual(len(db.list_rows("deliveries")), 1)
            self.assertEqual(db.list_rows("deliveries")[0]["amount"], 1200)
            self.assertEqual(db.list_rows("income")[0]["amount"], 1100)
            self.assertEqual(db.list_rows("expenses")[0]["description"], "燃料")
            self.assertEqual(db.list_rows("expenses")[0]["subject"], "雑費")
            self.assertEqual(db.get_settings()["odo_start"], "1200")
            self.assertEqual(db.get_settings()["distance_factor"], "1.0")
        finally:
            db.close()

    def test_csv_import_is_atomic_when_a_row_is_invalid(self):
        db = Database(self.path)
        content = (
            "date,platform,amount,note\n"
            "2025-03-01,Uber Eats,1000,good\n"
            "2025-99-99,Uber Eats,900,bad date\n"
        )
        try:
            with self.assertRaisesRegex(ValueError, "3行目"):
                db.import_csv("income", content)
            self.assertEqual(db.list_rows("income"), [])
        finally:
            db.close()

    def test_csv_import_accepts_japanese_headers(self):
        db = Database(self.path)
        try:
            count = db.import_csv("income", "振込日,PF,金額(円),備考\n2025-03-01,出前館,2800,週次\n")
            self.assertEqual(count, 1)
            self.assertEqual(db.list_rows("income")[0]["platform"], "出前館")
        finally:
            db.close()


class ValidationTests(unittest.TestCase):
    def test_delivery_defaults_and_values(self):
        record = validate_record("deliveries", {
            "date": "2025-03-02", "platform": "Uber Eats", "amount": "1,250",
            "start_time": "09:30", "distance": "8.5",
        })
        self.assertEqual(record["amount"], 1250)
        self.assertEqual(record["count"], 1)
        self.assertEqual(record["distance"], 8.5)

    def test_negative_income_adjustment_is_preserved(self):
        record = validate_record("income", {
            "date": "2025-03-02", "platform": "Uber Eats", "amount": "-10",
        })
        self.assertEqual(record["amount"], -10)


if __name__ == "__main__":
    unittest.main()
