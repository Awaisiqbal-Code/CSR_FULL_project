"""Shift-based daily auto-audit scheduling: eligibility by shift (non-group chats,
shift assigned), A-Z order, 20-min staggering, fixed-anchor report window,
idempotency, and the worker's scheduled_for time-gating. Standalone SQLite."""
from datetime import datetime, timezone, timedelta
from sqlalchemy import create_engine, select, or_
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from app.db import Base
from app.models import User, Conversation, Message, AuditJob
from app import audit_schedule as sched

UTC = timezone.utc
# PKT = UTC+5. Morning generates 18:30 PKT, window ends 18:00 PKT.
MORN_NOW = datetime(2026, 11, 24, 13, 30, tzinfo=UTC)        # 18:30 PKT Nov 24
MORN_GEN = datetime(2026, 11, 24, 13, 30, tzinfo=UTC)        # 18:30 PKT
MORN_WINDOW_END = datetime(2026, 11, 24, 13, 0, tzinfo=UTC)  # 18:00 PKT
# Evening generates 2:30 AM PKT, window ends 2:00 AM PKT.
EVE_NOW = datetime(2026, 11, 24, 21, 30, tzinfo=UTC)         # 2:30 AM PKT Nov 25
EVE_GEN = datetime(2026, 11, 24, 21, 30, tzinfo=UTC)         # 2:30 AM PKT Nov 25
EVE_WINDOW_END = datetime(2026, 11, 24, 21, 0, tzinfo=UTC)   # 2:00 AM PKT Nov 25


def _emp(db, name, code, shift):
    u = User(full_name=name, email=f'{code}@t.invalid', employee_code=code, whatsapp_number=code,
             role='employee', approved=True, active=True, shift=shift, password_hash='x')
    db.add(u); db.flush(); return u


def _chat(db, emp, key, title):
    c = Conversation(employee_id=emp.id, external_key=key, title=title, state='potential_lead',
                     first_seen_at=MORN_NOW, last_seen_at=MORN_NOW)
    db.add(c); db.flush(); return c


def _one_to_one(db, emp):
    c = _chat(db, emp, f'k{emp.id}', 'Customer')
    db.add(Message(conversation_id=c.id, fingerprint=f'f{emp.id}', text='hi', occurred_at=MORN_NOW,
                   from_me=False, sender='Customer', media=''))


def _seed(db):
    alice = _emp(db, 'alice', '010', 'morning'); charlie = _emp(db, 'Charlie', '011', 'morning')
    erin = _emp(db, 'Erin', '020', 'evening')
    nora = _emp(db, 'Nora', '014', None)          # has a 1:1 chat but NO shift -> excluded
    bob = _emp(db, 'Bob', '012', 'morning')       # group only -> excluded
    dave = _emp(db, 'Dave', '013', 'morning')     # no chat -> excluded
    for e in (alice, charlie, erin, nora):
        _one_to_one(db, e)
    g = _chat(db, bob, 'kg', 'Team Group')
    db.add_all([Message(conversation_id=g.id, fingerprint='g1', text='a', occurred_at=MORN_NOW, from_me=False, sender='Alpha', media=''),
                Message(conversation_id=g.id, fingerprint='g2', text='b', occurred_at=MORN_NOW, from_me=False, sender='Beta', media='')])
    db.commit()
    return dict(alice=alice.id, charlie=charlie.id, erin=erin.id, nora=nora.id, bob=bob.id, dave=dave.id)


