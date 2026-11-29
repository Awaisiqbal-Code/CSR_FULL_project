"""The name->@lid transition must NOT create a duplicate contact. When a chat is
seen with a stable @lid for the first time, the backend adopts the conversation
the old name-keyed sync created (matched by the legacy_id hint) instead of making
a second row. Isolated SQLite API test; never touches restored PostgreSQL."""
import os
os.environ.setdefault("DATABASE_URL", "postgresql+psycopg://dummy:dummy@127.0.0.1:5432/csr_isolated_test")
os.environ.setdefault("APP_ENV", "development")
os.environ.setdefault("JWT_SECRET", "local-isolated-test-only-key-value-abcdefghijklmnopqrstuvwxyz123456789")
import pytest
pytest.importorskip("psycopg", reason="Isolated API integration requires project PostgreSQL driver")
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, func
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
from app.main import app, get_db, current_user
from app.db import Base
from app.models import Conversation, Message


def test_lid_adopts_name_row_instead_of_duplicating():
    eng = create_engine('sqlite+pysqlite:///:memory:', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    try:
      with Session(eng) as d:
        from app.models import User
        d.add(User(full_name='Counselor', email='c@test.invalid', employee_code='901',
                   whatsapp_number='+923001111111', password_hash='t', role='employee', active=True, approved=True))
        d.commit()
        user = d.scalar(select(User))
        app.dependency_overrides[current_user] = lambda: user
        app.dependency_overrides[get_db] = lambda: d
        try:
            c = TestClient(app)
            # 1) Old-style sync: name-keyed chat (no @lid), one message.
            r = c.post('/sync/chats', json={'chats': [
                {'title': 'Dr Ahmar Awan', 'id': 'dr ahmar awan',
                 'messages': [{'id': 'm1', 'sender': 'Contact', 'fromMe': False, 'text': 'old message'}]}
            ], 'unread_count': 0})
            assert r.status_code == 200, r.text
            assert d.scalar(select(func.count()).select_from(Conversation)) == 1
            name_conv = d.scalar(select(Conversation))
            assert name_conv.wa_id is None

            # 2) New-style sync: same contact now carries a stable @lid, with the
            #    legacy name key as the hint. Must ADOPT, not duplicate.
            r = c.post('/sync/chats', json={'chats': [
                {'title': 'Dr Ahmar Awan', 'id': '172246089875519@lid', 'legacy_id': 'dr ahmar awan',
                 'messages': [{'id': 'm2', 'sender': 'You', 'fromMe': True, 'text': 'new reply'}]}
            ], 'unread_count': 0})
            assert r.status_code == 200, r.text

            convs = d.scalars(select(Conversation)).all()
            assert len(convs) == 1, 'adoption must not create a second row'
            adopted = convs[0]
            assert adopted.id == name_conv.id, 'the original row was adopted'
            assert adopted.wa_id == '172246089875519@lid', '@lid now attached to the original row'
            texts = {m.text for m in d.scalars(select(Message)).all()}
            assert texts == {'old message', 'new reply'}, 'both messages live in one conversation'
        finally:
            app.dependency_overrides.clear()
    finally:
        eng.dispose()
