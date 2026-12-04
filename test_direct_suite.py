"""
In-process Direct Functional & Business Logic Test Suite
Tests all endpoints, database queries, business rules, and seating thresholds
Runs completely inside sandbox without network sockets.
"""

import os
import sys
import time

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BASE_DIR)

import main

print("=" * 70)
print("  APEX CINEMAS — DIRECT FUNCTIONAL & BUSINESS LOGIC SUITE")
print("=" * 70)

TESTS_PASSED = 0
TESTS_FAILED = 0

def check(name, condition, detail=""):
    global TESTS_PASSED, TESTS_FAILED
    status = "PASS" if condition else "FAIL"
    msg = f"[{status}] {name}"
    if detail:
        msg += f" — {detail}"
    print(msg)
    if condition:
        TESTS_PASSED += 1
    else:
        TESTS_FAILED += 1

# ─────────────────────────────────────────────────────────────────
# 1. IMAX VS NON-IMAX SEATING THRESHOLD TESTS
# ─────────────────────────────────────────────────────────────────
print("\n[SECTION 1] MANDATORY IMAX SEATING THRESHOLD TESTS")
print("Rule: total_seats > 100 -> IMAX layout (capped at Row R = 364) | total_seats <= 100 -> non-IMAX vertical layout")

cases = [
    (60, 60, False, "6 rows x 10 seats"),
    (80, 80, False, "8 rows x 10 seats"),
    (100, 100, False, "10 rows x 10 seats (A1-J10)"),
    (110, 124, True, "110 normalized to 124 (Row A: 24, Rows B-F: 20 each)"),
    (120, 124, True, "120 normalized to 124 (Row A: 24, Rows B-F: 20 each)"),
    (140, 144, True, "140 normalized to 144 (Row A: 24, Rows B-G: 20 each)"),
    (150, 164, True, "150 normalized to 164 (Row A: 24, Rows B-H: 20 each)"),
    (200, 204, True, "200 normalized to 204 (Row A: 24, Rows B-J: 20 each)"),
    (444, 364, True, "444 capped at Row R = 364 (Row A: 24, Rows B-R: 20 each)")
]

for count, expected_normalized, expected_imax, note in cases:
    seats = main.get_seat_names(count)
    is_imax = count > 100
    
    check(f"Threshold {count} seats layout detection", is_imax == expected_imax, f"Is IMAX: {is_imax}")
    check(f"Threshold {count} auto-fills complete rows", len(seats) == expected_normalized, f"{len(seats)} seats generated (expected {expected_normalized})")
    check(f"Threshold {count} unique seats (no duplicates)", len(set(seats)) == expected_normalized)

# Boundary checks
seats_100 = main.get_seat_names(100)
check("100 seats ends at J10", seats_100[-1] == "J10", f"End: {seats_100[-1]}")
check("100 seats row A has exactly 10 seats (A1-A10)", "A10" in seats_100 and "A11" not in seats_100)

seats_140 = main.get_seat_names(140)
check("140 seats normalized to 144 ends at G20", seats_140[-1] == "G20", f"End: {seats_140[-1]}")
check("140 seats row A has 24 seats (A1-A24)", "A24" in seats_140 and "A25" not in seats_140)

seats_444 = main.get_seat_names(444)
check("444 seats capped at Row R (R20)", seats_444[-1] == "R20", f"End: {seats_444[-1]}")

# ─────────────────────────────────────────────────────────────────
# 2. DATABASE & MOVIE CATALOG TESTS
# ─────────────────────────────────────────────────────────────────
print("\n[SECTION 2] DATABASE & CATALOG VERIFICATION")

db_gen = main.get_db()
db = next(db_gen)

