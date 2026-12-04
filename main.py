import re
import os
from typing import List, Optional

# ─────────────────────────────────────────────────────────────────
# DATABASE SETUP
# Auto-detects PostgreSQL (Render) or falls back to SQLite (local)
# ─────────────────────────────────────────────────────────────────
DATABASE_URL = os.environ.get("DATABASE_URL")
USE_POSTGRES = bool(DATABASE_URL)

pg_pool = None
if USE_POSTGRES:
    try:
        import psycopg2
        import psycopg2.extras
        from psycopg2.pool import ThreadedConnectionPool
        PH = "%s"          # PostgreSQL placeholder
        print("Using PostgreSQL (Neon / cloud DB)")
        try:
            pg_pool = ThreadedConnectionPool(1, 4, DATABASE_URL)
            print("PostgreSQL connection pool initialized successfully.")
        except Exception as e:
            print(f"Failed to initialize PostgreSQL pool: {e}")
    except Exception as e:
        print(f"CRITICAL: Failed to import or setup psycopg2 on this platform: {e}. Falling back to SQLite.")
        USE_POSTGRES = False

if not USE_POSTGRES:
    import sqlite3
    import shutil
    import tempfile
    _default_db = os.path.join(os.path.dirname(os.path.abspath(__file__)), "movie.db")
    DB_PATH = os.environ.get("DB_PATH", _default_db)
    # On read-only serverless filesystems (e.g. Vercel /var/task), copy seed DB into writable temp dir
    try:
        _db_dir = os.path.dirname(os.path.abspath(DB_PATH)) or "."
        if not os.access(_db_dir, os.W_OK):
            _writable_db = os.path.join(tempfile.gettempdir(), "movie.db")
            if not os.path.exists(_writable_db) and os.path.exists(DB_PATH):
                shutil.copy2(DB_PATH, _writable_db)
            DB_PATH = _writable_db
    except Exception as _cp_err:
        print(f"Temp DB copy warning: {_cp_err}")
    PH = "?"           # SQLite placeholder
    print(f"Using SQLite (local): {DB_PATH}")

from fastapi import FastAPI, Depends, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

app = FastAPI(
    title="Apex Cinemas API",
    description="REST API backend for Apex Cinemas Movie Ticket Booking System",
    version="1.0.0"
)

from fastapi.middleware.gzip import GZipMiddleware

# Enable CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(GZipMiddleware, minimum_size=1000)

class VercelPathRestoreMiddleware:
    """Restore original API path when Vercel rewrites /movies, /carousel, etc. to /api/index.py."""
    def __init__(self, asgi_app):
        self.app = asgi_app

    async def __call__(self, scope, receive, send):
        if scope.get("type") in ("http", "websocket"):
            from urllib.parse import parse_qsl, urlencode
            qs = scope.get("query_string", b"").decode("latin-1")
            if "__vercel_path=" in qs:
                params = parse_qsl(qs, keep_blank_values=True)
                restored_path = None
                filtered = []
                for k, v in params:
                    if k == "__vercel_path" and restored_path is None:
                        restored_path = v
                    else:
                        filtered.append((k, v))
                if restored_path:
                    scope = dict(scope)
                    if not restored_path.startswith("/"):
                        restored_path = "/" + restored_path
                    scope["path"] = restored_path
                    scope["raw_path"] = restored_path.encode("utf-8")
                    scope["query_string"] = urlencode(filtered).encode("latin-1")
        await self.app(scope, receive, send)

app.add_middleware(VercelPathRestoreMiddleware)

# ─────────────────────────────────────────────────────────────────
# DB HELPERS
# ─────────────────────────────────────────────────────────────────
def get_current_local_time():
    import datetime
    # Define IST timezone (UTC+5:30)
    ist_tz = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
    # Get current time in UTC and convert to IST
    return datetime.datetime.now(datetime.timezone.utc).astimezone(ist_tz).replace(tzinfo=None)

def parse_showtime_datetime(show_date_str: str, show_time_str: str):
    import datetime
    import re
    try:
        show_date_obj = datetime.datetime.strptime(show_date_str.strip(), "%Y-%m-%d").date()
    except Exception:
        return None

    t_str = show_time_str.strip().upper()
    t_str = re.sub(r'\s+', ' ', t_str)

    formats = [
        "%I:%M %p",  # "02:30 PM", "2:30 PM", "11:00 AM"
        "%I:%M%p",   # "02:30PM", "2:30PM"
        "%I %p",     # "2 PM", "11 AM"
        "%I%p",      # "2PM", "11AM", "2PM", "8PM", "9AM"
        "%H:%M",     # "14:30", "09:30"
        "%H:%M:%S",  # "14:30:00"
    ]

    for fmt in formats:
        try:
            dt = datetime.datetime.strptime(t_str, fmt)
            return datetime.datetime.combine(show_date_obj, dt.time())
        except ValueError:
            continue

    # Fallback to handle dots, etc. E.g. "9.30 AM" -> "9:30 AM"
    t_str_alt = t_str.replace('.', ':')
    for fmt in formats:
        try:
            dt = datetime.datetime.strptime(t_str_alt, fmt)
            return datetime.datetime.combine(show_date_obj, dt.time())
        except ValueError:
            continue

    return None

def lowercase_dict_factory(cursor, row):
    return {col[0].lower(): row[idx] for idx, col in enumerate(cursor.description)}

_db_initialized = False

def _ensure_movies_columns(cursor, conn):
    """Ensure optional movie columns exist (idempotent safe migration)."""
    cols_to_add = [
        ("age_rating", "TEXT DEFAULT 'U'"),
        ("duration", "TEXT DEFAULT '2h 30m'"),
        ("screening_format", "TEXT DEFAULT '2D'"),
        ("blocked_seats", "TEXT DEFAULT '[]'"),
    ]
    if USE_POSTGRES:
        for col_name, col_def in cols_to_add:
            try:
                cursor.execute(
                    "SELECT column_name FROM information_schema.columns WHERE table_name='movies' AND column_name=%s",
                    (col_name,)
                )
                if not cursor.fetchone():
                    cursor.execute(f"ALTER TABLE movies ADD COLUMN {col_name} {col_def}")
                    conn.commit()
            except Exception:
                try:
                    conn.rollback()
                except Exception:
                    pass
    else:
        cursor.execute("PRAGMA table_info(movies)")
        existing = {
            (col["name"] if isinstance(col, dict) else col[1]).lower()
            for col in cursor.fetchall()
        }
        for col_name, col_def in cols_to_add:
            if col_name not in existing:
                try:
                    cursor.execute(f"ALTER TABLE movies ADD COLUMN {col_name} {col_def}")
                    conn.commit()
                except Exception:
                    pass

def get_db():
    """FastAPI dependency — yields a live DB connection, cleans up on exit."""
    if not _db_initialized:
        try:
            init_db()
        except Exception as _init_err:
            print(f"Lazy init_db retry error: {_init_err}")

    if USE_POSTGRES:
        if pg_pool:
            conn = None
            try:
                conn = pg_pool.getconn()
                try:
                    conn.rollback()
                    with conn.cursor() as ping_cur:
                        ping_cur.execute("SELECT 1")
                    conn.commit()
                except Exception:
                    try:
                        pg_pool.putconn(conn, close=True)
                    except Exception:
                        pass
                    conn = pg_pool.getconn()
                yield conn
            finally:
                if conn is not None:
                    try:
                        if not conn.closed:
                            conn.rollback()
                        pg_pool.putconn(conn, close=bool(conn.closed))
                    except Exception:
                        pass
        else:
            conn = psycopg2.connect(DATABASE_URL)
            try:
                yield conn
            finally:
                conn.close()
    else:
        conn = sqlite3.connect(DB_PATH, check_same_thread=False)
        conn.row_factory = lowercase_dict_factory
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA synchronous=NORMAL;")
        except Exception:
            pass
        try:
            yield conn
        finally:
            conn.close()

def get_cursor(conn):
    """Returns a dict-row cursor for whichever DB backend is active."""
    if USE_POSTGRES:
        return conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    return conn.cursor()

def seed_default_showtimes_for_movie(cursor, movie_id, use_postgres):
    import datetime
    ph = "%s" if use_postgres else "?"
    cursor.execute(f"SELECT COUNT(*) AS cnt FROM showtimes WHERE movie_id = {ph}", (movie_id,))
    count = cursor.fetchone()
    if isinstance(count, (list, tuple)):
        cnt = count[0]
    else:
        cnt = count.get("cnt", count.get("count", count.get("count(*)", 0)))
    if cnt > 0:
        return

    now = get_current_local_time()
    today = now.date()
    timings = ["02:30 PM", "06:30 PM"]
    for i in range(3):
        date_str = (today + datetime.timedelta(days=i)).strftime("%Y-%m-%d")
        for time_str in timings:
            cursor.execute(
                f"INSERT INTO showtimes (movie_id, show_date, show_time) VALUES ({ph}, {ph}, {ph})",
                (movie_id, date_str, time_str)
            )

def cleanup_expired_bookings(db):
    """Lazy clean-up: moves bookings to past_bookings 24 hours after their showtime has passed."""
    import datetime
    cursor = get_cursor(db)
    try:
        # Fetch all active bookings with show date and show time
        query = (
            "SELECT b.showtime_id, b.seat_no, b.user_name, b.user_id, b.created_at, "
            "       s.show_date, s.show_time "
            "FROM booked_seats b "
            "JOIN showtimes s ON b.showtime_id = s.id"
        )
        cursor.execute(query)
        rows = cursor.fetchall()
        
        now = get_current_local_time()
        expired_rows = []
        
        for row in rows:
            r = dict(row) if not isinstance(row, (tuple, list)) else {
                "showtime_id": row[0],
                "seat_no": row[1],
                "user_name": row[2],
                "user_id": row[3],
                "created_at": row[4],
                "show_date": row[5],
                "show_time": row[6]
            }
            
            show_date_str = r["show_date"]
            show_time_str = r["show_time"]
            
            try:
                # Combine show date and time to parse
                show_dt = parse_showtime_datetime(show_date_str, show_time_str)
                # Expire booking 24 hours after the show has started
                if show_dt and show_dt + datetime.timedelta(hours=24) < now:
                    expired_rows.append(r)
            except Exception as parse_err:
                print(f"Error parsing showtime in cleanup: {parse_err}")
                
        if expired_rows:
            for row in expired_rows:
                if USE_POSTGRES:
                    cursor.execute(
                        "INSERT INTO past_bookings (showtime_id, seat_no, user_name, user_id, created_at) "
                        "VALUES (%s, %s, %s, %s, %s) ON CONFLICT DO NOTHING",
                        (row["showtime_id"], row["seat_no"], row["user_name"], row["user_id"], row["created_at"])
                    )
                else:
                    cursor.execute(
                        "INSERT OR IGNORE INTO past_bookings (showtime_id, seat_no, user_name, user_id, created_at) "
                        "VALUES (?, ?, ?, ?, ?)",
                        (row["showtime_id"], row["seat_no"], row["user_name"], row["user_id"], row["created_at"])
                    )
                    
            for row in expired_rows:
                ph = "%s" if USE_POSTGRES else "?"
                cursor.execute(
                    f"DELETE FROM booked_seats WHERE showtime_id = {ph} AND seat_no = {ph}",
                    (row["showtime_id"], row["seat_no"])
                )
            db.commit()
    except Exception as e:
        db.rollback()
        print(f"Error during expired bookings cleanup: {e}")

