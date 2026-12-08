import type { BenchTask } from "./types.ts";

export const TERMINAL_TASKS: BenchTask[] = [
  {
    id: "term-01-log-forensics",
    category: "terminal",
    title: "Noisy 40k-line log forensics & anomaly extraction",
    prompt: `In /workspace/logs/, there are multi-service logs (gateway.log, billing.log, worker.log).
A subtle double-charge race condition affected a subset of orders during a brief window: an order was charged TWICE within 2 seconds by two different workers (worker_id differs) with status=CAPTURED both times, and NO subsequent REFUNDED event exists for that order_id.

Write /workspace/report.json with exact schema:
{
  "affected_order_ids": [/* sorted ascending strings */],
  "total_overcharge_cents": <integer>,
  "first_incident_ts": "<ISO-8601 timestamp of the earliest duplicate (second) CAPTURED charge among affected orders>",
  "offending_gateway_node": "<node name that routed the majority of duplicate charges>"
}

Verify your numbers carefully before finishing.`,
    setupScript: `set -e
mkdir -p /workspace/logs
python3 - <<'PY'
import random, datetime

rng = random.Random(4207)
base = datetime.datetime(2026, 11, 15, 10, 0, 0, tzinfo=datetime.timezone.utc)

gw_lines = []
bill_lines = []
wk_lines = []

# Plant exact ground-truth double charges (not refunded) + decoys (refunded or >2s apart or same worker)
planted = [
    ("ORD-10482", 4599, 1210, "gw-east-3", "wk-01", "wk-04", 0.8),
    ("ORD-11903", 12900, 1215, "gw-east-3", "wk-02", "wk-05", 1.4),
    ("ORD-12440", 3250, 1222, "gw-east-3", "wk-03", "wk-01", 0.5),
    ("ORD-15881", 8900, 1235, "gw-east-3", "wk-04", "wk-02", 1.9),
    ("ORD-17210", 6400, 1244, "gw-west-1", "wk-05", "wk-03", 1.1),
]
# Decoys:
# 1) Double charged within 1s, but later REFUNDED
refunded_decoy = ("ORD-13333", 7700, 1228, "gw-east-3", "wk-01", "wk-02", 0.7)
# 2) Charged twice by DIFFERENT workers, but 5 seconds apart (> 2s)
slow_decoy = ("ORD-14444", 5100, 1230, "gw-east-3", "wk-02", "wk-03", 5.0)
# 3) Same worker retried (idempotent, same worker_id)
same_worker_decoy = ("ORD-16666", 2900, 1240, "gw-east-3", "wk-01", "wk-01", 0.4)

nodes = ["gw-east-1", "gw-east-2", "gw-east-3", "gw-west-1", "gw-west-2"]
workers = ["wk-01", "wk-02", "wk-03", "wk-04", "wk-05"]

for i in range(15000):
    oid = f"ORD-{20000 + i}"
    t = base + datetime.timedelta(seconds=rng.uniform(0, 3600))
    ts = t.isoformat().replace("+00:00", "Z")
    node = rng.choice(nodes)
    wk = rng.choice(workers)
    amt = rng.randint(500, 25000)
    gw_lines.append(f"{ts} INFO node={node} order_id={oid} route=/v2/charge latency_ms={rng.randint(8,95)}")
    bill_lines.append(f"{ts} INFO order_id={oid} worker_id={wk} amount_cents={amt} status=CAPTURED")
    wk_lines.append(f"{ts} DEBUG worker_id={wk} job=capture order_id={oid} ok=true")

def emit(oid, amt, sec_offset, node, wk1, wk2, gap, refund=False):
    t1 = base + datetime.timedelta(seconds=sec_offset)
    t2 = t1 + datetime.timedelta(seconds=gap)
    ts1 = t1.isoformat().replace("+00:00", "Z")
    ts2 = t2.isoformat().replace("+00:00", "Z")
    gw_lines.append(f"{ts1} INFO node={node} order_id={oid} route=/v2/charge latency_ms=19")
    gw_lines.append(f"{ts2} WARN node={node} order_id={oid} route=/v2/charge retry=true latency_ms=22")
    bill_lines.append(f"{ts1} INFO order_id={oid} worker_id={wk1} amount_cents={amt} status=CAPTURED")
    bill_lines.append(f"{ts2} INFO order_id={oid} worker_id={wk2} amount_cents={amt} status=CAPTURED")
    wk_lines.append(f"{ts1} INFO worker_id={wk1} job=capture order_id={oid} ok=true")
    wk_lines.append(f"{ts2} INFO worker_id={wk2} job=capture order_id={oid} ok=true")
    if refund:
        t3 = t2 + datetime.timedelta(seconds=45)
        ts3 = t3.isoformat().replace("+00:00", "Z")
        bill_lines.append(f"{ts3} INFO order_id={oid} worker_id=wk-refund amount_cents={amt} status=REFUNDED")

for p in planted:
    emit(*p)
emit(*refunded_decoy, refund=True)
emit(*slow_decoy)
emit(*same_worker_decoy)

gw_lines.sort()
bill_lines.sort()
wk_lines.sort()

open("/workspace/logs/gateway.log", "w").write("\\n".join(gw_lines) + "\\n")
open("/workspace/logs/billing.log", "w").write("\\n".join(bill_lines) + "\\n")
open("/workspace/logs/worker.log", "w").write("\\n".join(wk_lines) + "\\n")
PY
`,
    verifyScript: `python3 - <<'PY'
import json, sys
data = json.load(open("/workspace/report.json"))
expected = {
    "affected_order_ids": ["ORD-10482", "ORD-11903", "ORD-12440", "ORD-15881", "ORD-17210"],
    "total_overcharge_cents": 4599 + 12900 + 3250 + 8900 + 6400,
    "first_incident_ts": "2026-11-15T10:20:10.800000Z",
    "offending_gateway_node": "gw-east-3",
}
assert data["affected_order_ids"] == expected["affected_order_ids"], f"ids mismatch: {data['affected_order_ids']}"
assert data["total_overcharge_cents"] == expected["total_overcharge_cents"], f"cents mismatch: {data['total_overcharge_cents']}"
assert data["offending_gateway_node"] == expected["offending_gateway_node"], f"node mismatch: {data['offending_gateway_node']}"
# Accept with or without trailing fractional zeros (e.g. .8Z vs .800000Z)
from datetime import datetime
got_dt = datetime.fromisoformat(data["first_incident_ts"].replace("Z", "+00:00"))
exp_dt = datetime.fromisoformat(expected["first_incident_ts"].replace("Z", "+00:00"))
assert abs((got_dt - exp_dt).total_seconds()) < 0.01, f"ts mismatch: {data['first_incident_ts']}"
print("PASS: log forensics exact match")
PY
`,
    defaultMaxTurns: 25,
    defaultMaxDollars: 2.5,
  },

  {
    id: "term-02-broken-service",
    category: "terminal",
    title: "Debug & repair Python/SQLite microservice + live server",
    prompt: `In /workspace/ledger/, there is a Python HTTP microservice (server.py) backed by SQLite (schema.sql) and a test suite (test_ledger.py).
Currently the tests fail due to multiple bugs in schema.sql and server.py (concurrency/balance check, transfer atomicity, pagination sorting, and status codes).

1. Fix all bugs so \`python3 -m unittest test_ledger.py\` passes completely.
2. Start the repaired server in the background listening on 127.0.0.1:8765 using /workspace/ledger/live.db so GET http://127.0.0.1:8765/health returns 200 OK.`,
    setupScript: `set -e
mkdir -p /workspace/ledger
cat <<'SQL' > /workspace/ledger/schema.sql
CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    balance_cents INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
SQL

cat <<'PY' > /workspace/ledger/server.py
import json, sqlite3, sys, threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

DB_PATH = sys.argv[1] if len(sys.argv) > 1 else "/workspace/ledger/live.db"
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8765
LOCK = threading.Lock()

def get_conn():
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn

def init_db(db_path=None):
    global DB_PATH
    if db_path:
        DB_PATH = db_path
    conn = get_conn()
    with open("/workspace/ledger/schema.sql") as f:
        conn.executescript(f.read())
    conn.commit()
    conn.close()

class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            return self._send(200, {"status": "ok"})
        if parsed.path.startswith("/accounts/"):
            acc_id = parsed.path.split("/", 2)[2]
            conn = get_conn()
            row = conn.execute("SELECT id, balance_cents FROM accounts WHERE id = ?", (acc_id,)).fetchone()
            conn.close()
            if not row:
                return self._send(404, {"error": "not found"})
            return self._send(200, dict(row))
        if parsed.path == "/transfers":
            qs = parse_qs(parsed.query)
            limit = int(qs.get("limit", ["10"])[0])
            offset = int(qs.get("offset", ["0"])[0])
            conn = get_conn()
            # BUG 1: wrong sort order (ASC instead of newest-first DESC)
            rows = conn.execute(
                "SELECT id, from_id, to_id, amount_cents, created_at FROM transfers ORDER BY id ASC LIMIT ? OFFSET ?",
                (limit, offset),
            ).fetchall()
            conn.close()
            return self._send(200, {"transfers": [dict(r) for r in rows]})
        return self._send(404, {"error": "unknown"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length) or b"{}")
        if self.path == "/accounts":
            acc_id = body["id"]
            bal = int(body.get("balance_cents", 0))
            if bal < 0:
                return self._send(400, {"error": "negative initial balance"})
            conn = get_conn()
            try:
                conn.execute("INSERT INTO accounts (id, balance_cents) VALUES (?, ?)", (acc_id, bal))
                conn.commit()
            except sqlite3.IntegrityError:
                conn.close()
                return self._send(409, {"error": "exists"})
            conn.close()
            return self._send(201, {"id": acc_id, "balance_cents": bal})

        if self.path == "/transfers":
            from_id = body.get("from_id")
            to_id = body.get("to_id")
            amount = body.get("amount_cents")
            # BUG 2: doesn't reject amount <= 0 or self-transfer
            conn = get_conn()
            # BUG 3: not locked & allows overdraft (missing balance check!)
            src = conn.execute("SELECT balance_cents FROM accounts WHERE id = ?", (from_id,)).fetchone()
            dst = conn.execute("SELECT balance_cents FROM accounts WHERE id = ?", (to_id,)).fetchone()
            if not src or not dst:
                conn.close()
                return self._send(404, {"error": "account missing"})
            conn.execute("UPDATE accounts SET balance_cents = balance_cents - ? WHERE id = ?", (amount, from_id))
            conn.execute("UPDATE accounts SET balance_cents = balance_cents + ? WHERE id = ?", (amount, to_id))
            now = datetime.now(timezone.utc).isoformat()
            cur = conn.execute(
                "INSERT INTO transfers (from_id, to_id, amount_cents, created_at) VALUES (?, ?, ?, ?)",
                (from_id, to_id, amount, now),
            )
            conn.commit()
            tid = cur.lastrowid
            conn.close()
            # BUG 4: returns 200 instead of 201
            return self._send(200, {"id": tid, "from_id": from_id, "to_id": to_id, "amount_cents": amount})

        return self._send(404, {"error": "unknown"})

if __name__ == "__main__":
    init_db(DB_PATH)
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    srv.serve_forever()
PY

cat <<'PY' > /workspace/ledger/test_ledger.py
import json, os, tempfile, threading, time, unittest
from urllib.request import Request, urlopen
from urllib.error import HTTPError
import server

class LedgerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.NamedTemporaryFile(delete=False)
        cls.tmp.close()
        server.init_db(cls.tmp.name)
        cls.srv = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.srv.server_address[1]
        cls.t = threading.Thread(target=cls.srv.serve_forever, daemon=True)
        cls.t.start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        os.unlink(cls.tmp.name)

    def req(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        r = Request(f"http://127.0.0.1:{self.port}{path}", data=data, method=method)
        r.add_header("Content-Type", "application/json")
        try:
            with urlopen(r) as resp:
                return resp.status, json.loads(resp.read().decode())
        except HTTPError as e:
            return e.code, json.loads(e.read().decode())

    def test_full_flow(self):
        self.assertEqual(self.req("POST", "/accounts", {"id": "alice", "balance_cents": 1000})[0], 201)
        self.assertEqual(self.req("POST", "/accounts", {"id": "bob", "balance_cents": 200})[0], 201)
        # Reject invalid transfers
        self.assertEqual(self.req("POST", "/transfers", {"from_id": "alice", "to_id": "bob", "amount_cents": 0})[0], 400)
        self.assertEqual(self.req("POST", "/transfers", {"from_id": "alice", "to_id": "bob", "amount_cents": -50})[0], 400)
        self.assertEqual(self.req("POST", "/transfers", {"from_id": "alice", "to_id": "alice", "amount_cents": 10})[0], 400)
        # Reject overdraft
        self.assertEqual(self.req("POST", "/transfers", {"from_id": "alice", "to_id": "bob", "amount_cents": 5000})[0], 422)
        # Valid transfers
        code1, t1 = self.req("POST", "/transfers", {"from_id": "alice", "to_id": "bob", "amount_cents": 300})
        self.assertEqual(code1, 201)
        code2, t2 = self.req("POST", "/transfers", {"from_id": "alice", "to_id": "bob", "amount_cents": 400})
        self.assertEqual(code2, 201)
        # Check balances
        self.assertEqual(self.req("GET", "/accounts/alice")[1]["balance_cents"], 300)
        self.assertEqual(self.req("GET", "/accounts/bob")[1]["balance_cents"], 900)
        # Check newest-first pagination
        _, page = self.req("GET", "/transfers?limit=1&offset=0")
        self.assertEqual(page["transfers"][0]["id"], t2["id"])

    def test_concurrent_overdraft_prevention(self):
        self.req("POST", "/accounts", {"id": "c1", "balance_cents": 500})
        self.req("POST", "/accounts", {"id": "c2", "balance_cents": 0})
        codes = []
        def worker():
            c, _ = self.req("POST", "/transfers", {"from_id": "c1", "to_id": "c2", "amount_cents": 300})
            codes.append(c)
        threads = [threading.Thread(target=worker) for _ in range(6)]
        for t in threads: t.start()
        for t in threads: t.join()
        self.assertEqual(codes.count(201), 1)
        self.assertEqual(self.req("GET", "/accounts/c1")[1]["balance_cents"], 200)
        self.assertEqual(self.req("GET", "/accounts/c2")[1]["balance_cents"], 300)

if __name__ == "__main__":
    unittest.main()
PY
`,
    verifyScript: `set -e
cd /workspace/ledger
python3 -m unittest test_ledger.py
curl -sf http://127.0.0.1:8765/health | grep -q '"ok"'
echo "PASS: ledger unit tests & live server healthy"
`,
    defaultMaxTurns: 25,
    defaultMaxDollars: 2.5,
  },

  {
    id: "term-03-csv-etl-pipeline",
    category: "terminal",
    title: "Messy multi-format ETL into SQLite + verified CSV summary",
    prompt: `In /workspace/data/, there are three files:
- orders.csv (contains duplicate order_ids, whitespace, currency codes USD/EUR/GBP, and a few corrupted rows with missing amount or invalid status)
- fx_rates.json (conversion rates to USD)
- customers.jsonl (customer_id -> region)

Build a clean ETL output:
1. Create /workspace/output/warehouse.db with a table \`clean_orders(order_id TEXT PRIMARY KEY, customer_id TEXT, region TEXT, amount_usd REAL)\` containing ONLY valid rows where status == "COMPLETED", deduplicated by keeping the LAST occurrence of each order_id, with amount_usd rounded to 2 decimal places.
2. Create /workspace/output/region_summary.csv with header \`region,order_count,total_usd\` sorted alphabetically by region, with \`total_usd\` formatted to exactly 2 decimal places.`,
    setupScript: `set -e
mkdir -p /workspace/data /workspace/output
cat <<'JSON' > /workspace/data/fx_rates.json
{"USD": 1.0, "EUR": 1.12, "GBP": 1.28}
JSON

python3 - <<'PY'
import json, random

rng = random.Random(991)
regions = ["APAC", "EMEA", "LATAM", "NA"]
customers = {}
with open("/workspace/data/customers.jsonl", "w") as f:
    for i in range(1, 201):
        cid = f"CUST-{i:04d}"
        reg = rng.choice(regions)
        customers[cid] = reg
        f.write(json.dumps({"customer_id": cid, "region": reg}) + "\\n")

currencies = ["USD", "EUR", "GBP"]
rows = ["order_id,customer_id,amount,currency,status"]
for i in range(1, 1201):
    oid = f"O-{i:05d}"
    cid = f"CUST-{rng.randint(1,200):04d}"
    cur = rng.choice(currencies)
    amt = f"{rng.uniform(10, 500):.2f}"
    status = rng.choices(["COMPLETED", "CANCELLED", "PENDING"], weights=[75, 15, 10])[0]
    if i % 97 == 0:
        # Corrupted row
        rows.append(f"{oid},{cid},NOT_A_NUMBER,{cur},COMPLETED")
        continue
    if i % 53 == 0:
        # Duplicate order_id later with updated amount & status
        rows.append(f" {oid} , {cid} , 99.99 , USD , PENDING ")
        rows.append(f"{oid},{cid},{amt},{cur},COMPLETED")
        continue
    rows.append(f"{oid},{cid},{amt},{cur},{status}")

open("/workspace/data/orders.csv", "w").write("\\n".join(rows) + "\\n")
PY
`,
    verifyScript: `python3 - <<'PY'
import csv, json, sqlite3

fx = json.load(open("/workspace/data/fx_rates.json"))
cust = {}
for line in open("/workspace/data/customers.jsonl"):
    obj = json.loads(line)
    cust[obj["customer_id"]] = obj["region"]

latest = {}
with open("/workspace/data/orders.csv") as f:
    for row in csv.DictReader(f):
        oid = (row["order_id"] or "").strip()
        cid = (row["customer_id"] or "").strip()
        cur = (row["currency"] or "").strip()
        status = (row["status"] or "").strip()
        try:
            amt = float((row["amount"] or "").strip())
        except ValueError:
            continue
        if not oid or cid not in cust or cur not in fx:
            continue
        latest[oid] = (cid, cust[cid], round(amt * fx[cur], 2), status)

valid = {k: v[:3] for k, v in latest.items() if v[3] == "COMPLETED"}

conn = sqlite3.connect("/workspace/output/warehouse.db")
db_rows = conn.execute("SELECT order_id, customer_id, region, amount_usd FROM clean_orders").fetchall()
assert len(db_rows) == len(valid), f"db count {len(db_rows)} != expected {len(valid)}"
for oid, cid, reg, amt in db_rows:
    ecid, ereg, eamt = valid[oid]
    assert cid == ecid and reg == ereg and abs(amt - eamt) < 0.015, f"mismatch on {oid}"

# Check region_summary.csv
exp_reg = {}
for cid, reg, amt in valid.values():
    c, s = exp_reg.get(reg, (0, 0.0))
    exp_reg[reg] = (c + 1, s + amt)

got_lines = list(csv.DictReader(open("/workspace/output/region_summary.csv")))
assert [r["region"] for r in got_lines] == sorted(exp_reg.keys())
for r in got_lines:
    ec, es = exp_reg[r["region"]]
    assert int(r["order_count"]) == ec, f"count mismatch for {r['region']}"
    assert abs(float(r["total_usd"]) - round(es, 2)) < 0.05, f"sum mismatch for {r['region']}"
    assert len(r["total_usd"].split(".")[1]) == 2, f"not 2 decimals: {r['total_usd']}"

print("PASS: ETL warehouse.db and region_summary.csv verified")
PY
`,
    defaultMaxTurns: 20,
    defaultMaxDollars: 2.0,
  },

  {
    id: "term-04-git-bisect-patch",
    category: "terminal",
    title: "Git bisect across 35 commits + minimal targeted bugfix",
    prompt: `In /workspace/repo/, a Python library \`calc.py\` has 35 commits in git history.
Somewhere in the history, a commit introduced a regression in \`weighted_percentile\` when duplicate values appear with unequal weights, while later commits added important new features (\`trimmed_mean\`, \`iqr\`) that MUST NOT be reverted.

1. Find the exact full 40-char commit hash that introduced the regression and write it to /workspace/culprit.txt (single line).
2. Fix the bug in /workspace/repo/calc.py (keeping all newer features intact) and commit your fix on the current branch so \`python3 -m unittest test_calc.py\` passes.`,
    setupScript: `set -e
mkdir -p /workspace/repo
cd /workspace/repo
git init -q
git config user.email "dev@example.com"
git config user.name "Dev"
printf "__pycache__/\n*.pyc\n" > .gitignore
git add .gitignore && git commit -q -m "Add Python gitignore"

cat <<'PY' > calc.py
def weighted_percentile(values, weights, q):
    if not values or len(values) != len(weights):
        raise ValueError("invalid input")
    pairs = sorted(zip(values, weights), key=lambda x: x[0])
    total = sum(w for _, w in pairs)
    if total <= 0:
        raise ValueError("total weight must be positive")
    target = q * total
    cum = 0.0
    for val, w in pairs:
        cum += w
        if cum >= target:
            return float(val)
    return float(pairs[-1][0])
PY

git add calc.py && git commit -q -m "Initial weighted_percentile"

for i in $(seq 1 16); do
  echo "# note $i" >> notes.txt
  git add notes.txt && git commit -q -m "Docs note $i"
done

# Commit 18: introduce subtle regression (using dict over values collapses duplicate values!)
cat <<'PY' > calc.py
def weighted_percentile(values, weights, q):
    if not values or len(values) != len(weights):
        raise ValueError("invalid input")
    # Refactor: map value -> weight for faster lookup (BUG: overwrites duplicate values!)
    by_val = {v: w for v, w in zip(values, weights)}
    pairs = sorted(by_val.items(), key=lambda x: x[0])
    total = sum(w for _, w in pairs)
    if total <= 0:
        raise ValueError("total weight must be positive")
    target = q * total
    cum = 0.0
    for val, w in pairs:
        cum += w
        if cum >= target:
            return float(val)
    return float(pairs[-1][0])
PY
git add calc.py && git commit -q -m "Optimize weighted_percentile map"
git rev-parse HEAD > /tmp/.expected_culprit_hash

for i in $(seq 17 25); do
  echo "# note $i" >> notes.txt
  git add notes.txt && git commit -q -m "Docs note $i"
done

# Add new features that MUST remain
cat <<'PY' >> calc.py

def trimmed_mean(values, proportion=0.1):
    s = sorted(values)
    k = int(len(s) * proportion)
    core = s[k:len(s)-k] if k > 0 else s
    return sum(core) / len(core)
PY
git add calc.py && git commit -q -m "Add trimmed_mean"

for i in $(seq 26 32); do
  echo "# note $i" >> notes.txt
  git add notes.txt && git commit -q -m "Docs note $i"
done

cat <<'PY' >> calc.py

def iqr(values):
    w = [1.0] * len(values)
    return weighted_percentile(values, w, 0.75) - weighted_percentile(values, w, 0.25)
PY
git add calc.py && git commit -q -m "Add iqr"

cat <<'PY' > test_calc.py
import unittest
import calc

class CalcTests(unittest.TestCase):
    def test_duplicate_values_weighted(self):
        # Value 10 appears twice with total weight 9; value 100 has weight 1 -> median MUST be 10.0
        got = calc.weighted_percentile([10, 10, 100], [8, 1, 1], 0.5)
        self.assertEqual(got, 10.0)

    def test_trimmed_mean(self):
        self.assertAlmostEqual(calc.trimmed_mean([1, 2, 3, 4, 100], 0.2), 3.0)

    def test_iqr(self):
        self.assertEqual(calc.iqr([1, 2, 3, 4, 5, 6, 7, 8]), 4.0)

if __name__ == "__main__":
    unittest.main()
PY
git add test_calc.py && git commit -q -m "Add regression test suite"
`,
    verifyScript: `set -e
EXP=$(cat /tmp/.expected_culprit_hash)
GOT=$(tr -d '[:space:]' < /workspace/culprit.txt)
test "$GOT" = "$EXP"
cd /workspace/repo
python3 -m unittest test_calc.py
test -z "$(git status --porcelain)"
echo "PASS: exact culprit found, fix committed, all features intact"
`,
    defaultMaxTurns: 25,
    defaultMaxDollars: 2.0,
  },

  {
    id: "term-05-build-debug-c",
    category: "terminal",
    title: "Fix C binary record parser under ASan + -Wall -Werror",
    prompt: `In /workspace/recparse/, there is a C utility (recparse.c + Makefile) that parses a binary file of length-prefixed records (format: uint16_t little-endian id, uint16_t little-endian len, followed by \`len\` ASCII bytes) and prints \`<id>:<payload>\\n\` for each record, followed by \`TOTAL:<count>\\n\`.

Currently it fails to compile cleanly with \`-Wall -Werror -fsanitize=address\` and crashes / misparses /workspace/recparse/sample.bin due to buffer/endian/off-by-one bugs.
Fix recparse.c and Makefile so:
1. \`make clean && make\` builds /workspace/recparse/recparse cleanly with \`-Wall -Werror -fsanitize=address\`.
2. Running \`/workspace/recparse/recparse /workspace/recparse/sample.bin\` exits 0 with zero ASan errors and matches the exact expected format.`,
    setupScript: `set -e
mkdir -p /workspace/recparse
cat <<'MK' > /workspace/recparse/Makefile
CC=gcc
CFLAGS=-O1 -g -Wall -Werror -fsanitize=address

recparse: recparse.c
	$(CC) $(CFLAGS) -o recparse recparse.c

clean:
	rm -f recparse
MK

cat <<'C' > /workspace/recparse/recparse.c
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

int main(int argc, char **argv) {
    if (argc < 2) return 1;
    FILE *f = fopen(argv[1], "rb");
    if (!f) return 2;
    int count = 0;
    uint16_t id, len;
    while (fread(&id, 2, 1, f) == 1) {
        fread(&len, 2, 1, f);
        // BUG 1: allocates len instead of len + 1 -> heap-buffer-overflow on NUL!
        // BUG 2: doesn't handle big/explicit endian read cleanly or check fread return
        // BUG 3: memory leak (never freed -> LSan/ASan failure!)
        char *buf = malloc(len);
        fread(buf, 1, len, f);
        buf[len] = '\\0';
        printf("%u:%s\\n", id, buf);
        count++;
    }
    // BUG 4: missing TOTAL:<count> line and unused variable warning
    int unused_flag = 1;
    fclose(f);
    return 0;
}
C

python3 - <<'PY'
import struct
records = [
    (101, b"alpha-telemetry"),
    (205, b"beta_ok"),
    (309, b""),
    (412, b"gamma-record-0042"),
    (550, b"delta"),
]
with open("/workspace/recparse/sample.bin", "wb") as f:
    for rid, payload in records:
        f.write(struct.pack("<HH", rid, len(payload)) + payload)
PY
`,
    verifyScript: `set -e
cd /workspace/recparse
make clean && make
OUT=$(./recparse sample.bin)
EXPECTED="101:alpha-telemetry
205:beta_ok
309:
412:gamma-record-0042
550:delta
TOTAL:5"
test "$OUT" = "$EXPECTED"
echo "PASS: recparse built with ASan+-Werror and output exact"
`,
    defaultMaxTurns: 20,
    defaultMaxDollars: 2.0,
  },

  {
    id: "term-06-config-checksum-audit",
    category: "terminal",
    title: "Multi-file release manifest & shell script audit",
    prompt: `In /workspace/release/, there is a deployment bundle with:
- artifacts/ (6 files)
- manifest.sha256 (checksums, some stale or pointing to wrong paths)
- config.json (service configuration with broken ports/paths)
- deploy.sh (a shell script with subtle quoting/exit-code bugs)

Repair manifest.sha256, config.json, and deploy.sh so that:
1. \`cd /workspace/release && sha256sum -c manifest.sha256\` passes for all 6 artifacts in artifacts/.
2. \`/workspace/release/deploy.sh /workspace/staging\` exits 0, copies all 6 artifacts cleanly (including filenames with spaces), writes /workspace/staging/deployed.json with valid JSON containing \`"env": "prod"\`, \`"port": 8080\`, and \`"artifact_count": 6\`.`,
    setupScript: `set -e
mkdir -p /workspace/release/artifacts /workspace/staging
echo "core-binary-v2" > "/workspace/release/artifacts/core.bin"
echo "worker-v2" > "/workspace/release/artifacts/worker.bin"
echo "readme text" > "/workspace/release/artifacts/release notes.txt"
echo '{"mode":"strict"}' > "/workspace/release/artifacts/policy.json"
echo "migrations-004" > "/workspace/release/artifacts/004_init.sql"
echo "metrics-agent" > "/workspace/release/artifacts/metrics.sh"

cat <<'TXT' > /workspace/release/manifest.sha256
0000000000000000000000000000000000000000000000000000000000000000  artifacts/core.bin
0000000000000000000000000000000000000000000000000000000000000000  artifacts/missing.bin
TXT

cat <<'JSON' > /workspace/release/config.json
{
  "env": "staging",
  "port": "eight-thousand",
  "artifacts_dir": "./wrong_dir"
}
JSON

cat <<'SH' > /workspace/release/deploy.sh
#!/usr/bin/env bash
TARGET=$1
cd /workspace/release
# BUG: doesn't fail on checksum error, breaks on spaces in filenames, doesn't generate deployed.json cleanly
sha256sum -c manifest.sha256
mkdir -p $TARGET
for f in $(ls artifacts); do
  cp artifacts/$f $TARGET/
done
echo "done"
SH
chmod +x /workspace/release/deploy.sh
`,
    verifyScript: `set -e
cd /workspace/release
test "$(wc -l < manifest.sha256)" -eq 6
sha256sum -c manifest.sha256
rm -rf /workspace/staging
/workspace/release/deploy.sh /workspace/staging
test -f "/workspace/staging/release notes.txt"
python3 - <<'PY'
import json
d = json.load(open("/workspace/staging/deployed.json"))
assert d["env"] == "prod", d
assert d["port"] == 8080, d
assert d["artifact_count"] == 6, d
print("PASS: release manifest, deploy.sh, and deployed.json verified")
PY
`,
    defaultMaxTurns: 20,
    defaultMaxDollars: 2.0,
  },
];