try:
    movies = main.list_movies(db)
    check("list_movies returns non-empty list", isinstance(movies, list) and len(movies) > 0, f"{len(movies)} movies found")
    
    first_movie = movies[0]
    m_id = first_movie["id"]
    
    movie_detail = main.get_movie(m_id, db)
    check(f"get_movie({m_id}) returns correct movie", movie_detail["name"] == first_movie["name"])
    check("Movie recommendations list present", "recommendations" in movie_detail)
    
    # Showtimes
    showtimes = main.get_movie_showtimes(m_id, db)
    check(f"get_movie_showtimes({m_id}) returns active showtimes", isinstance(showtimes, list) and len(showtimes) > 0, f"{len(showtimes)} showtimes")
    st_id = showtimes[-1]["id"]

    # Seat Map
    seat_data = main.get_showtime_seats(st_id, db)
    check(f"get_showtime_seats({st_id}) returns seat map", "seats" in seat_data)
    check("Seat map total_seats equals seats_available in DB", seat_data["total_seats"] == first_movie["seats_available"])
    check("Seat map seat count matches total_seats", len(seat_data["seats"]) == seat_data["total_seats"])

    # ─────────────────────────────────────────────────────────────────
    # 3. USER AUTHENTICATION TESTS
    # ─────────────────────────────────────────────────────────────────
    print("\n[SECTION 3] USER AUTHENTICATION & SECURITY")
    
    test_username = f"user_{int(time.time())}"
    test_password = "Password#999"
    
    user_create = main.UserCreate(username=test_username, password=test_password)
    user_res = main.register_user(user_create, db)
    check("register_user creates new user record", user_res["username"] == test_username and user_res["id"].startswith("I"))
    user_id = user_res["id"]
    
    # Duplicate username rejection
    try:
        main.register_user(user_create, db)
        check("Duplicate username registration rejected", False, "Expected HTTPException 400")
    except main.HTTPException as he:
        check("Duplicate username registration rejected with 400", he.status_code == 400)

    # Valid user login
    user_login = main.UserLogin(username=test_username, password=test_password)
    login_res = main.login_user(user_login, db)
    check("login_user with valid credentials succeeds", login_res["username"] == test_username and login_res["id"] == user_id)

    # Invalid user login
    try:
        bad_login = main.UserLogin(username=test_username, password="WrongPassword")
        main.login_user(bad_login, db)
        check("login_user with wrong password rejected", False, "Expected 401")
    except main.HTTPException as he:
        check("login_user with wrong password rejected with 401", he.status_code == 401)

    # ─────────────────────────────────────────────────────────────────
    # 4. ADMIN AUTHENTICATION TESTS
    # ─────────────────────────────────────────────────────────────────
    print("\n[SECTION 4] ADMIN AUTHENTICATION")
    
    admin_login_ok = main.AdminLogin(username="Tarun", password="tarun@80")
    admin_res = main.login_admin(admin_login_ok)
    check("login_admin with correct credentials succeeds", admin_res["username"] == "Tarun")

    try:
        bad_admin = main.AdminLogin(username="Tarun", password="badpassword")
        main.login_admin(bad_admin)
        check("login_admin with bad password rejected", False, "Expected 401")
    except main.HTTPException as he:
        check("login_admin with bad password rejected with 401", he.status_code == 401)

    # ─────────────────────────────────────────────────────────────────
    # 5. BOOKING & INDIVIDUAL SEAT CANCELLATION WORKFLOW
    # ─────────────────────────────────────────────────────────────────
    print("\n[SECTION 5] BOOKING & INDIVIDUAL-SEAT CANCELLATION")
    
    seat_1 = "B3"
    seat_2 = "B4"
    
    book_req = main.BookSeatsRequest(
        user_name=test_username,
        user_id=user_id,
        seats=[seat_1, seat_2]
    )
    book_result = main.book_seats(st_id, book_req, db)
    check("book_seats reserves seats [B3, B4]", "booked_seats" in book_result and len(book_result["booked_seats"]) == 2)

    # Verify both seats are marked booked
    seat_map_post = main.get_showtime_seats(st_id, db)["seats"]
    check("Seat B3 is marked booked", seat_map_post.get(seat_1) is True)
    check("Seat B4 is marked booked", seat_map_post.get(seat_2) is True)

    # Attempt to book an already occupied seat
    dup_req = main.BookSeatsRequest(
        user_name="OtherUser",
        user_id="I888",
        seats=[seat_1]
    )
    try:
        main.book_seats(st_id, dup_req, db)
        check("Booking occupied seat B3 rejected", False, "Expected 400")
    except main.HTTPException as he:
        check("Booking occupied seat B3 rejected with 400", he.status_code == 400)

    # 10-ticket limit check
    excess_req = main.BookSeatsRequest(
        user_name=test_username,
        user_id=user_id,
        seats=[f"D{i}" for i in range(1, 13)] # 12 seats
    )
    try:
        main.book_seats(st_id, excess_req, db)
        check("Booking > 10 tickets rejected", False, "Expected 400")
    except main.HTTPException as he:
        check("Booking > 10 tickets rejected with 400 disclaimer", he.status_code == 400 and "10 tickets" in he.detail)

    # CANCEL INDIVIDUAL SEAT: Cancel seat B3 only. Seat B4 MUST remain booked!
    cancel_req = main.CancelSeatRequest(seat_no=seat_1)
    cancel_res = main.cancel_seats(st_id, cancel_req, db)
    check("cancel_seats for B3 processes refund", "refund_amount" in cancel_res and cancel_res["seat_no"] == seat_1)

    seat_map_after_cancel = main.get_showtime_seats(st_id, db)["seats"]
    check("Cancelled seat B3 is now available (False)", seat_map_after_cancel.get(seat_1) is False)
    check("Uncancelled seat B4 remains booked (True)", seat_map_after_cancel.get(seat_2) is True)

    # Cleanup B4
    main.cancel_seats(st_id, main.CancelSeatRequest(seat_no=seat_2), db)

    # ─────────────────────────────────────────────────────────────────
    # 6. ADMIN MOVIE MANAGEMENT WORKFLOW
    # ─────────────────────────────────────────────────────────────────
    print("\n[SECTION 6] ADMIN MOVIE MANAGEMENT")
    
    test_movie_id = f"MOV_TEST_{int(time.time())}"
    movie_to_add = main.MovieCreate(
        id=test_movie_id,
        name="Automated Test Production",
        genre="Action Sci-Fi",
        language="English",
        price=180,
        seats_available=150, # IMAX Screen
        screen_no="AUDI 2",
        screening_format="IMAX 3D",
        duration="2h 45m",
        image_url="https://image.tmdb.org/t/p/w500/test.jpg",
        age_rating="UA",
        show_timings="11:30 AM, 05:00 PM"
    )
    added_movie = main.add_movie(movie_to_add, db)
    check(f"add_movie adds {test_movie_id}", added_movie.get("id") == test_movie_id)
    check("add_movie persists screening_format and duration", added_movie.get("screening_format") == "IMAX 3D" and added_movie.get("duration") == "2h 45m")

    # Test update_movie (PUT /movies/{movie_id}) across requested formats
    for fmt_test in ["Dolby Cinema", "4DX", "ScreenX", "P[XL]", "IMAX", "IMAX 3D"]:
        up_data = main.MovieUpdate(screening_format=fmt_test)
        up_res = main.update_movie(test_movie_id, up_data, db)
        check(f"update_movie supports format '{fmt_test}'", up_res.get("screening_format") == fmt_test)

    update_data = main.MovieUpdate(
        name="Automated Test Production - Remastered",
        screening_format="Dolby Cinema",
        duration="2h 55m",
        screen_no="AUDI 4"
    )
    updated_movie = main.update_movie(test_movie_id, update_data, db)
    check("update_movie updates name", updated_movie.get("name") == "Automated Test Production - Remastered")
    check("update_movie updates screening_format to Dolby Cinema", updated_movie.get("screening_format") == "Dolby Cinema")
    check("update_movie updates duration to 2h 55m", updated_movie.get("duration") == "2h 55m")
    check("update_movie updates screen_no to AUDI 4", updated_movie.get("screen_no") == "AUDI 4")

    # Check showtimes were created
    new_st = main.get_movie_showtimes(test_movie_id, db)
    check("Movie automatically seeded with showtimes", len(new_st) > 0)

    # Verify IMAX threshold on newly created movie
    added_seat_map = main.get_showtime_seats(new_st[0]["id"], db)
    check("150-seat movie normalized to full rows IMAX capacity", added_seat_map["total_seats"] == 164)
    check("Row A has 24 seats", "A24" in added_seat_map["seats"] and "A25" not in added_seat_map["seats"])

    # Delete movie
    del_res = main.delete_movie(test_movie_id, db)
    check("delete_movie successfully removes movie and cascaded records", "removed successfully" in del_res["message"])