# ─────────────────────────────────────────────────────────────────
# STARTUP: Create tables + seed initial movies
# ─────────────────────────────────────────────────────────────────
DEFAULT_CAROUSEL_IMAGES = [
    "https://res.cloudinary.com/mrfnjg37/image/upload/f_auto,q_auto/image_4158a38a_waurdj",
    "https://res.cloudinary.com/wn7rgdcj/image/upload/f_auto,q_auto/image_708cc54d_jwyiri",
    "https://res.cloudinary.com/mrfnjg37/image/upload/f_auto,q_auto/image_a5564222_nfpzrr",
    "https://res.cloudinary.com/mrfnjg37/image/upload/f_auto,q_auto/image_7cffa155_kzzyae",
]

def init_db():
    global _db_initialized
    if USE_POSTGRES:
        conn = psycopg2.connect(DATABASE_URL)
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)

        cur.execute("""
        CREATE TABLE IF NOT EXISTS movies (
            id            TEXT PRIMARY KEY,
            name          TEXT NOT NULL,
            genre         TEXT,
            language      TEXT NOT NULL,
            price         INTEGER NOT NULL,
            seats_available INTEGER NOT NULL,
            screen_no     TEXT NOT NULL,
            image_url     TEXT,
            age_rating    TEXT DEFAULT 'U'
        )""")
        conn.commit()

        # Migration: Add age_rating, duration, screening_format columns to movies table if they do not exist
        cur.execute("SELECT column_name FROM information_schema.columns WHERE table_name='movies' AND column_name='age_rating'")
        if not cur.fetchone():
            try:
                cur.execute("ALTER TABLE movies ADD COLUMN age_rating TEXT DEFAULT 'U'")
                conn.commit()
            except Exception:
                conn.rollback()

        cur.execute("SELECT column_name FROM information_schema.columns WHERE table_name='movies' AND column_name='duration'")
        if not cur.fetchone():
            try:
                cur.execute("ALTER TABLE movies ADD COLUMN duration TEXT DEFAULT '2h 30m'")
                conn.commit()
            except Exception:
                conn.rollback()

        cur.execute("SELECT column_name FROM information_schema.columns WHERE table_name='movies' AND column_name='screening_format'")
        if not cur.fetchone():
            try:
                cur.execute("ALTER TABLE movies ADD COLUMN screening_format TEXT DEFAULT '2D'")
                conn.commit()
            except Exception:
                conn.rollback()

        cur.execute("SELECT column_name FROM information_schema.columns WHERE table_name='movies' AND column_name='blocked_seats'")
        if not cur.fetchone():
            try:
                cur.execute("ALTER TABLE movies ADD COLUMN blocked_seats TEXT DEFAULT '[]'")
                conn.commit()
            except Exception:
                conn.rollback()

        # Check if booked_seats needs migration
        cur.execute("SELECT column_name FROM information_schema.columns WHERE table_name='booked_seats' AND column_name='movie_id'")
        if cur.fetchone():
            print("Migrating Postgres tables to showtimes...")
            # 1. Fetch current bookings (legacy booked_seats didn't have created_at)
            cur.execute("SELECT movie_id, seat_no, user_name, user_id FROM booked_seats")
            old_booked = cur.fetchall()

            # 2. Fetch past bookings (if it exists)
            cur.execute("SELECT column_name FROM information_schema.columns WHERE table_name='past_bookings' AND column_name='movie_id'")
            old_past = []
            if cur.fetchone():
                try:
                    cur.execute("SELECT movie_id, seat_no, user_name, user_id, created_at FROM past_bookings")
                    old_past = cur.fetchall()
                except Exception:
                    conn.rollback()
                    cur.execute("SELECT movie_id, seat_no, user_name, user_id FROM past_bookings")
                    old_past = cur.fetchall()

            # 3. Drop tables
            cur.execute("DROP TABLE IF EXISTS booked_seats")
            cur.execute("DROP TABLE IF EXISTS past_bookings")
            cur.execute("DROP TABLE IF EXISTS showtimes")
            conn.commit()

        cur.execute("""
        CREATE TABLE IF NOT EXISTS showtimes (
            id        SERIAL PRIMARY KEY,
            movie_id  TEXT NOT NULL,
            show_date TEXT NOT NULL,
            show_time TEXT NOT NULL,
            FOREIGN KEY(movie_id) REFERENCES movies(id) ON DELETE CASCADE
        )""")

        cur.execute("""
        CREATE TABLE IF NOT EXISTS booked_seats (
            showtime_id  INTEGER,
            seat_no      TEXT,
            user_name    TEXT DEFAULT 'Anonymous',
            user_id      TEXT,
            created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (showtime_id, seat_no),
            FOREIGN KEY(showtime_id) REFERENCES showtimes(id) ON DELETE CASCADE
        )""")

        cur.execute("""
        CREATE TABLE IF NOT EXISTS past_bookings (
            id           SERIAL PRIMARY KEY,
            showtime_id  INTEGER NOT NULL,
            seat_no      TEXT NOT NULL,
            user_name    TEXT DEFAULT 'Anonymous',
            user_id      TEXT,
            created_at   TIMESTAMP,
            FOREIGN KEY(showtime_id) REFERENCES showtimes(id) ON DELETE CASCADE
        )""")

        cur.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id       TEXT PRIMARY KEY,
            username TEXT UNIQUE NOT NULL,
            password TEXT NOT NULL,
            city     TEXT
        )""")

        cur.execute("""
        CREATE TABLE IF NOT EXISTS app_settings (
            setting_key   TEXT PRIMARY KEY,
            setting_value TEXT NOT NULL
        )""")
        import json as _json
        cur.execute(
            "INSERT INTO app_settings (setting_key, setting_value) VALUES (%s, %s) ON CONFLICT (setting_key) DO NOTHING",
            ("home_carousel_images", _json.dumps(DEFAULT_CAROUSEL_IMAGES))
        )
        conn.commit()

        # Seed initial movies if the table is empty
        cur.execute("SELECT COUNT(*) FROM movies")
        count_row = cur.fetchone()
        count_val = count_row[0] if isinstance(count_row, (tuple, list)) else count_row.get("count", count_row.get("COUNT(*)", count_row.get("count(*)", 0)))
        if count_val == 0:
            seed_movies = [
                ("MOV001", "Avatar", "Action Adventure Fantasy", "English", 180, 112, "IMAX 1",
                 "https://image.tmdb.org/t/p/w500/6EiRUJpuoeQPghrs3YNktfnqOVh.jpg", "UA"),
                ("MOV002", "Spectre", "Action Adventure Thriller", "English", 150, 90, "Screen B2",
                 "https://cdn.kinocheck.com/i/i68lg3r6qd.jpg", "UA"),
                ("MOV003", "Fight Club", "Action", "English", 100, 60, "Screen A1",
                 "https://m.media-amazon.com/images/M/MV5BOTgyOGQ1NDItNGU3Ny00MjU3LTg2YWEtNmEyYjBiMjI1Y2M5XkEyXkFqcGc@._V1_FMjpg_UX1000_.jpg", "A"),
                ("MOV004", "The Dark Knight Rises", "Action Crime Drama", "English", 200, 125, "Dolby Atmos",
                 "https://image.tmdb.org/t/p/w500/hr0L2aueqlP2BYUblTTjmtn1lby.jpg", "UA"),
            ]
            cur.executemany(
                "INSERT INTO movies (id, name, genre, language, price, seats_available, screen_no, image_url, age_rating) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING",
                seed_movies
            )
            conn.commit()

        # Seed showtimes for all movies
        cur.execute("SELECT id FROM movies")
        movie_ids = [r[0] if isinstance(r, (tuple, list)) else r["id"] for r in cur.fetchall()]
        for m_id in movie_ids:
            seed_default_showtimes_for_movie(cur, m_id, True)
        conn.commit()

        # If we had old bookings, re-insert them mapped to the first showtime ID of their movie
        if 'old_booked' in locals() and old_booked:
            for ob in old_booked:
                cur.execute("SELECT id FROM showtimes WHERE movie_id = %s ORDER BY id LIMIT 1", (ob["movie_id"],))
                st_row = cur.fetchone()
                st_id = st_row[0] if isinstance(st_row, (tuple, list)) else (st_row["id"] if st_row else None)
                if st_id:
                    cur.execute(
                        "INSERT INTO booked_seats (showtime_id, seat_no, user_name, user_id, created_at) "
                        "VALUES (%s, %s, %s, %s, %s) ON CONFLICT DO NOTHING",
                        (st_id, ob["seat_no"], ob["user_name"], ob["user_id"], ob.get("created_at", None))
                    )
            conn.commit()

        if 'old_past' in locals() and old_past:
            for op in old_past:
                cur.execute("SELECT id FROM showtimes WHERE movie_id = %s ORDER BY id LIMIT 1", (op["movie_id"],))
                st_row = cur.fetchone()
                st_id = st_row[0] if isinstance(st_row, (tuple, list)) else (st_row["id"] if st_row else None)
                if st_id:
                    cur.execute(
                        "INSERT INTO past_bookings (showtime_id, seat_no, user_name, user_id, created_at) "
                        "VALUES (%s, %s, %s, %s, %s)",
                        (st_id, op["seat_no"], op["user_name"], op["user_id"], op.get("created_at", None))
                    )
            conn.commit()

        conn.close()
        _db_initialized = True
        print("PostgreSQL tables ready & migrated if needed")

    else:
        try:
            conn = sqlite3.connect(DB_PATH, check_same_thread=False)
            cursor = conn.cursor()

            # Ensure movies table exists first
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS movies (
                id            TEXT PRIMARY KEY,
                name          TEXT NOT NULL,
                genre         TEXT,
                language      TEXT NOT NULL,
                price         INTEGER NOT NULL,
                seats_available INTEGER NOT NULL,
                screen_no     TEXT NOT NULL,
                image_url     TEXT,
                age_rating    TEXT DEFAULT 'U'
            )""")
            conn.commit()

            # Migration: Add age_rating column to movies table if it does not exist
            cursor.execute("PRAGMA table_info(movies)")
            cols = [col[1] for col in cursor.fetchall()]
            if "age_rating" not in cols:
                try:
                    cursor.execute("ALTER TABLE movies ADD COLUMN age_rating TEXT DEFAULT 'U'")
                    conn.commit()
                except Exception:
                    pass

            if "duration" not in cols:
                try:
                    cursor.execute("ALTER TABLE movies ADD COLUMN duration TEXT DEFAULT '2h 30m'")
                    conn.commit()
                except Exception:
                    pass

            if "screening_format" not in cols:
                try:
                    cursor.execute("ALTER TABLE movies ADD COLUMN screening_format TEXT DEFAULT '2D'")
                    conn.commit()
                except Exception:
                    pass

            if "blocked_seats" not in cols:
                try:
                    cursor.execute("ALTER TABLE movies ADD COLUMN blocked_seats TEXT DEFAULT '[]'")
                    conn.commit()
                except Exception:
                    pass

            # Check if booked_seats needs migration
            cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='booked_seats'")
            if cursor.fetchone():
                cursor.execute("PRAGMA table_info(booked_seats)")
                cols = [col[1] for col in cursor.fetchall()]
                if "movie_id" in cols:
                    print("Migrating SQLite tables to showtimes...")
                    # 1. Fetch current bookings
                    cursor.execute("SELECT movie_id, seat_no, user_name, user_id, created_at FROM booked_seats")
                    old_booked = [dict(row) if isinstance(row, dict) else {
                        "movie_id": row[0], "seat_no": row[1], "user_name": row[2], "user_id": row[3], "created_at": row[4]
                    } for row in cursor.fetchall()]

                    # 2. Fetch past bookings
                    old_past = []
                    cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='past_bookings'")
                    if cursor.fetchone():
                        cursor.execute("PRAGMA table_info(past_bookings)")
                        past_cols = [col[1] for col in cursor.fetchall()]
                        if "movie_id" in past_cols:
                            cursor.execute("SELECT movie_id, seat_no, user_name, user_id, created_at FROM past_bookings")
                            old_past = [dict(row) if isinstance(row, dict) else {
                                "movie_id": row[0], "seat_no": row[1], "user_name": row[2], "user_id": row[3], "created_at": row[4]
                            } for row in cursor.fetchall()]

                    # 3. Drop tables
                    cursor.execute("DROP TABLE IF EXISTS booked_seats")
                    cursor.execute("DROP TABLE IF EXISTS past_bookings")
                    cursor.execute("DROP TABLE IF EXISTS showtimes")
                    conn.commit()

            # Create showtimes table
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS showtimes (
                id        INTEGER PRIMARY KEY AUTOINCREMENT,
                movie_id  TEXT NOT NULL,
                show_date TEXT NOT NULL,
                show_time TEXT NOT NULL,
                FOREIGN KEY(movie_id) REFERENCES movies(id) ON DELETE CASCADE
            )""")

            # Create booked_seats with showtime_id
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS booked_seats (
                showtime_id  INTEGER,
                seat_no      TEXT,
                user_name    TEXT DEFAULT 'Anonymous',
                user_id      TEXT,
                created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (showtime_id, seat_no),
                FOREIGN KEY(showtime_id) REFERENCES showtimes(id) ON DELETE CASCADE
            )""")

            # Create past_bookings with showtime_id
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS past_bookings (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                showtime_id  INTEGER NOT NULL,
                seat_no      TEXT NOT NULL,
                user_name    TEXT DEFAULT 'Anonymous',
                user_id      TEXT,
                created_at   TIMESTAMP,
                FOREIGN KEY(showtime_id) REFERENCES showtimes(id) ON DELETE CASCADE
            )""")

            # Create users table
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id       TEXT PRIMARY KEY,
                username TEXT UNIQUE NOT NULL,
                password TEXT NOT NULL,
                city     TEXT
            )""")

            # Create app_settings table & seed home carousel images
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS app_settings (
                setting_key   TEXT PRIMARY KEY,
                setting_value TEXT NOT NULL
            )""")
            import json as _json
            cursor.execute(
                "INSERT OR IGNORE INTO app_settings (setting_key, setting_value) VALUES (?, ?)",
                ("home_carousel_images", _json.dumps(DEFAULT_CAROUSEL_IMAGES))
            )
            conn.commit()

            # Seed initial movies if the table is empty
            cursor.execute("SELECT COUNT(*) FROM movies")
            count_val = cursor.fetchone()
            count_val = count_val[0] if count_val else 0
            if count_val == 0:
                seed_movies = [
                    ("MOV001", "Avatar", "Action Adventure Fantasy", "English", 180, 112, "IMAX 1",
                     "https://image.tmdb.org/t/p/w500/6EiRUJpuoeQPghrs3YNktfnqOVh.jpg", "UA"),
                    ("MOV002", "Spectre", "Action Adventure Thriller", "English", 150, 90, "Screen B2",
                     "https://cdn.kinocheck.com/i/i68lg3r6qd.jpg", "UA"),
                    ("MOV003", "Fight Club", "Action", "English", 100, 60, "Screen A1",
                     "https://m.media-amazon.com/images/M/MV5BOTgyOGQ1NDItNGU3Ny00MjU3LTg2YWEtNmEyYjBiMjI1Y2M5XkEyXkFqcGc@._V1_FMjpg_UX1000_.jpg", "A"),
                    ("MOV004", "The Dark Knight Rises", "Action Crime Drama", "English", 200, 125, "Dolby Atmos",
                     "https://image.tmdb.org/t/p/w500/hr0L2aueqlP2BYUblTTjmtn1lby.jpg", "UA"),
                ]
                cursor.executemany(
                    "INSERT OR IGNORE INTO movies (id, name, genre, language, price, seats_available, screen_no, image_url, age_rating) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    seed_movies
                )
                conn.commit()

            # Seed showtimes for all movies
            cursor.execute("SELECT id FROM movies")
            movie_ids = [r[0] for r in cursor.fetchall()]
            for m_id in movie_ids:
                seed_default_showtimes_for_movie(cursor, m_id, False)
            conn.commit()

            # Map old bookings if they exist in locals
            if 'old_booked' in locals() and old_booked:
                for ob in old_booked:
                    cursor.execute("SELECT id FROM showtimes WHERE movie_id = ? ORDER BY id LIMIT 1", (ob["movie_id"],))
                    st_row = cursor.fetchone()
                    st_id = st_row[0] if st_row else None
                    if st_id:
                        cursor.execute(
                            "INSERT OR IGNORE INTO booked_seats (showtime_id, seat_no, user_name, user_id, created_at) "
                            "VALUES (?, ?, ?, ?, ?)",
                            (st_id, ob["seat_no"], ob["user_name"], ob["user_id"], ob["created_at"])
                        )
                conn.commit()

            if 'old_past' in locals() and old_past:
                for op in old_past:
                    cursor.execute("SELECT id FROM showtimes WHERE movie_id = ? ORDER BY id LIMIT 1", (op["movie_id"],))
                    st_row = cursor.fetchone()
                    st_id = st_row[0] if st_row else None
                    if st_id:
                        cursor.execute(
                            "INSERT INTO past_bookings (showtime_id, seat_no, user_name, user_id, created_at) "
                            "VALUES (?, ?, ?, ?, ?)",
                            (st_id, op["seat_no"], op["user_name"], op["user_id"], op["created_at"])
                        )
                conn.commit()

            conn.close()
            _db_initialized = True
            print("SQLite tables ready & migrated if needed")
        except Exception as e:
            print(f"SQLite migration error: {e}")

try:
    init_db()
except Exception as e:
    print(f"DB init error: {e}")

# ─────────────────────────────────────────────────────────────────
# ADMIN CREDENTIALS & PERSISTENCE
# ─────────────────────────────────────────────────────────────────
ADMINS = {
    "Tarun": "tarun@80",
    "Vijay": "vijay$45",
    "Ravi": "ravi!988",
    "Karthik": "karthik^9876"
}

def init_admins_table():
    global ADMINS
    try:
        defaults = [
            ("Tarun", "tarun@80", "Master Administrator", "Full Superadmin Access & System Configuration", "tarun.master@apexcinemas.com", "Master Admin"),
            ("Vijay", "vijay$45", "Senior Systems Administrator", "Full Movie Catalog, Pricing & Showtime Scheduler", "vijay.admin@apexcinemas.com", "Operations Lead"),
            ("Ravi", "ravi!988", "Operations & Bookings Administrator", "Live Seat Bookings, User Ticket Cancellations & Audit Logs", "ravi.ops@apexcinemas.com", "Floor Supervisor"),
            ("Karthik", "karthik^9876", "Screen & Seating Administrator", "Screen Specifications, IMAX 24-Col Setup & Capacity Config", "karthik.theatre@apexcinemas.com", "Technical Lead")
        ]
        if USE_POSTGRES:
            import psycopg2
            conn = psycopg2.connect(DATABASE_URL)
            cur = conn.cursor()
            cur.execute("""
            CREATE TABLE IF NOT EXISTS admin_users (
                username VARCHAR(100) PRIMARY KEY,
                password VARCHAR(255) NOT NULL,
                role VARCHAR(100) NOT NULL DEFAULT 'Administrator',
                access_level VARCHAR(255) NOT NULL DEFAULT 'System Management',
                email VARCHAR(255) DEFAULT '',
                badge VARCHAR(100) DEFAULT 'Operations',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            """)
            conn.commit()
            for uname, pwd, role, access, email, badge in defaults:
                cur.execute("""
                INSERT INTO admin_users (username, password, role, access_level, email, badge)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (username) DO NOTHING;
                """, (uname, pwd, role, access, email, badge))
            conn.commit()

            cur.execute("SELECT username, password FROM admin_users;")
            for u, p in cur.fetchall():
                ADMINS[u] = p
            conn.close()
        else:
            import sqlite3
            conn = sqlite3.connect(DB_PATH)
            cur = conn.cursor()
            cur.execute("""
            CREATE TABLE IF NOT EXISTS admin_users (
                username TEXT PRIMARY KEY,
                password TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'Administrator',
                access_level TEXT NOT NULL DEFAULT 'System Management',
                email TEXT DEFAULT '',
                badge TEXT DEFAULT 'Operations',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """)
            conn.commit()
            for uname, pwd, role, access, email, badge in defaults:
                cur.execute("""
                INSERT OR IGNORE INTO admin_users (username, password, role, access_level, email, badge)
                VALUES (?, ?, ?, ?, ?, ?)
                """, (uname, pwd, role, access, email, badge))
            conn.commit()

            cur.execute("SELECT username, password FROM admin_users")
            for u, p in cur.fetchall():
                ADMINS[u] = p
            conn.close()
    except Exception as e:
        print(f"Error initializing admin_users table: {e}")

try:
    init_admins_table()
except Exception as e:
    print(f"init_admins_table error: {e}")

# ─────────────────────────────────────────────────────────────────
# PYDANTIC SCHEMAS
# ─────────────────────────────────────────────────────────────────
class MovieBase(BaseModel):
    id: str = Field(..., json_schema_extra={"example": "MOV001"})
    name: str = Field(..., json_schema_extra={"example": "Leo"})
    genre: Optional[str] = Field(None, json_schema_extra={"example": "Action"})
    language: str = Field(..., json_schema_extra={"example": "Tamil"})
    price: int = Field(..., json_schema_extra={"example": 150})
    seats_available: int = Field(..., json_schema_extra={"example": 90})
    screen_no: str = Field(..., json_schema_extra={"example": "AUDI 2"})
    image_url: Optional[str] = Field(None, json_schema_extra={"example": "https://image.tmdb.org/t/p/w500/abc.jpg"})
    age_rating: Optional[str] = Field("U", json_schema_extra={"example": "U"})
    duration: Optional[str] = Field("2h 30m", json_schema_extra={"example": "2h 45m"})
    screening_format: Optional[str] = Field("2D", json_schema_extra={"example": "IMAX"})
    blocked_seats: Optional[List[str]] = Field(default_factory=list, json_schema_extra={"example": ["C5", "C6"]})

class MovieCreate(MovieBase):
    show_timings: Optional[str] = Field(None, json_schema_extra={"example": "02:30 PM, 06:30 PM"})

class MovieUpdate(BaseModel):
    name: Optional[str] = None
    genre: Optional[str] = None
    language: Optional[str] = None
    price: Optional[int] = None
    seats_available: Optional[int] = None
    screen_no: Optional[str] = None
    image_url: Optional[str] = None
    age_rating: Optional[str] = None
    duration: Optional[str] = None
    screening_format: Optional[str] = None
    show_timings: Optional[str] = None
    blocked_seats: Optional[List[str]] = None

class BlockedSeatsUpdateRequest(BaseModel):
    blocked_seats: List[str] = Field(default_factory=list, json_schema_extra={"example": ["C5", "C6"]})

class RecommendationResponse(BaseModel):
    title: str
    genres: str
    overview: str
    similarity_score: float

class MovieResponse(MovieBase):
    recommendations: Optional[List[RecommendationResponse]] = None

class BookSeatsRequest(BaseModel):
    user_name: str = Field(..., json_schema_extra={"example": "John Doe"})
    user_id: Optional[str] = Field(None, json_schema_extra={"example": "I001"})
    seats: List[str] = Field(..., json_schema_extra={"example": ["A1", "A2"]})

class CancelSeatRequest(BaseModel):
    seat_no: str = Field(..., json_schema_extra={"example": "A1"})

class BookingResponse(BaseModel):
    showtime_id: int
    movie_id: str
    movie_name: str
    show_date: str
    show_time: str
    seat_no: str
    price: int
    user_name: Optional[str] = Field(None, json_schema_extra={"example": "John Doe"})
    user_id: Optional[str] = Field(None, json_schema_extra={"example": "I001"})
    is_expired: bool = False

class UserCreate(BaseModel):
    username: str = Field(..., json_schema_extra={"example": "rahul"})
    password: str = Field(..., json_schema_extra={"example": "rahul123"})

class UserLogin(BaseModel):
    username: str = Field(..., json_schema_extra={"example": "rahul"})
    password: str = Field(..., json_schema_extra={"example": "rahul123"})

class UserResponse(BaseModel):
    id: str
    username: str
    city: Optional[str] = None

class AdminLogin(BaseModel):
    username: str = Field(..., json_schema_extra={"example": "Tarun"})
    password: str = Field(..., json_schema_extra={"example": "tarun@80"})

class CreateAdminRequest(BaseModel):
    username: str = Field(..., json_schema_extra={"example": "Suresh"})
    password: str = Field(..., json_schema_extra={"example": "suresh@123"})
    role: Optional[str] = Field("Operations Administrator", json_schema_extra={"example": "Operations Administrator"})
    access_level: Optional[str] = Field("Movie & Booking Operations", json_schema_extra={"example": "Full Catalog Access"})
    email: Optional[str] = Field("", json_schema_extra={"example": "suresh.admin@apexcinemas.com"})
    requester: str = Field(..., json_schema_extra={"example": "Tarun"})

class CarouselImagesUpdate(BaseModel):
    images: List[str]

# ─────────────────────────────────────────────────────────────────
# SEAT HELPERS
# ─────────────────────────────────────────────────────────────────
def is_strict_imax_format(screening_format: Optional[str]) -> bool:
    if not screening_format:
        return False
    fmt = str(screening_format).upper()
    return any(k in fmt for k in ("IMAX", "DOLBY", "P[XL]", "PXL"))

def is_4dx_format(screening_format: Optional[str]) -> bool:
    if not screening_format:
        return False
    return "4DX" in str(screening_format).upper()

def is_imax_type_format(screening_format: Optional[str], seats: Optional[int] = None) -> bool:
    if is_strict_imax_format(screening_format):
        return True
    if is_4dx_format(screening_format):
        if seats is None:
            return True
        try:
            return int(seats) > 100
        except (ValueError, TypeError):
            return True
    return False

def normalize_seat_capacity(seats: int, screening_format: Optional[str] = None) -> int:
    try:
        seats = int(seats)
    except (ValueError, TypeError):
        seats = 0
    is_strict = is_strict_imax_format(screening_format)
    if is_strict and seats <= 100:
        seats = 144
    if seats <= 0:
        return 0

    is_premium = is_imax_type_format(screening_format, seats)
    if seats > 100 or is_premium:
        if screening_format is not None and not is_premium:
            # Normal wide & lengthy layout (2D, 3D, ScreenX > 100):
            # Row A: 20 seats; Rows B-Z: 16 seats/row (4 left - 8 center - 4 right), max 420 (Row Z)
            if seats <= 20:
                return 20
            if seats >= 420:
                return 420
            rem = (seats - 20) % 16
            if rem == 0:
                return seats
            return min(420, seats + (16 - rem))
        else:
            # IMAX / 4DX / Dolby Cinema / P[XL] (or legacy default):
            # Row A: 24 seats; Rows B-R: 20 seats/row, capped at Row R = 364 seats
            if seats <= 24:
                return 24
            if seats >= 364:
                return 364
            rem = (seats - 24) % 20
            if rem == 0:
                return seats
            return min(364, seats + (20 - rem))
    else:
        # Compact vertical layout (<= 100): 10 seats per row
        rem = seats % 10
        if rem == 0:
            return seats
        return seats + (10 - rem)

def sync_existing_movie_capacities():
    """Normalize existing movies in DB so all existing screens follow the format-specific capacity rules."""
    db_gen = get_db()
    db = next(db_gen)
    try:
        cursor = get_cursor(db)
        cursor.execute("SELECT id, seats_available, screening_format FROM movies")
        rows = cursor.fetchall()
        updated = False
        for row in rows:
            mid = row["id"] if isinstance(row, dict) else row[0]
            curr_seats = row["seats_available"] if isinstance(row, dict) else row[1]
            fmt = row["screening_format"] if isinstance(row, dict) else row[2]
            norm_seats = normalize_seat_capacity(curr_seats, fmt)
            if norm_seats != curr_seats:
                cursor.execute(f"UPDATE movies SET seats_available = {PH} WHERE id = {PH}", (norm_seats, mid))
                updated = True
        if updated:
            db.commit()
    except Exception as e:
        print(f"sync_existing_movie_capacities error: {e}")
    finally:
        try:
            next(db_gen)
        except StopIteration:
            pass

sync_existing_movie_capacities()

def get_seat_names(seat_count: int, screening_format: Optional[str] = None) -> List[str]:
    seat_count = normalize_seat_capacity(seat_count, screening_format)
    rows = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    seats = []
    is_premium = is_imax_type_format(screening_format, seat_count)
    if seat_count > 100 or is_premium:
        if screening_format is not None and not is_premium:
            # Normal wide & lengthy (2D, 3D, ScreenX > 100): Row A = 20, Rows B-Z = 16/row
            row_a_seats = min(seat_count, 20)
            for c in range(row_a_seats):
                seats.append(f"A{c+1}")
            remaining = seat_count - row_a_seats
            r = 1
            while remaining > 0 and r < 26:
                row_letter = rows[r]
                row_seats = min(remaining, 16)
                for c in range(row_seats):
                    seats.append(f"{row_letter}{c+1}")
                remaining -= row_seats
                r += 1
        else:
            # IMAX / 4DX / Dolby Cinema / P[XL] (or legacy default): Row A = 24, Rows B-R = 20/row
            row_a_seats = min(seat_count, 24)
            for c in range(row_a_seats):
                seats.append(f"A{c+1}")
            remaining = seat_count - row_a_seats
            r = 1
            while remaining > 0 and r < 18:
                if r < len(rows):
                    row_letter = rows[r]
                else:
                    first = rows[(r // len(rows)) - 1]
                    second = rows[r % len(rows)]
                    row_letter = f"{first}{second}"
                row_seats = min(remaining, 20)
                for c in range(row_seats):
                    seats.append(f"{row_letter}{c+1}")
                remaining -= row_seats
                r += 1
    else:
        # Standard vertical layout (<= 100): 10 seats per row
        for i in range(seat_count):
            row_idx = i // 10
            if row_idx < len(rows):
                row = rows[row_idx]
            else:
                first = rows[(row_idx // len(rows)) - 1]
                second = rows[row_idx % len(rows)]
                row = f"{first}{second}"
            seat_num = (i % 10) + 1
            seats.append(f"{row}{seat_num}")
    return seats

def parse_blocked_seats_json(raw_val) -> List[str]:
    """Decode blocked_seats JSON column safely into an uppercase list of seat codes."""
    import json
    if not raw_val:
        return []
    if isinstance(raw_val, list):
        return [str(s).strip().upper() for s in raw_val if str(s).strip()]
    try:
        parsed = json.loads(raw_val)
        if isinstance(parsed, list):
            return [str(s).strip().upper() for s in parsed if str(s).strip()]
    except Exception:
        pass
    return []

def normalize_blocked_seats_list(seats_list: Optional[List[str]], valid_seat_set: set) -> List[str]:
    """Deduplicate, validate against auditorium seats, and sort blocked seats naturally."""
    if not seats_list:
        return []
    seen = set()
    cleaned = []
    for raw in seats_list:
        code = str(raw).strip().upper()
        if code and code in valid_seat_set and code not in seen:
            seen.add(code)
            cleaned.append(code)

    def seat_sort_key(code: str):
        m = re.match(r"^([A-Z]+)(\d+)$", code)
        if not m:
            return (0, code, 0)
        return (len(m.group(1)), m.group(1), int(m.group(2)))

    return sorted(cleaned, key=seat_sort_key)

def format_movie_row(row) -> dict:
    """Convert DB movie row into JSON-serializable dict with parsed blocked_seats."""
    d = dict(row)
    d["blocked_seats"] = parse_blocked_seats_json(d.get("blocked_seats"))
    return d

def get_active_booked_seats_for_movie(cursor, movie_id: str) -> set:
    """Return set of seat numbers currently reserved by customers across all showtimes of a movie."""
    cursor.execute(
        f"SELECT DISTINCT b.seat_no FROM booked_seats b "
        f"JOIN showtimes s ON b.showtime_id = s.id "
        f"WHERE s.movie_id = {PH}",
        (movie_id,)
    )
    rows = cursor.fetchall()
    return {r["seat_no"] if isinstance(r, dict) else r[0] for r in rows}

def get_seat_price(seat_no: str, base_price: int, seats_available: int, screening_format: Optional[str]) -> int:
    """
    Calculate seat ticket price:
    - For normal 2D and 3D halls (> 100 seats), the last 2 Classic Front Tier rows are ₹60.
    - For > 290 seats in 2D/3D, Sections 1-3 use base_price and Section 4 (last 2 rows) uses ₹60.
    - All other seats/formats use base_price.
    """
    fmt = (screening_format or "2D").strip().upper()
    if fmt not in ("2D", "3D"):
        return base_price

    norm_seats = normalize_seat_capacity(seats_available, fmt)
    if norm_seats <= 100:
        return base_price

    remaining = max(0, norm_seats - 20)
    remaining_rows = (remaining + 15) // 16 if remaining > 0 else 0
    total_rows = min(1 + remaining_rows, 26)
    if total_rows <= 5:
        return base_price

    m = re.match(r"^([A-Z]+)", str(seat_no).strip().upper())
    if not m:
        return base_price
    row_letters = m.group(1)
    if len(row_letters) != 1:
        return base_price
    row_idx = ord(row_letters) - ord("A")
    if row_idx >= (total_rows - 2):
        return 60
    return base_price

def parse_seat_input(seat_input: str) -> List[str]:
    seat_input = seat_input.upper().strip()
    if not seat_input:
        return []
    if "-" not in seat_input:
        return [seat_input]
    try:
        parts = seat_input.split("-")
        if len(parts) != 2:
            return []
        start, end = parts[0].strip(), parts[1].strip()
        start_match = re.match(r"^([A-Z]+)(\d+)$", start)
        end_match = re.match(r"^([A-Z]+)(\d+)$", end)
        if not start_match or not end_match:
            return []
        start_row, start_num = start_match.groups()
        end_row, end_num = end_match.groups()
        if start_row != end_row:
            return []
        start_num = int(start_num)
        end_num = int(end_num)
        if start_num > end_num:
            return []
        return [f"{start_row}{num}" for num in range(start_num, end_num + 1)]
    except Exception:
        return []

# ─────────────────────────────────────────────────────────────────
# STATIC FILES & ROOT
# ─────────────────────────────────────────────────────────────────
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.join(BASE_DIR, "frontend")

app.mount("/frontend", StaticFiles(directory=FRONTEND_DIR), name="frontend")

@app.get("/style.css")
def read_style():
    return FileResponse(os.path.join(FRONTEND_DIR, "style.css"), headers={"Cache-Control": "no-store, no-cache, must-revalidate"})

@app.get("/app.js")
def read_app_js():
    return FileResponse(os.path.join(FRONTEND_DIR, "app.js"), headers={"Cache-Control": "no-store, no-cache, must-revalidate"})

@app.get("/")
def read_root():
    return FileResponse(os.path.join(FRONTEND_DIR, "index.html"), headers={"Cache-Control": "no-store, no-cache, must-revalidate"})

@app.get("/apex-icon.png")
def read_apex_icon():
    return FileResponse(os.path.join(FRONTEND_DIR, "apex-icon.png"), media_type="image/png")

@app.get("/favicon.png")
def read_favicon_png():
    return FileResponse(os.path.join(FRONTEND_DIR, "favicon.png"), media_type="image/png")

@app.get("/favicon.ico")
def read_favicon_ico():
    return FileResponse(os.path.join(FRONTEND_DIR, "favicon.png"), media_type="image/png")

# ─────────────────────────────────────────────────────────────────
# ROUTES
# ─────────────────────────────────────────────────────────────────

# 1. List all movies
@app.get("/movies", response_model=List[MovieResponse])
def list_movies(db=Depends(get_db)):
    cursor = get_cursor(db)
    try:
        cursor.execute(
            "SELECT id, name, genre, language, price, seats_available, screen_no, image_url, age_rating, duration, screening_format, blocked_seats FROM movies"
        )
        rows = cursor.fetchall()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        _ensure_movies_columns(cursor, db)
        cursor.execute(
            "SELECT id, name, genre, language, price, seats_available, screen_no, image_url, age_rating, duration, screening_format, blocked_seats FROM movies"
        )
        rows = cursor.fetchall()
    return [format_movie_row(row) for row in rows]

@app.get("/movies/debug-db")
def debug_db():
    import os
    db_url = os.environ.get("DATABASE_URL")
    if not db_url:
        return {"status": "error", "message": "DATABASE_URL environment variable is not set."}
    
    masked_url = db_url.split("@")[1] if "@" in db_url else "masked"

    try:
        import psycopg2
        conn = psycopg2.connect(db_url)
        cur = conn.cursor()
        
        # 1. Fetch booked_seats schema
        cur.execute("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'booked_seats'")
        booked_seats_schema = cur.fetchall()

        # 2. Try to manually run the exact table creation to catch the error
        creation_error = None
        try:
            cur.execute("""
            CREATE TABLE IF NOT EXISTS showtimes (
                id        SERIAL PRIMARY KEY,
                movie_id  TEXT NOT NULL,
                show_date TEXT NOT NULL,
                show_time TEXT NOT NULL,
                FOREIGN KEY(movie_id) REFERENCES movies(id) ON DELETE CASCADE
            )""")
            conn.commit()
            creation_error = "No error. showtimes created successfully."
        except Exception as ce:
            conn.rollback()
            creation_error = str(ce)

        cur.execute("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'showtimes'")
        showtimes_schema = cur.fetchall()

        conn.close()
        return {
            "status": "success",
            "booked_seats_schema": booked_seats_schema,
            "showtimes_schema": showtimes_schema,
            "creation_error": creation_error,
            "masked_url": masked_url
        }
    except Exception as e:
        return {
            "status": "error",
            "message": f"Connection failed: {e}"
        }

# 2. Get movie by ID
@app.get("/movies/{movie_id}", response_model=MovieResponse)
def get_movie(movie_id: str, db=Depends(get_db)):
    cursor = get_cursor(db)
    try:
        cursor.execute(
            f"SELECT id, name, genre, language, price, seats_available, screen_no, image_url, age_rating, duration, screening_format, blocked_seats "
            f"FROM movies WHERE id = {PH}",
            (movie_id,)
        )
        row = cursor.fetchone()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        _ensure_movies_columns(cursor, db)
        cursor.execute(
            f"SELECT id, name, genre, language, price, seats_available, screen_no, image_url, age_rating, duration, screening_format, blocked_seats "
            f"FROM movies WHERE id = {PH}",
            (movie_id,)
        )
        row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Movie not found")

    movie_dict = format_movie_row(row)

    try:
        from recommender.recommendation_engine import get_recommendations
        movie_dict["recommendations"] = get_recommendations(movie_dict["name"], top_n=3)
    except Exception as e:
        movie_dict["recommendations"] = []
        print(f"Failed to fetch recommendations: {e}")

    return movie_dict

# 3. Add movie
@app.post("/movies", response_model=MovieResponse, status_code=status.HTTP_201_CREATED)
def add_movie(movie: MovieCreate, db=Depends(get_db)):
    import json
    cursor = get_cursor(db)
    cursor.execute(f"SELECT id FROM movies WHERE id = {PH}", (movie.id,))
    if cursor.fetchone():
        raise HTTPException(status_code=400, detail=f"Movie with ID {movie.id} already exists")

    try:
        movie_duration = (movie.duration or "2h 30m").strip()
        movie_format = (movie.screening_format or "2D").strip()
        seats_capacity = normalize_seat_capacity(movie.seats_available, movie_format)
        valid_seat_set = set(get_seat_names(seats_capacity, movie_format))
        cleaned_blocked = normalize_blocked_seats_list(movie.blocked_seats, valid_seat_set)
        blocked_json = json.dumps(cleaned_blocked)

        cursor.execute(
            f"INSERT INTO movies(id, name, genre, language, price, seats_available, screen_no, image_url, age_rating, duration, screening_format, blocked_seats) "
            f"VALUES ({PH}, {PH}, {PH}, {PH}, {PH}, {PH}, {PH}, {PH}, {PH}, {PH}, {PH}, {PH})",
            (movie.id, movie.name, movie.genre, movie.language,
             movie.price, seats_capacity, movie.screen_no, movie.image_url, movie.age_rating,
             movie_duration, movie_format, blocked_json)
        )
        db.commit()

        # Seed showtimes for the new movie
        import datetime
        timings = ["02:30 PM", "06:30 PM"]
        if movie.show_timings:
            timings = [t.strip() for t in movie.show_timings.split(",") if t.strip()]

        now = get_current_local_time()
        today = now.date()
        ph = "%s" if USE_POSTGRES else "?"
        for i in range(3):
            date_str = (today + datetime.timedelta(days=i)).strftime("%Y-%m-%d")
            for time_str in timings:
                cursor.execute(
                    f"INSERT INTO showtimes (movie_id, show_date, show_time) VALUES ({ph}, {ph}, {ph})",
                    (movie.id, date_str, time_str)
                )
        db.commit()
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Database error: {e}")

    # Return MovieResponse
    movie_dict = movie.model_dump()
    movie_dict["seats_available"] = seats_capacity
    movie_dict["blocked_seats"] = cleaned_blocked
    movie_dict["recommendations"] = []
    return movie_dict

# 3.1 Update movie
@app.put("/movies/{movie_id}", response_model=MovieResponse)
def update_movie(movie_id: str, movie_update: MovieUpdate, db=Depends(get_db)):
    import json
    cursor = get_cursor(db)
    cursor.execute(f"SELECT * FROM movies WHERE id = {PH}", (movie_id,))
    existing = cursor.fetchone()
    if not existing:
        raise HTTPException(status_code=404, detail="Movie not found")
    
    current = dict(existing)
    new_name = movie_update.name if movie_update.name is not None else current["name"]
    new_genre = movie_update.genre if movie_update.genre is not None else current["genre"]
    new_lang = movie_update.language if movie_update.language is not None else current["language"]
    new_price = movie_update.price if movie_update.price is not None else current["price"]
    new_format = movie_update.screening_format if movie_update.screening_format is not None else current.get("screening_format", "2D")
    new_seats = normalize_seat_capacity(movie_update.seats_available, new_format) if movie_update.seats_available is not None else current["seats_available"]
    new_screen = movie_update.screen_no if movie_update.screen_no is not None else current["screen_no"]
    new_image = movie_update.image_url if movie_update.image_url is not None else current["image_url"]
    new_rating = movie_update.age_rating if movie_update.age_rating is not None else current.get("age_rating", "U")
    new_duration = movie_update.duration if movie_update.duration is not None else current.get("duration", "2h 30m")

    valid_seat_set = set(get_seat_names(new_seats, new_format))
    raw_blocked = movie_update.blocked_seats if movie_update.blocked_seats is not None else parse_blocked_seats_json(current.get("blocked_seats"))
    cleaned_blocked = normalize_blocked_seats_list(raw_blocked, valid_seat_set)

    # Prevent blocking seats that already have active customer bookings
    active_booked = get_active_booked_seats_for_movie(cursor, movie_id)
    conflict_seats = sorted(set(cleaned_blocked) & active_booked)
    if conflict_seats:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot block seat(s) {', '.join(conflict_seats)} because they already have active customer bookings."
        )

    blocked_json = json.dumps(cleaned_blocked)

    try:
        cursor.execute(
            f"UPDATE movies SET name = {PH}, genre = {PH}, language = {PH}, price = {PH}, seats_available = {PH}, "
            f"screen_no = {PH}, image_url = {PH}, age_rating = {PH}, duration = {PH}, screening_format = {PH}, blocked_seats = {PH} "
            f"WHERE id = {PH}",
            (new_name, new_genre, new_lang, new_price, new_seats, new_screen, new_image, new_rating, new_duration, new_format, blocked_json, movie_id)
        )
        db.commit()

        # Update timings if provided
        if movie_update.show_timings:
            times_list = [t.strip() for t in movie_update.show_timings.split(",") if t.strip()]
            if times_list:
                seed_default_showtimes_for_movie(cursor, movie_id, USE_POSTGRES, times_list)
                db.commit()
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Database error while updating movie: {e}")

    cursor.execute(
        f"SELECT id, name, genre, language, price, seats_available, screen_no, image_url, age_rating, duration, screening_format, blocked_seats "
        f"FROM movies WHERE id = {PH}",
        (movie_id,)
    )
    row = cursor.fetchone()
    res_dict = format_movie_row(row)
    try:
        from recommender.recommendation_engine import get_recommendations
        res_dict["recommendations"] = get_recommendations(res_dict["name"], top_n=3)
    except Exception:
        res_dict["recommendations"] = []
    return res_dict

# 3.2 Dedicated endpoint for Admin to block or release/cancel blocked seats
@app.put("/movies/{movie_id}/blocked-seats")
def update_movie_blocked_seats(movie_id: str, request: BlockedSeatsUpdateRequest, db=Depends(get_db)):
    import json
    cursor = get_cursor(db)
    cursor.execute(f"SELECT id, seats_available, screening_format FROM movies WHERE id = {PH}", (movie_id,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Movie not found")

    fmt = row["screening_format"] if isinstance(row, dict) else row[2]
    cap = row["seats_available"] if isinstance(row, dict) else row[1]
    valid_seat_set = set(get_seat_names(cap, fmt))
    cleaned_blocked = normalize_blocked_seats_list(request.blocked_seats, valid_seat_set)

    # Prevent blocking seats already reserved by customers
    active_booked = get_active_booked_seats_for_movie(cursor, movie_id)
    conflict_seats = sorted(set(cleaned_blocked) & active_booked)
    if conflict_seats:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot block seat(s) {', '.join(conflict_seats)} because they already have active customer bookings."
        )

    try:
        cursor.execute(
            f"UPDATE movies SET blocked_seats = {PH} WHERE id = {PH}",
            (json.dumps(cleaned_blocked), movie_id)
        )
        db.commit()
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Database error updating blocked seats: {e}")

    return {"message": "Blocked seats updated successfully", "movie_id": movie_id, "blocked_seats": cleaned_blocked}

# 3.3 List active customer-booked seats across a movie's showtimes (for Admin layout conflict checks)
@app.get("/movies/{movie_id}/booked-seats")
def get_movie_booked_seats(movie_id: str, db=Depends(get_db)):
    cleanup_expired_bookings(db)
    cursor = get_cursor(db)
    cursor.execute(f"SELECT id FROM movies WHERE id = {PH}", (movie_id,))
    if not cursor.fetchone():
        raise HTTPException(status_code=404, detail="Movie not found")
    booked = sorted(get_active_booked_seats_for_movie(cursor, movie_id))
    return {"movie_id": movie_id, "booked_seats": booked}

# 4. Delete movie
@app.delete("/movies/{movie_id}")
def delete_movie(movie_id: str, db=Depends(get_db)):
    cursor = get_cursor(db)
    cursor.execute(f"SELECT id FROM movies WHERE id = {PH}", (movie_id,))
    if not cursor.fetchone():
        raise HTTPException(status_code=404, detail="Movie not found")

    try:
        # Find all showtimes for this movie
        cursor.execute(f"SELECT id FROM showtimes WHERE movie_id = {PH}", (movie_id,))
        showtime_ids = [r[0] if isinstance(r, (tuple, list)) else r["id"] for r in cursor.fetchall()]

        if showtime_ids:
            placeholders = ",".join([PH] * len(showtime_ids))
            cursor.execute(f"DELETE FROM booked_seats WHERE showtime_id IN ({placeholders})", tuple(showtime_ids))
            cursor.execute(f"DELETE FROM past_bookings WHERE showtime_id IN ({placeholders})", tuple(showtime_ids))

        cursor.execute(f"DELETE FROM showtimes WHERE movie_id = {PH}", (movie_id,))
        cursor.execute(f"DELETE FROM movies WHERE id = {PH}", (movie_id,))
        db.commit()
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Database error: {e}")

    return {"message": f"Movie {movie_id} and its associated bookings/showtimes removed successfully"}

# 4.1 Get showtimes for movie
@app.get("/movies/{movie_id}/showtimes")
def get_movie_showtimes(movie_id: str, db=Depends(get_db)):
    cursor = get_cursor(db)
    cursor.execute(f"SELECT id FROM movies WHERE id = {PH}", (movie_id,))
    if not cursor.fetchone():
        raise HTTPException(status_code=404, detail="Movie not found")

    import datetime
    now_local = get_current_local_time()
    today_local = now_local.date()

    # Fetch existing show times to determine movie timings
    cursor.execute(f"SELECT DISTINCT show_time FROM showtimes WHERE movie_id = {PH}", (movie_id,))
    timings_rows = cursor.fetchall()
    if timings_rows:
        if isinstance(timings_rows[0], (list, tuple)):
            timings = [r[0] for r in timings_rows]
        else:
            timings = [r.get("show_time", r.get("SHOW_TIME")) for r in timings_rows]
    else:
        timings = ["02:30 PM", "06:30 PM"]

    # Ensure showtimes exist for today, today+1, today+2
    ph = "%s" if USE_POSTGRES else "?"
    for i in range(3):
        date_str = (today_local + datetime.timedelta(days=i)).strftime("%Y-%m-%d")
        cursor.execute(
            f"SELECT COUNT(*) AS cnt FROM showtimes WHERE movie_id = {ph} AND show_date = {ph}",
            (movie_id, date_str)
        )
        count = cursor.fetchone()
        if isinstance(count, (list, tuple)):
            cnt = count[0]
        else:
            cnt = count.get("cnt", count.get("count", count.get("count(*)", 0)))
        if cnt == 0:
            for time_str in timings:
                cursor.execute(
                    f"INSERT INTO showtimes (movie_id, show_date, show_time) VALUES ({ph}, {ph}, {ph})",
                    (movie_id, date_str, time_str)
                )
    db.commit()

    cursor.execute(
        f"SELECT id, movie_id, show_date, show_time FROM showtimes WHERE movie_id = {PH} ORDER BY show_date ASC, show_time ASC",
        (movie_id,)
    )
    rows = cursor.fetchall()
    
    active_showtimes = []
    
    for row in rows:
        r = dict(row) if not isinstance(row, (tuple, list)) else {
            "id": row[0],
            "movie_id": row[1],
            "show_date": row[2],
            "show_time": row[3]
        }
        
        show_dt = parse_showtime_datetime(r['show_date'], r['show_time'])
        if show_dt:
            # Only include showtimes that are in the future or currently starting
            if show_dt >= now_local:
                active_showtimes.append((show_dt, r))
        else:
            print(f"Error parsing showtime: {r['show_date']} {r['show_time']}")
            active_showtimes.append((datetime.datetime.max, r))
            
    # Sort chronologically by the parsed datetime
    active_showtimes.sort(key=lambda x: x[0])
    
    return [item[1] for item in active_showtimes]

# 5. View seats for a showtime
@app.get("/showtimes/{showtime_id}/seats")
def get_showtime_seats(showtime_id: int, db=Depends(get_db)):
    cleanup_expired_bookings(db)
    cursor = get_cursor(db)

    # Fetch showtime and movie information
    cursor.execute(
        f"SELECT s.id as showtime_id, s.movie_id, s.show_date, s.show_time, m.seats_available, m.price, m.name as movie_name, m.screening_format, m.blocked_seats "
        f"FROM showtimes s JOIN movies m ON s.movie_id = m.id WHERE s.id = {PH}",
        (showtime_id,)
    )
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Showtime not found")

    movie_id = row["movie_id"]
    fmt = row.get("screening_format") if isinstance(row, dict) else row["screening_format"]
    seat_count = normalize_seat_capacity(row["seats_available"], fmt)
    show_date = row["show_date"]
    show_time = row["show_time"]

    seat_names = get_seat_names(seat_count, fmt)
    valid_seat_set = set(seat_names)
    blocked_list = normalize_blocked_seats_list(parse_blocked_seats_json(row.get("blocked_seats") if isinstance(row, dict) else row["blocked_seats"]), valid_seat_set)
    blocked_set = set(blocked_list)

    cursor.execute(f"SELECT seat_no FROM booked_seats WHERE showtime_id = {PH}", (showtime_id,))
    booked_rows = cursor.fetchall()
    booked_seats = {r["seat_no"] for r in booked_rows}

    seat_map = {seat: (seat in booked_seats) for seat in seat_names}
    unavailable_count = len(booked_seats | blocked_set)

    return {
        "showtime_id": showtime_id,
        "movie_id": movie_id,
        "movie_name": row["movie_name"],
        "price": row["price"],
        "show_date": show_date,
        "show_time": show_time,
        "total_seats": seat_count,
        "booked_count": len(booked_seats),
        "blocked_count": len(blocked_list),
        "available_count": max(0, seat_count - unavailable_count),
        "blocked_seats": blocked_list,
        "seats": seat_map
    }

# 5.1 View seats for a movie (Legacy)
@app.get("/movies/{movie_id}/seats")
def get_movie_seats(movie_id: str, db=Depends(get_db)):
    cleanup_expired_bookings(db)
    cursor = get_cursor(db)

    cursor.execute(f"SELECT id FROM movies WHERE id = {PH}", (movie_id,))
    if not cursor.fetchone():
        raise HTTPException(status_code=404, detail="Movie not found")

    cursor.execute(f"SELECT id FROM showtimes WHERE movie_id = {PH} ORDER BY id LIMIT 1", (movie_id,))
    st_row = cursor.fetchone()
    if not st_row:
        raise HTTPException(status_code=404, detail="No showtimes found for this movie")

    st_id = st_row["id"] if "id" in st_row else st_row[0]
    return get_showtime_seats(st_id, db)

# 6. Book seats for a showtime
@app.post("/showtimes/{showtime_id}/book")
def book_seats(showtime_id: int, request: BookSeatsRequest, db=Depends(get_db)):
    cleanup_expired_bookings(db)
    cursor = get_cursor(db)

    cursor.execute(
        f"SELECT s.movie_id, m.seats_available, m.screening_format, m.blocked_seats, m.price "
        f"FROM showtimes s JOIN movies m ON s.movie_id = m.id WHERE s.id = {PH}",
        (showtime_id,)
    )
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Showtime not found")

    movie_id = row["movie_id"]
    base_price = row.get("price", 0) if isinstance(row, dict) else row["price"]
    fmt = row.get("screening_format") if isinstance(row, dict) else row["screening_format"]
    seat_count = normalize_seat_capacity(row["seats_available"], fmt)
    valid_seats = set(get_seat_names(seat_count, fmt))
    blocked_set = set(normalize_blocked_seats_list(parse_blocked_seats_json(row.get("blocked_seats") if isinstance(row, dict) else row["blocked_seats"]), valid_seats))

    requested_seats = []
    for item in request.seats:
        expanded = parse_seat_input(item)
        if not expanded:
            raise HTTPException(status_code=400, detail=f"Invalid seat format or range: {item}")
        requested_seats.extend(expanded)

    if not requested_seats:
        raise HTTPException(status_code=400, detail="No seats requested")
    if len(requested_seats) > 10:
        raise HTTPException(
            status_code=400,
            detail="Disclaimer: You can only book up to 10 tickets at a time. To book more, please complete the payment for these first 10 tickets."
        )
    if len(requested_seats) != len(set(requested_seats)):
        raise HTTPException(status_code=400, detail="Duplicate seats in booking request")

    for seat in requested_seats:
        if seat not in valid_seats:
            raise HTTPException(status_code=400, detail=f"Seat {seat} is not valid for this movie")
        if seat in blocked_set:
            raise HTTPException(status_code=400, detail=f"Seat {seat} is blocked by theatre management and cannot be booked")

    cursor.execute(f"SELECT seat_no FROM booked_seats WHERE showtime_id = {PH}", (showtime_id,))
    already_booked = {r["seat_no"] for r in cursor.fetchall()}

    conflicts = [s for s in requested_seats if s in already_booked]
    if conflicts:
        raise HTTPException(status_code=400, detail=f"Seats already reserved: {', '.join(conflicts)}")

    try:
        for seat in requested_seats:
            if USE_POSTGRES:
                cursor.execute(
                    "INSERT INTO booked_seats(showtime_id, seat_no, user_name, user_id, created_at) "
                    "VALUES (%s, %s, %s, %s, NOW())",
                    (showtime_id, seat, request.user_name, request.user_id)
                )
            else:
                cursor.execute(
                    "INSERT INTO booked_seats(showtime_id, seat_no, user_name, user_id, created_at) "
                    "VALUES (?, ?, ?, ?, datetime('now'))",
                    (showtime_id, seat, request.user_name, request.user_id)
                )
        db.commit()
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Database error during booking: {e}")

    total_price = sum(get_seat_price(s, base_price, seat_count, fmt) for s in requested_seats)
    return {
        "message": "Booking successful",
        "showtime_id": showtime_id,
        "movie_id": movie_id,
        "booked_seats": requested_seats,
        "total_price": total_price
    }

# 6.1 Book seats (Legacy)
@app.post("/movies/{movie_id}/book")
def legacy_book_seats(movie_id: str, request: BookSeatsRequest, db=Depends(get_db)):
    cursor = get_cursor(db)
    cursor.execute(f"SELECT id FROM showtimes WHERE movie_id = {PH} ORDER BY id LIMIT 1", (movie_id,))
    st_row = cursor.fetchone()
    if not st_row:
        raise HTTPException(status_code=404, detail="No showtimes found for this movie")
    st_id = st_row["id"] if "id" in st_row else st_row[0]
    return book_seats(st_id, request, db)

# 7. Cancel booking for a showtime
@app.get("/showtimes/{showtime_id}/cancel")
@app.post("/showtimes/{showtime_id}/cancel")
def cancel_seats(showtime_id: int, request: CancelSeatRequest, db=Depends(get_db)):
    cursor = get_cursor(db)
    seat_no = request.seat_no.upper().strip()

    cursor.execute(
        f"SELECT b.showtime_id, s.show_date, s.show_time, m.price, m.seats_available, m.screening_format "
        f"FROM booked_seats b "
        f"JOIN showtimes s ON b.showtime_id = s.id "
        f"JOIN movies m ON s.movie_id = m.id "
        f"WHERE b.showtime_id = {PH} AND b.seat_no = {PH}",
        (showtime_id, seat_no)
    )
    row = cursor.fetchone()
    if not row:
        raise HTTPException(
            status_code=404,
            detail=f"No booking found for Showtime {showtime_id} and Seat {seat_no}"
        )

    r = dict(row) if not isinstance(row, (tuple, list)) else {
        "showtime_id": row[0],
        "show_date": row[1],
        "show_time": row[2],
        "price": row[3],
        "seats_available": row[4],
        "screening_format": row[5]
    }

    import datetime
    now = get_current_local_time()
    try:
        show_dt = parse_showtime_datetime(r['show_date'], r['show_time'])
        if show_dt and show_dt - datetime.timedelta(hours=1) < now:
            raise HTTPException(
                status_code=400,
                detail="Cannot cancel tickets within 1 hour of the show start time"
            )
    except HTTPException:
        raise
    except Exception as parse_err:
        print(f"Error parsing showtime in cancel_seats: {parse_err}")

    try:
        cursor.execute(
            f"DELETE FROM booked_seats WHERE showtime_id = {PH} AND seat_no = {PH}",
            (showtime_id, seat_no)
        )
        db.commit()
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Database error during cancellation: {e}")

    price = get_seat_price(seat_no, r.get("price", 0), r.get("seats_available", 0), r.get("screening_format"))
    refund_amount = max(0, price - 40)
    return {
        "message": f"Booking cancelled successfully. Refund of ₹{refund_amount} processed after ₹40 deduction.",
        "showtime_id": showtime_id,
        "seat_no": seat_no,
        "original_price": price,
        "deduction": 40,
        "refund_amount": refund_amount
    }

# 7.1 Cancel booking (Legacy)
@app.post("/movies/{movie_id}/cancel")
def legacy_cancel_seats(movie_id: str, request: CancelSeatRequest, db=Depends(get_db)):
    cursor = get_cursor(db)
    cursor.execute(f"SELECT id FROM showtimes WHERE movie_id = {PH} ORDER BY id LIMIT 1", (movie_id,))
    st_row = cursor.fetchone()
    if not st_row:
        raise HTTPException(status_code=404, detail="No showtimes found for this movie")
    st_id = st_row["id"] if "id" in st_row else st_row[0]
    return cancel_seats(st_id, request, db)

# 8. View bookings
@app.get("/bookings", response_model=List[BookingResponse])
def get_bookings(user_name: Optional[str] = None, user_id: Optional[str] = None, db=Depends(get_db)):
    cleanup_expired_bookings(db)
    cursor = get_cursor(db)
    
    # 1. Fetch Active Bookings
    query_active = (
        "SELECT b.showtime_id, s.movie_id, m.name as movie_name, s.show_date, s.show_time, "
        "       b.seat_no, b.user_name, b.user_id, m.price, m.seats_available, m.screening_format "
        "FROM booked_seats b "
        "JOIN showtimes s ON b.showtime_id = s.id "
        "JOIN movies m ON s.movie_id = m.id"
    )
    
    params = []
    if user_id:
        query_active += f" WHERE b.user_id = {PH}"
        params.append(user_id)
    elif user_name:
        query_active += f" WHERE b.user_name = {PH}"
        params.append(user_name)
        
    cursor.execute(query_active, tuple(params))
    active_rows = [dict(row) for row in cursor.fetchall()]
    
    import datetime
    now = get_current_local_time()
    
    final_active = []
    final_past = []
    for r in active_rows:
        r["price"] = get_seat_price(r["seat_no"], r.get("price", 0), r.get("seats_available", 0), r.get("screening_format"))
        show_date_str = r["show_date"]
        show_time_str = r["show_time"]
        try:
            show_dt = parse_showtime_datetime(show_date_str, show_time_str)
            if show_dt and show_dt < now:
                r["is_expired"] = True
                final_past.append(r)
            else:
                r["is_expired"] = False
                final_active.append(r)
        except Exception as parse_err:
            print(f"Error parsing showtime in get_bookings: {parse_err}")
            r["is_expired"] = False
            final_active.append(r)

    # 2. Fetch Past/Expired Bookings
    query_past = (
        "SELECT b.showtime_id, s.movie_id, m.name as movie_name, s.show_date, s.show_time, "
        "       b.seat_no, b.user_name, b.user_id, m.price, m.seats_available, m.screening_format "
        "FROM past_bookings b "
        "JOIN showtimes s ON b.showtime_id = s.id "
        "JOIN movies m ON s.movie_id = m.id"
    )
    
    if user_id:
        query_past += f" WHERE b.user_id = {PH}"
    elif user_name:
        query_past += f" WHERE b.user_name = {PH}"
        
    cursor.execute(query_past, tuple(params))
    past_rows = [dict(row) for row in cursor.fetchall()]
    for r in past_rows:
        r["price"] = get_seat_price(r["seat_no"], r.get("price", 0), r.get("seats_available", 0), r.get("screening_format"))
        r["is_expired"] = True

    return final_active + final_past + past_rows

# 9. Register user
@app.post("/users/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
def register_user(user: UserCreate, db=Depends(get_db)):
    cursor = get_cursor(db)
    cursor.execute(f"SELECT 1 FROM users WHERE username = {PH}", (user.username,))
    if cursor.fetchone():
        raise HTTPException(status_code=400, detail=f"Username '{user.username}' already exists")

    try:
        cursor.execute("SELECT id FROM users")
        ids = cursor.fetchall()
        max_num = 0
        for row in ids:
            uid = row["id"]
            if uid and uid.startswith("I"):
                try:
                    num = int(uid[1:])
                    if num > max_num:
                        max_num = num
                except ValueError:
                    pass
        new_uid = f"I{max_num + 1:03d}"

        cursor.execute(
            f"INSERT INTO users (id, username, password, city) VALUES ({PH}, {PH}, {PH}, {PH})",
            (new_uid, user.username, user.password, "Not Specified")
        )
        db.commit()
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Database error during registration: {e}")

    return {"id": new_uid, "username": user.username, "city": "Not Specified"}

# 10. Login user
@app.post("/users/login")
def login_user(user: UserLogin, db=Depends(get_db)):
    cursor = get_cursor(db)
    cursor.execute(
        f"SELECT id, username, password FROM users WHERE username = {PH}",
        (user.username,)
    )
    db_user = cursor.fetchone()
    stored_password = db_user["password"] if db_user else None

    if not db_user or stored_password != user.password:
        raise HTTPException(status_code=401, detail="Invalid username or password")

    uid = db_user["id"]
    uname = db_user["username"]
    return {"message": "Login successful", "id": uid, "username": uname}

# 11. Login admin
@app.post("/admins/login")
def login_admin(admin: AdminLogin, db=Depends(get_db)):
    raw_uname = (admin.username or "").strip()
    pwd = (admin.password or "").strip()
    if not raw_uname or not pwd:
        raise HTTPException(status_code=400, detail="Username and password are required")

    close_db = False
    if not hasattr(db, "cursor"):
        if USE_POSTGRES:
            import psycopg2
            db = psycopg2.connect(DATABASE_URL)
        else:
            import sqlite3
            db = sqlite3.connect(DB_PATH)
            db.row_factory = lowercase_dict_factory
        close_db = True

    try:
        cursor = get_cursor(db)
        ph = "%s" if USE_POSTGRES else "?"
        
        # Ensure admin_users table exists and query directly
        row = None
        try:
            cursor.execute(f"SELECT username, password, role FROM admin_users WHERE LOWER(TRIM(username)) = LOWER({ph})", (raw_uname,))
            row = cursor.fetchone()
        except Exception:
            init_admins_table()
            cursor.execute(f"SELECT username, password, role FROM admin_users WHERE LOWER(TRIM(username)) = LOWER({ph})", (raw_uname,))
            row = cursor.fetchone()

        if row:
            stored_pwd = row["password"] if "password" in row else row[1]
            actual_uname = row["username"] if "username" in row else row[0]
            role = row["role"] if "role" in row else (row[2] if len(row) > 2 else "Administrator")
            if stored_pwd == pwd:
                ADMINS[actual_uname] = stored_pwd
                return {
                    "message": "Admin login successful",
                    "username": actual_uname,
                    "role": role
                }
            else:
                raise HTTPException(status_code=401, detail="Invalid admin username or password")

        # Fallback to ADMINS dict (case-insensitive)
        for k, v in ADMINS.items():
            if k.strip().lower() == raw_uname.lower() and v.strip() == pwd:
                return {
                    "message": "Admin login successful",
                    "username": k,
                    "role": "Master Administrator" if k.lower() == "tarun" else "Administrator"
                }

        raise HTTPException(status_code=401, detail="Invalid admin username or password")
    finally:
        if close_db:
            try:
                db.close()
            except Exception:
                pass

# 12. Master Admin Overview (Restricted strictly to Tarun)
@app.get("/admins/overview")
def get_admins_overview(requester: str = "", db=Depends(get_db)):
    if requester.strip().lower() != "tarun":
        raise HTTPException(
            status_code=403,
            detail="Access restricted: Only Master Administrator 'Tarun' is authorized to view administrator details."
        )
    
    close_db = False
    if not hasattr(db, "cursor"):
        if USE_POSTGRES:
            import psycopg2
            db = psycopg2.connect(DATABASE_URL)
        else:
            import sqlite3
            db = sqlite3.connect(DB_PATH)
            db.row_factory = lowercase_dict_factory
        close_db = True

    try:
        cursor = get_cursor(db)
        ph = "%s" if USE_POSTGRES else "?"
        cursor.execute(f"SELECT username, password, role, access_level, email, badge, created_at FROM admin_users WHERE LOWER(username) != 'tarun' ORDER BY created_at ASC")
        rows = cursor.fetchall()

        result = []
        for r in rows:
            result.append({
                "username": r["username"] if "username" in r else r[0],
                "password": r["password"] if "password" in r else r[1],
                "role": r["role"] if "role" in r else r[2],
                "access_level": r["access_level"] if "access_level" in r else r[3],
                "email": r["email"] if "email" in r else r[4],
                "badge": r["badge"] if "badge" in r else r[5],
                "status": "Active"
            })
        return result
    finally:
        if close_db:
            try:
                db.close()
            except Exception:
                pass

# 13. Create New Administrator (Restricted strictly to Tarun)
@app.post("/admins/create", status_code=status.HTTP_201_CREATED)
def create_admin(req: CreateAdminRequest, db=Depends(get_db)):
    if req.requester.strip().lower() != "tarun":
        raise HTTPException(status_code=403, detail="Access denied: Only Master Admin Tarun can add administrators.")
    
    uname = req.username.strip()
    pwd = req.password.strip()
    if not uname or not pwd:
        raise HTTPException(status_code=400, detail="Administrator username and password are required.")
    
    if len(pwd) < 4:
        raise HTTPException(status_code=400, detail="Password must be at least 4 characters long.")

    close_db = False
    if not hasattr(db, "cursor"):
        if USE_POSTGRES:
            import psycopg2
            db = psycopg2.connect(DATABASE_URL)
        else:
            import sqlite3
            db = sqlite3.connect(DB_PATH)
            db.row_factory = lowercase_dict_factory
        close_db = True

    try:
        cursor = get_cursor(db)
        ph = "%s" if USE_POSTGRES else "?"
        cursor.execute(f"SELECT username FROM admin_users WHERE LOWER(username) = LOWER({ph})", (uname,))
        if cursor.fetchone():
            raise HTTPException(status_code=400, detail=f"Administrator '{uname}' already exists.")

        email = req.email.strip() or f"{uname.lower()}.admin@apexcinemas.com"
        role = req.role.strip() or "System Administrator"
        access = req.access_level.strip() or "General Cinema & Showtime Operations"

        cursor.execute(
            f"INSERT INTO admin_users (username, password, role, access_level, email, badge) VALUES ({ph}, {ph}, {ph}, {ph}, {ph}, {ph})",
            (uname, pwd, role, access, email, "Staff Admin")
        )
        db.commit()

        # Sync in-memory credentials dict
        ADMINS[uname] = pwd

        return {"message": f"Administrator '{uname}' created successfully.", "username": uname}
    finally:
        if close_db:
            try:
                db.close()
            except Exception:
                pass

# 14. Delete Administrator (Restricted strictly to Tarun)
@app.delete("/admins/{username}")
def delete_admin(username: str, requester: str = "", db=Depends(get_db)):
    if requester.strip().lower() != "tarun":
        raise HTTPException(status_code=403, detail="Access denied: Only Master Admin Tarun can delete administrators.")
    if username.strip().lower() == "tarun":
        raise HTTPException(status_code=400, detail="Cannot delete Master Administrator Tarun.")
    
    close_db = False
    if not hasattr(db, "cursor"):
        if USE_POSTGRES:
            import psycopg2
            db = psycopg2.connect(DATABASE_URL)
        else:
            import sqlite3
            db = sqlite3.connect(DB_PATH)
            db.row_factory = lowercase_dict_factory
        close_db = True

    try:
        cursor = get_cursor(db)
        ph = "%s" if USE_POSTGRES else "?"
        cursor.execute(f"DELETE FROM admin_users WHERE LOWER(username) = LOWER({ph})", (username,))
        db.commit()

        for k in list(ADMINS.keys()):
            if k.lower() == username.lower():
                del ADMINS[k]

        return {"message": f"Administrator '{username}' removed successfully."}
    finally:
        if close_db:
            try:
                db.close()
            except Exception:
                pass

# 15. Home Slideshow Carousel Images (Readable by all, editable by any Admin)
def _ensure_app_settings_table(cursor, conn):
    import json as _json
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS app_settings (
        setting_key   TEXT PRIMARY KEY,
        setting_value TEXT NOT NULL
    )""")
    ph = "%s" if USE_POSTGRES else "?"
    if USE_POSTGRES:
        cursor.execute(
            f"INSERT INTO app_settings (setting_key, setting_value) VALUES ({ph}, {ph}) ON CONFLICT (setting_key) DO NOTHING",
            ("home_carousel_images", _json.dumps(DEFAULT_CAROUSEL_IMAGES))
        )
    else:
        cursor.execute(
            f"INSERT OR IGNORE INTO app_settings (setting_key, setting_value) VALUES ({ph}, {ph})",
            ("home_carousel_images", _json.dumps(DEFAULT_CAROUSEL_IMAGES))
        )
    conn.commit()

@app.get("/carousel")
def get_carousel_images(db=Depends(get_db)):
    import json as _json
    close_db = False
    if not hasattr(db, "cursor"):
        if USE_POSTGRES:
            import psycopg2
            db = psycopg2.connect(DATABASE_URL)
        else:
            import sqlite3
            db = sqlite3.connect(DB_PATH)
            db.row_factory = lowercase_dict_factory
        close_db = True

    try:
        cursor = get_cursor(db)
        _ensure_app_settings_table(cursor, db)
        ph = "%s" if USE_POSTGRES else "?"
        cursor.execute(f"SELECT setting_value FROM app_settings WHERE setting_key = {ph}", ("home_carousel_images",))
        row = cursor.fetchone()
        raw_val = row["setting_value"] if isinstance(row, dict) else (row[0] if row else None)
        images = DEFAULT_CAROUSEL_IMAGES[:]
        if raw_val:
            try:
                parsed = _json.loads(raw_val)
                if isinstance(parsed, list):
                    valid = [str(u).strip() for u in parsed if str(u).strip()]
                    if valid:
                        images = valid
            except Exception:
                pass
        return {"images": images}
    finally:
        if close_db:
            try:
                db.close()
            except Exception:
                pass

@app.put("/carousel")
def update_carousel_images(payload: CarouselImagesUpdate, db=Depends(get_db)):
    import json as _json
    cleaned: List[str] = []
    for url in payload.images:
        u = str(url).strip()
        if not u:
            continue
        if not (u.startswith("http://") or u.startswith("https://") or u.startswith("/")):
            raise HTTPException(
                status_code=400,
                detail=f"Invalid image URL '{u}'. Must start with https://, http://, or /."
            )
        cleaned.append(u)

    if not cleaned:
        raise HTTPException(status_code=400, detail="At least 1 valid slideshow image URL is required.")
    if len(cleaned) > 12:
        raise HTTPException(status_code=400, detail="Maximum 12 slideshow images are allowed.")

    close_db = False
    if not hasattr(db, "cursor"):
        if USE_POSTGRES:
            import psycopg2
            db = psycopg2.connect(DATABASE_URL)
        else:
            import sqlite3
            db = sqlite3.connect(DB_PATH)
            db.row_factory = lowercase_dict_factory
        close_db = True

    try:
        cursor = get_cursor(db)
        _ensure_app_settings_table(cursor, db)
        ph = "%s" if USE_POSTGRES else "?"
        serialized = _json.dumps(cleaned)
        if USE_POSTGRES:
            cursor.execute(
                f"INSERT INTO app_settings (setting_key, setting_value) VALUES ({ph}, {ph}) "
                f"ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value",
                ("home_carousel_images", serialized)
            )
        else:
            cursor.execute(
                f"INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ({ph}, {ph})",
                ("home_carousel_images", serialized)
            )
        db.commit()
        return {"message": "Home slideshow images updated successfully.", "images": cleaned}
    finally:
        if close_db:
            try:
                db.close()
            except Exception:
                pass

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)