"""Claim completed timer results for a live workbench sharing this owner's ledger."""
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import time
import uuid


def _connection(path):
    return sqlite3.connect(Path(path).resolve().as_uri() + '?mode=rw', uri=True, timeout=5)


def claim(path, device, since, *, clock=time.time):
    if type(since) is not int or not 0 < since < 253402300799000:
        raise ValueError('无效的通知开始时间')
    if not Path(path).is_file():
        return []
    start = datetime.fromtimestamp(since / 1000, timezone.utc).isoformat(timespec='milliseconds')
    with closing(_connection(path)) as db, db:
        if db.execute("SELECT count(*) FROM sqlite_master WHERE name IN ('schedule_notice_deliveries','tasks')").fetchone()[0] != 2:
            return []
        now = clock()
        rows = db.execute("""SELECT r.id,r.task_id,r.conversation_id FROM schedule_runs r
            JOIN schedules s ON s.id=r.schedule_id JOIN tasks t ON t.id=r.task_id AND t.conversation_id=r.conversation_id
            LEFT JOIN schedule_notice_deliveries d ON d.run_id=r.id
            WHERE r.finished_at>=? AND r.source='timer' AND s.device_id=? AND r.task_id IS NOT NULL
              AND r.conversation_id IS NOT NULL AND r.status IN ('completed','failed','interrupted','plan_ready')
              AND t.status=r.status AND t.updated_at>=?
              AND r.notification IS NOT NULL AND COALESCE(json_extract(r.notification,'$.decision'),'')!='DONT_NOTIFY'
              AND (d.run_id IS NULL OR d.retry_at<=?) ORDER BY r.finished_at,r.id LIMIT 16""",
                          (start, device, start, now)).fetchall()
        claimed = []
        for run, task, conversation in rows:
            ticket = uuid.uuid4().hex
            receipt = db.execute("""INSERT INTO schedule_notice_deliveries VALUES(?,?,?)
                ON CONFLICT(run_id) DO UPDATE SET ticket=excluded.ticket,retry_at=excluded.retry_at
                WHERE schedule_notice_deliveries.retry_at<=?""", (run, ticket, now + 90, now))
            if receipt.rowcount:
                claimed.append({'ticket': ticket, 'task': task, 'conversation': conversation})
        return claimed


def settle(path, tickets):
    if not isinstance(tickets, list) or len(tickets) > 16 or any(not isinstance(t, str) or len(t) != 32 for t in tickets):
        raise ValueError('无效的通知回执')
    if not tickets or not Path(path).is_file():
        return
    with closing(_connection(path)) as db, db:
        db.executemany('UPDATE schedule_notice_deliveries SET retry_at=NULL,ticket=NULL WHERE ticket=?',
                       [(ticket,) for ticket in tickets])