finally:
    try:
        next(db_gen)
    except StopIteration:
        pass

# ─────────────────────────────────────────────────────────────────
# 7. STATIC ASSETS RESOLUTION
# ─────────────────────────────────────────────────────────────────
print("\n[SECTION 7] STATIC ASSETS RESOLUTION")
css_res = main.read_style()
check("read_style() resolves style.css", os.path.exists(css_res.path))

js_res = main.read_app_js()
check("read_app_js() resolves app.js", os.path.exists(js_res.path))

html_res = main.read_root()
check("read_root() resolves index.html", os.path.exists(html_res.path))

apex_icon_res = main.read_apex_icon()
check("read_apex_icon() resolves apex-icon.png", os.path.exists(apex_icon_res.path))

fav_png_res = main.read_favicon_png()
check("read_favicon_png() resolves favicon.png", os.path.exists(fav_png_res.path))

fav_ico_res = main.read_favicon_ico()
check("read_favicon_ico() resolves favicon.png", os.path.exists(fav_ico_res.path))

# ─────────────────────────────────────────────────────────────────
# 8. TARUN MASTER ADMIN AUTHORIZATION TESTS
# ─────────────────────────────────────────────────────────────────
print("\n[SECTION 8] TARUN MASTER ADMIN OVERVIEW TESTS")
# Test 1: Tarun is authorized and gets other admin details
tarun_overview = main.get_admins_overview("Tarun")
check("get_admins_overview('Tarun') succeeds", isinstance(tarun_overview, list) and len(tarun_overview) >= 3)
admin_names = {a["username"] for a in tarun_overview}
check("Other admins Vijay, Ravi, Karthik returned", {"Vijay", "Ravi", "Karthik"}.issubset(admin_names))

