"""Daily automatic, SHIFT-BASED audit scheduling (deterministic; run by the worker).

Each shift has a generation time and a window-anchor time (local to
AUDIT_SCHEDULE_TZ). When a shift's generation time has passed for the day, one audit
is queued per eligible employee in that shift -- an active, approved employee with
that shift AND at least one non-group (1:1) chat that has messages -- ordered A->Z by
name, each staggered AUDIT_SCHEDULE_GAP_MINUTES after the previous.

Crucially, every audit in a shift uses the SAME report window: the fixed
AUDIT_SCHEDULE_WINDOW_HOURS ending at the shift's window-anchor time. The staggered
``scheduled_for`` only gates WHEN the worker runs the job, so an employee the queue
reaches at 11 PM still gets the 6 PM-anchored window, not an 11 PM-anchored one.

Employees with no shift assigned get no automatic audit. Manual audits
(scheduled_for NULL) are untouched and still run immediately.
"""
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from sqlalchemy import select, func, not_
from sqlalchemy.orm import Session
from .models import User, Conversation, Message, AuditJob
from .analysis import group_conversation_condition
from . import config

# Per-process guard keyed by (shift, local_date) so we don't re-run the (heavier)
# eligibility query every loop once a shift's batch for the day is handled. The DB
# check below is the real source of truth.
_last_handled: dict[tuple[str, object], bool] = {}

# shift -> (gen_hour, gen_min, window_hour, window_min, label)
def _shifts():
    return {
        'morning': (config.AUDIT_MORNING_GEN_HOUR, config.AUDIT_MORNING_GEN_MIN,
                    config.AUDIT_MORNING_WINDOW_HOUR, config.AUDIT_MORNING_WINDOW_MIN,
                    'Morning shift · last 25 hours'),
        'evening': (config.AUDIT_EVENING_GEN_HOUR, config.AUDIT_EVENING_GEN_MIN,
                    config.AUDIT_EVENING_WINDOW_HOUR, config.AUDIT_EVENING_WINDOW_MIN,
                    'Evening shift · last 25 hours'),
    }


def schedule_tz():
    return ZoneInfo(config.AUDIT_SCHEDULE_TZ)


def _local_time_utc(now_utc: datetime, hour: int, minute: int) -> datetime:
    """UTC instant of today's local hour:minute in the schedule timezone."""
    local = now_utc.astimezone(schedule_tz())
    at_local = local.replace(hour=hour, minute=minute, second=0, microsecond=0)
    return at_local.astimezone(timezone.utc)


def eligible_employees(db: Session, shift: str):
    """Active, approved employees in `shift` with >=1 non-group chat that has
    messages, ordered case-insensitively by name (A->Z), then id for stable ties."""
    has_chat = (select(Conversation.id).where(
        Conversation.employee_id == User.id,
        not_(group_conversation_condition()),
        select(Message.id).where(Message.conversation_id == Conversation.id).exists(),
    ).exists())
    stmt = (select(User).where(
        User.role == 'employee', User.approved.is_(True), User.active.is_(True),
        User.shift == shift, has_chat)
        .order_by(func.lower(func.trim(User.full_name)), User.id))
    return list(db.scalars(stmt).all())


def _ensure_shift_batch(db: Session, now_utc: datetime, shift: str,
                        gh: int, gm: int, wh: int, wm: int, label: str) -> int:
    gen_start = _local_time_utc(now_utc, gh, gm)       # today's generation start
    if now_utc < gen_start:
        return 0  # this shift's generation time hasn't arrived yet today
    local_date = now_utc.astimezone(schedule_tz()).date()
    if _last_handled.get((shift, local_date)):
        return 0  # this process already handled this shift's batch today
    # Source of truth: has this shift's batch already been queued for today? Match by
    # this shift's label and a scheduled_for within 24h of today's generation start.
    window_end_check = gen_start + timedelta(hours=24)
    already = db.scalar(select(AuditJob.id).where(
        AuditJob.auto_generated.is_(True),
        AuditJob.period_label == label,
        AuditJob.scheduled_for >= gen_start, AuditJob.scheduled_for < window_end_check).limit(1))
    if already:
        _last_handled[(shift, local_date)] = True
        return 0
    # Fixed report window for the whole shift: WINDOW_HOURS ending at the anchor time.
    range_end = _local_time_utc(now_utc, wh, wm)
    range_start = range_end - timedelta(hours=config.AUDIT_SCHEDULE_WINDOW_HOURS)
    gap = timedelta(minutes=config.AUDIT_SCHEDULE_GAP_MINUTES)
    created = 0
    for i, emp in enumerate(eligible_employees(db, shift)):
        db.add(AuditJob(
            employee_id=emp.id, requested_by=emp.id,
            hours=config.AUDIT_SCHEDULE_WINDOW_HOURS,
            range_start=range_start, range_end=range_end,
            period_label=label, scheduled_for=gen_start + i * gap, auto_generated=True))
        created += 1
    if created:
        db.commit()
    _last_handled[(shift, local_date)] = True
    return created


def ensure_daily_batch(db: Session, now_utc: datetime | None = None) -> int:
    """Create today's scheduled audits for each shift once their generation time has
    passed. Returns the total number of audits queued (0 if none due / already done /
    disabled). Safe to call frequently."""
    if not config.AUDIT_SCHEDULE_ENABLED:
        return 0
    now_utc = now_utc or datetime.now(timezone.utc)
    total = 0
    for shift, (gh, gm, wh, wm, label) in _shifts().items():
        total += _ensure_shift_batch(db, now_utc, shift, gh, gm, wh, wm, label)
    return total