def _engine():
    eng = create_engine('sqlite+pysqlite:///:memory:', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    return eng


def _n(dt):
    return dt.replace(tzinfo=None)  # SQLite returns naive datetimes


def test_eligibility_by_shift_and_order():
    eng = _engine(); S = sessionmaker(bind=eng)
    with S() as db:
        ids = _seed(db)
        morning = [u.id for u in sched.eligible_employees(db, 'morning')]
        evening = [u.id for u in sched.eligible_employees(db, 'evening')]
        assert morning == [ids['alice'], ids['charlie']]   # A->Z, shift=morning, 1:1 with messages
        assert evening == [ids['erin']]
        for x in ('erin', 'nora', 'bob', 'dave'):           # excluded from morning
            assert ids[x] not in morning
        assert ids['nora'] not in evening                   # no shift -> never auto-audited
    eng.dispose()


def test_morning_batch_fixed_window_and_stagger():
    eng = _engine(); S = sessionmaker(bind=eng)
    with S() as db:
        ids = _seed(db)
        sched._last_handled.clear()
        # Before morning gen time, no morning jobs (evening has an eligible emp but its
        # gen time already passed earlier in the day, so it may queue separately).
        sched.ensure_daily_batch(db, now_utc=MORN_GEN - timedelta(minutes=1))
        assert db.scalar(select(AuditJob.id).where(AuditJob.period_label.like('Morning%'))) is None
        sched._last_handled.clear()
        sched.ensure_daily_batch(db, now_utc=MORN_NOW)
        jobs = db.scalars(select(AuditJob).where(AuditJob.period_label.like('Morning%')).order_by(AuditJob.scheduled_for)).all()
        assert [j.employee_id for j in jobs] == [ids['alice'], ids['charlie']]      # A->Z
        assert all(j.auto_generated and j.hours == 25 for j in jobs)
        assert _n(jobs[0].scheduled_for) == _n(MORN_GEN)                            # 18:30 PKT
        assert _n(jobs[1].scheduled_for) == _n(MORN_GEN + timedelta(minutes=20))    # +20 min
        # Window is FIXED to 18:00 PKT for BOTH, not each slot (the key requirement).
        assert _n(jobs[0].range_end) == _n(MORN_WINDOW_END)
        assert _n(jobs[1].range_end) == _n(MORN_WINDOW_END)
        assert _n(jobs[0].range_start) == _n(MORN_WINDOW_END - timedelta(hours=25))
        # Idempotent even with the per-process guard cleared.
        sched._last_handled.clear()
        before = len(db.scalars(select(AuditJob)).all())
        sched.ensure_daily_batch(db, now_utc=MORN_NOW + timedelta(minutes=5))
        assert len(db.scalars(select(AuditJob)).all()) == before
    eng.dispose()


def test_evening_batch_fixed_window():
    eng = _engine(); S = sessionmaker(bind=eng)
    with S() as db:
        ids = _seed(db)
        sched._last_handled.clear()
        sched.ensure_daily_batch(db, now_utc=EVE_NOW)
        jobs = db.scalars(select(AuditJob).where(AuditJob.period_label.like('Evening%')).order_by(AuditJob.scheduled_for)).all()
        assert [j.employee_id for j in jobs] == [ids['erin']]
        assert _n(jobs[0].scheduled_for) == _n(EVE_GEN)                 # 2:30 AM PKT
        assert _n(jobs[0].range_end) == _n(EVE_WINDOW_END)             # window ends 2:00 AM PKT
        assert _n(jobs[0].range_start) == _n(EVE_WINDOW_END - timedelta(hours=25))
    eng.dispose()


def test_worker_gating_respects_scheduled_for():
    """A future scheduled job is skipped; a due one and a manual (NULL) one are
    eligible, earliest slot first (mirrors the worker's pending selection)."""
    eng = _engine(); S = sessionmaker(bind=eng)
    with S() as db:
        a = _emp(db, 'A', '001', 'morning')
        future = AuditJob(employee_id=a.id, requested_by=a.id, scheduled_for=MORN_NOW + timedelta(hours=1), auto_generated=True)
        due = AuditJob(employee_id=a.id, requested_by=a.id, scheduled_for=MORN_NOW - timedelta(minutes=5), auto_generated=True)
        manual = AuditJob(employee_id=a.id, requested_by=a.id, scheduled_for=None)
        db.add_all([future, due, manual]); db.commit()

        def pick(now):
            stmt = (select(AuditJob).where(AuditJob.status == 'pending',
                    or_(AuditJob.scheduled_for.is_(None), AuditJob.scheduled_for <= now))
                    .order_by(AuditJob.scheduled_for.asc().nullsfirst(), AuditJob.id).limit(1))
            return db.scalars(stmt).first()

        assert pick(MORN_NOW).scheduled_for is None         # manual (NULL) sorts first
        db.delete(manual); db.delete(due); db.commit()
        assert pick(MORN_NOW) is None                        # future job gated out
        assert pick(MORN_NOW + timedelta(hours=2)) is not None
    eng.dispose()