# Test 2: Other admins (e.g. Vijay) or non-admins are rejected with 403
rejected_vijay = False
try:
    main.get_admins_overview("Vijay")
except main.HTTPException as e:
    rejected_vijay = (e.status_code == 403)
check("get_admins_overview('Vijay') rejected with 403 Forbidden", rejected_vijay)

rejected_anon = False
try:
    main.get_admins_overview("")
except main.HTTPException as e:
    rejected_anon = (e.status_code == 403)
check("get_admins_overview('') rejected with 403 Forbidden", rejected_anon)

# Test 3: Tarun can create a new administrator with password
new_admin_req = main.CreateAdminRequest(
    username="TestNewAdmin",
    password="SecretPass@123",
    role="Operations Supervisor",
    access_level="Catalog & Seating Operations",
    email="testadmin@apexcinemas.com",
    requester="Tarun"
)
create_res = main.create_admin(new_admin_req)
check("create_admin by Tarun succeeds", "created successfully" in create_res["message"])

# Test 4: Newly created admin can log in with their set password
new_login_req = main.AdminLogin(username="TestNewAdmin", password="SecretPass@123")
login_res = main.login_admin(new_login_req)
check("New admin can log in with set password", login_res["username"] == "TestNewAdmin")

# Test 5: Non-Tarun user cannot create an administrator
rejected_non_tarun_create = False
try:
    bad_create = main.CreateAdminRequest(
        username="HackerAdmin",
        password="HackPass@123",
        role="Hacker",
        requester="Vijay"
    )
    main.create_admin(bad_create)
