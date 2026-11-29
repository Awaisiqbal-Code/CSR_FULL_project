"""Non-destructive merge of contacts split across two rows by the name->@lid key
change: the old name-keyed leftover's messages move into the @lid conversation
(de-duped), and the leftover is ARCHIVED (never deleted). Genuine same-name sets
(two @lid rows) are left untouched. In-memory SQLite; no real data."""
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base
from app.models import User, Conversation, Message
from app.main import _merge_superseded


def _session():
    eng = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    return sessionmaker(bind=eng)()


def _msg(conv_id, fp, text=''):
    return Message(conversation_id=conv_id, fingerprint=fp, sender='x', from_me=False, text=text,
                   timestamp='', media='', media_duration='', source_message_id='')


def test_merge_moves_leftover_messages_and_archives_it():
    db = _session()
    emp = User(full_name='Emp', email='e@t.invalid', employee_code='001', whatsapp_number='1',
               role='employee', approved=True, active=True, password_hash='x')
    db.add(emp); db.flush()
    # One contact split in two: the @lid row (new messages) + the old name row.
    target = Conversation(employee_id=emp.id, external_key='lid', title='Dr Ahmar Awan', wa_id='123@lid')
    leftover = Conversation(employee_id=emp.id, external_key='name', title='Dr Ahmar Awan', wa_id=None)
    other = Conversation(employee_id=emp.id, external_key='u', title='Unrelated', wa_id=None)  # no twin
    db.add_all([target, leftover, other]); db.flush()
    db.add_all([
        _msg(target.id, 'fp_shared', 'new'),          # already on the @lid row
        _msg(leftover.id, 'fp_shared', 'old copy'),   # duplicate -> must NOT move
        _msg(leftover.id, 'fp_old', 'old unique'),    # unique -> must move
        _msg(other.id, 'fp_other', 'unrelated'),
    ]); db.flush()

    # Dry run reports the move and writes nothing.
    rep = _merge_superseded(db, dry_run=True)
    assert rep['groups_merged'] == 1 and rep['messages_moved'] == 1
    assert rep['details'][0]['title'] == 'Dr Ahmar Awan'
    db.refresh(leftover)
    assert leftover.archived is False
    assert db.scalar(select(Message).where(Message.fingerprint == 'fp_old')).conversation_id == leftover.id

    # Real run: the unique message moves to the @lid row, the leftover is archived,
    # the duplicate stays behind (no copy), nothing is deleted.
    rep = _merge_superseded(db, dry_run=False)
    assert rep['messages_moved'] == 1 and rep['conversations_merged'] == 1
    for c in (target, leftover, other): db.refresh(c)
    assert leftover.archived is True and target.archived is False
    assert db.scalar(select(Message).where(Message.fingerprint == 'fp_old')).conversation_id == target.id
    assert db.scalar(select(Message).where(Message.fingerprint == 'fp_shared', Message.text == 'old copy')).conversation_id == leftover.id
    assert len(db.scalars(select(Message)).all()) == 4  # nothing deleted
    assert other.archived is False

    # Idempotent: a second run finds nothing to merge.
    assert _merge_superseded(db, dry_run=False)['groups_merged'] == 0


def test_two_lid_rows_same_name_are_never_merged():
    # Two genuinely different same-name contacts (each with its own @lid) plus an
    # old name leftover must be LEFT ALONE: we cannot know which @lid the leftover
    # belongs to, so merging could mix two people. Must stay untouched.
    db = _session()
    emp = User(full_name='Emp', email='e@t.invalid', employee_code='001', whatsapp_number='1',
               role='employee', approved=True, active=True, password_hash='x')
    db.add(emp); db.flush()
    a = Conversation(employee_id=emp.id, external_key='k1', title='Hammad', wa_id='111@lid')
    b = Conversation(employee_id=emp.id, external_key='k2', title='Hammad', wa_id='222@lid')
    old = Conversation(employee_id=emp.id, external_key='k3', title='Hammad', wa_id=None)
    db.add_all([a, b, old]); db.flush()
    rep = _merge_superseded(db, dry_run=False)
    assert rep['groups_merged'] == 0 and rep['messages_moved'] == 0
    for c in (a, b, old): db.refresh(c)
    assert not any(c.archived for c in (a, b, old))