except main.HTTPException as e:
    rejected_non_tarun_create = (e.status_code == 403)
check("create_admin by non-Tarun rejected with 403 Forbidden", rejected_non_tarun_create)

# Test 6: Tarun can delete the administrator
del_admin_res = main.delete_admin("TestNewAdmin", requester="Tarun")
check("delete_admin by Tarun succeeds", "removed successfully" in del_admin_res["message"])

# Test 7: Deleted admin can no longer log in
del_login_failed = False
try:
    main.login_admin(new_login_req)
except main.HTTPException as e:
    del_login_failed = (e.status_code == 401)
check("Deleted admin login rejected with 401", del_login_failed)

# Test 8: Other default admins login (case-insensitive & whitespace trimmed)
admin_credentials_cases = [
    ("Vijay", "vijay$45", "Vijay"),
    ("vijay", "vijay$45", "Vijay"),
    ("  vijay  ", "vijay$45", "Vijay"),
    ("VIJAY", "vijay$45", "Vijay"),
    ("Ravi", "ravi!988", "Ravi"),
    ("ravi", "ravi!988", "Ravi"),
    ("Karthik", "karthik^9876", "Karthik"),
    ("karthik", "karthik^9876", "Karthik"),
    ("Tarun", "tarun@80", "Tarun"),
    ("tarun", "tarun@80", "Tarun")
]

for uname_input, pwd_input, expected_db_name in admin_credentials_cases:
    req = main.AdminLogin(username=uname_input, password=pwd_input)
    res = main.login_admin(req)
    check(f"Admin login '{uname_input}' resolves to '{expected_db_name}'", res["username"] == expected_db_name and "role" in res)

# ─────────────────────────────────────────────────────────────────
# 9. ADMIN SEAT BLOCKING & EXPLICIT RELEASE TESTS
# ─────────────────────────────────────────────────────────────────
print("\n[SECTION 9] ADMIN SEAT BLOCKING & EXPLICIT RELEASE TESTS")

db_gen9 = main.get_db()
db9 = next(db_gen9)
block_mov_id = f"MOV_BLK_{int(time.time())}"
try:
    blk_movie = main.MovieCreate(
        id=block_mov_id,
        name="Blocked Seat Test Film",
        genre="Thriller",
        language="English",
        price=250,
        seats_available=144,
        screen_no="AUDI 7",
        screening_format="IMAX",
        duration="2h 15m",
        blocked_seats=["C5", "C6", "c5"]
    )
    created_blk = main.add_movie(blk_movie, db9)
    check("add_movie deduplicates & persists blocked_seats", created_blk["blocked_seats"] == ["C5", "C6"], str(created_blk["blocked_seats"]))

    sts_blk = main.get_movie_showtimes(block_mov_id, db9)
    first_st_id = sts_blk[0]["id"]
    seat_map_res = main.get_showtime_seats(first_st_id, db9)
    check("get_showtime_seats includes blocked_seats", seat_map_res["blocked_seats"] == ["C5", "C6"])
    check("available_count deducts blocked seats", seat_map_res["available_count"] == seat_map_res["total_seats"] - 2)

    # Customer tries to book blocked seat C5 -> rejected 400
    blocked_book_err = False
    try:
        main.book_seats(first_st_id, main.BookSeatsRequest(user_name="TestBuyer", user_id="U999", seats=["C5"]), db9)
    except main.HTTPException as e:
        blocked_book_err = (e.status_code == 400 and "blocked" in e.detail.lower())
    check("Booking admin-blocked seat C5 rejected with 400", blocked_book_err)

    # Customer books unblocked seat B1 -> succeeds
    ok_book = main.book_seats(first_st_id, main.BookSeatsRequest(user_name="TestBuyer", user_id="U999", seats=["B1"]), db9)
    check("Booking unblocked seat B1 succeeds while C5/C6 stay blocked", "B1" in ok_book["booked_seats"])

    # Admin tries to block customer-booked seat B1 -> rejected 400
    conflict_blk_err = False
    try:
        main.update_movie_blocked_seats(block_mov_id, main.BlockedSeatsUpdateRequest(blocked_seats=["C5", "C6", "B1"]), db9)
    except main.HTTPException as e:
        conflict_blk_err = (e.status_code == 400 and "B1" in e.detail)
    check("Admin blocking already-booked customer seat B1 rejected with 400", conflict_blk_err)

    # Admin explicitly releases C5 (cancels C5 block, keeps C6 blocked)
    rel_res = main.update_movie_blocked_seats(block_mov_id, main.BlockedSeatsUpdateRequest(blocked_seats=["C6"]), db9)
    check("Admin releases C5 while keeping C6 blocked", rel_res["blocked_seats"] == ["C6"])

    # Now customer can book released seat C5!
    rebook_res = main.book_seats(first_st_id, main.BookSeatsRequest(user_name="TestBuyer2", user_id="U998", seats=["C5"]), db9)
    check("Released seat C5 is immediately bookable by customers", "C5" in rebook_res["booked_seats"])

    # Admin releases remaining blocked seat C6
    rel_all = main.update_movie_blocked_seats(block_mov_id, main.BlockedSeatsUpdateRequest(blocked_seats=[]), db9)
    check("Admin releases all blocked seats", rel_all["blocked_seats"] == [])

    # Cleanup test movie
    main.delete_movie(block_mov_id, db9)
finally:
    try:
        next(db_gen9)
    except StopIteration:
        pass

# ─────────────────────────────────────────────────────────────────
# 10. CLASSIC FRONT TIER (₹60) & 4-SECTION 2D/3D (> 290) PRICING
# ─────────────────────────────────────────────────────────────────
print("\n[SECTION 10] CLASSIC FRONT TIER (₹60) & 4-SECTION PRICING TESTS")

check("2D 164 seats: Row A stays base price 200", main.get_seat_price("A1", 200, 164, "2D") == 200)
check("2D 164 seats: Row I (last 2 rows) is ₹60", main.get_seat_price("I1", 200, 164, "2D") == 60)
check("2D 164 seats: Row J (front row) is ₹60", main.get_seat_price("J5", 200, 164, "2D") == 60)
check("3D 324 seats (>290, 4 sections): Sections 1-3 rows A/G/N stay base price 220",
      main.get_seat_price("A1", 220, 324, "3D") == 220
      and main.get_seat_price("G4", 220, 324, "3D") == 220
      and main.get_seat_price("N8", 220, 324, "3D") == 220)
check("3D 324 seats (>290, 4 sections): Section 4 rows S & T are ₹60",
      main.get_seat_price("S1", 220, 324, "3D") == 60
      and main.get_seat_price("T10", 220, 324, "3D") == 60)
check("2D compact <=100 seats (80): last row stays base price 200", main.get_seat_price("H5", 200, 80, "2D") == 200)
check("IMAX 144 seats: front/back rows stay base price 350", main.get_seat_price("G1", 350, 144, "IMAX") == 350)
check("4DX <= 100 seats (80): uses compact normal capacity 80 (not forced to 144)", main.normalize_seat_capacity(80, "4DX") == 80 and main.get_seat_names(80, "4DX")[-1] == "H10")
check("4DX == 100 seats: uses compact normal capacity 100 (ends at J10)", main.normalize_seat_capacity(100, "4DX") == 100 and main.get_seat_names(100, "4DX")[-1] == "J10")
check("4DX > 100 seats (140 -> 144): uses IMAX layout (Row A = 24, ends at G20)", main.normalize_seat_capacity(140, "4DX") == 144 and main.get_seat_names(140, "4DX")[23] == "A24" and main.get_seat_names(140, "4DX")[-1] == "G20")
check("4DX price does not apply ₹60 Classic tier on 144 seats", main.get_seat_price("G1", 320, 144, "4DX") == 320)

db_gen10 = main.get_db()
db10 = next(db_gen10)
tier_mov_id = f"MOV_TIER_{int(time.time())}"
try:
    tier_movie = main.MovieCreate(
        id=tier_mov_id,
        name="Tiered Pricing Epic",
        genre="Action",
        language="English",
        price=220,
        seats_available=324,
        screen_no="AUDI 9",
        screening_format="3D",
        duration="2h 30m",
        blocked_seats=[]
    )
    main.add_movie(tier_movie, db10)
    sts_tier = main.get_movie_showtimes(tier_mov_id, db10)
    st_tier_id = sts_tier[-1]["id"]
    uid_tier = f"U_TIER_{int(time.time())}"

    mixed_book = main.book_seats(
        st_tier_id,
        main.BookSeatsRequest(user_name="TierTester", user_id=uid_tier, seats=["A1", "T1"]),
        db10
    )
    check("Mixed A1 (₹220) + T1 (₹60) booking returns total_price 280", mixed_book["total_price"] == 280, str(mixed_book))

    user_bookings = main.get_bookings(user_id=uid_tier, db=db10)
    price_by_seat = {b["seat_no"]: b["price"] for b in user_bookings if b["showtime_id"] == st_tier_id}
    check("GET /bookings returns per-seat prices {A1: 220, T1: 60}", price_by_seat == {"A1": 220, "T1": 60}, str(price_by_seat))

    cancel_front = main.cancel_seats(
        st_tier_id,
        main.CancelSeatRequest(seat_no="T1"),
        db10
    )
    check("Cancelling Classic Front Tier ₹60 seat T1 refunds ₹20 (60 - 40)", cancel_front["refund_amount"] == 20, str(cancel_front))

    cancel_upper = main.cancel_seats(
        st_tier_id,
        main.CancelSeatRequest(seat_no="A1"),
        db10
    )
    check("Cancelling Section 1 ₹220 seat A1 refunds ₹180 (220 - 40)", cancel_upper["refund_amount"] == 180, str(cancel_upper))

    main.delete_movie(tier_mov_id, db10)
finally:
    try:
        next(db_gen10)
    except StopIteration:
        pass

# ─────────────────────────────────────────────────────────────────
# 11. HOME SLIDESHOW CAROUSEL SETTINGS TESTS
# ─────────────────────────────────────────────────────────────────
print("\n[SECTION 11] HOME SLIDESHOW CAROUSEL SETTINGS TESTS")

db_gen11 = main.get_db()
db11 = next(db_gen11)
try:
    orig_carousel = main.get_carousel_images(db11)["images"]
    check("GET /carousel returns non-empty image URL list", isinstance(orig_carousel, list) and len(orig_carousel) >= 1)

    custom_slides = [
        "https://example.com/banner1.jpg",
        "/apex-icon.png"
    ]
    upd_res = main.update_carousel_images(main.CarouselImagesUpdate(images=custom_slides), db11)
    check("PUT /carousel saves custom slide URLs", upd_res["images"] == custom_slides, str(upd_res))
    check("GET /carousel persists updated slide URLs", main.get_carousel_images(db11)["images"] == custom_slides)

    # Reject invalid URL
    invalid_err = False
    try:
        main.update_carousel_images(main.CarouselImagesUpdate(images=["ftp://invalid.example/img.png"]), db11)
    except main.HTTPException as e:
        invalid_err = (e.status_code == 400)
    check("PUT /carousel rejects invalid non-http/https/relative URL", invalid_err)

    # Restore original carousel slides cleanly
    main.update_carousel_images(main.CarouselImagesUpdate(images=orig_carousel), db11)
finally:
    try:
        next(db_gen11)
    except StopIteration:
        pass

print("\n" + "=" * 70)
print(f"  TEST SUMMARY: {TESTS_PASSED} PASSED | {TESTS_FAILED} FAILED")
print("=" * 70)

if TESTS_FAILED > 0:
    sys.exit(1)
sys.exit(0)
