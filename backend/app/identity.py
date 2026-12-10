"""CSR Desktop 3.0 Phase 5: cross-collector identity rules (Chrome extension EXT 3.0.26 <-> Desktop provider).

Verified source formats (docs/IDENTITY_COMPATIBILITY.md):
- Extension conversation id = casefold(waId) read from WhatsApp Web internals: '<digits>@c.us', '<digits>@lid' or
  '<id>@g.us'; when no waId is readable it falls back to the casefolded chat TITLE (+ legacy_id) - a name key.
- Desktop conversation id = '<digits>@c.us' (phone JID preferred) / '<digits>@lid' / '<id>@g.us', plus `aliases`:
  the other form WhatsApp itself reported for the same chat (key.remoteJidAlt / chat pnJid|lidJid).
- Message ids: legacy 'true|false_<chat>_<ID>[_<participant>]' or bare '<ID>' (upper-case hex).
Rules: identities are WhatsApp identifiers only (never names / text / timestamps); an identifier can belong to one
conversation per employee (unique constraint); anything ambiguous is HELD (ingest_reviews), never merged."""
import hashlib, json, re
from datetime import datetime, timezone, timedelta
from sqlalchemy import select, func, or_
from sqlalchemy.exc import IntegrityError
from . import models

_LEGACY_ID = re.compile(r'^(?:true|false)_([^_\s]+)_([^_\s]+)(?:_.*)?$', re.I)
_JID = re.compile(r'^([0-9][0-9-]*)(?::\d+)?@(c\.us|s\.whatsapp\.net|lid|g\.us)$')
DESKTOP = 'desktop'
MATCH_WINDOW = timedelta(seconds=120)


def bare_source_id(source: str) -> str:
    """Canonical message identity: the WhatsApp message id itself, upper-case (participant suffix ignored)."""
    s = (source or '').strip()
    m = _LEGACY_ID.match(s)
    if m:
        s = m.group(2)
    return s.upper()[:64]


def norm_jid(value: str):
    s = (value or '').strip().casefold()
    m = _JID.match(s)
    if not m:
        return None
    server = 'c.us' if m.group(2) == 's.whatsapp.net' else m.group(2)
    return f'{m.group(1)}@{server}'


def jid_kind(j: str) -> str:
    return 'group' if j.endswith('@g.us') else 'lid' if j.endswith('@lid') else 'pn'


def ext_key(external: str) -> str:
    return hashlib.sha256(external.encode('utf-8')).hexdigest()


def chat_identifiers(chat, external: str):
    """Verified identifiers of one submitted chat: primary (its id, if a JID) + same-category aliases."""
    primary = norm_jid(external)
    if not primary:
        return None, []
    ids = [primary]
    group = jid_kind(primary) == 'group'
    for a in (getattr(chat, 'aliases', None) or [])[:4]:
        j = norm_jid(a)
        if j and j not in ids and (jid_kind(j) == 'group') == group:  # never link a group with a person
            ids.append(j)
    return primary, ids


def resolve_conversation(db, employee_id: int, chat, external: str, key: str):
    """-> (conversation | None, identifiers, conflict_ids | None). Exact key first (existing behaviour),
    then verified aliases. More than one candidate = ambiguous -> caller must hold, never merge."""
    primary, ids = chat_identifiers(chat, external)
    exact = db.scalar(select(models.Conversation).where(models.Conversation.employee_id == employee_id,
                                                        models.Conversation.external_key == key))
    if exact or not primary:
        return exact, ids, None
    cands = set(db.scalars(select(models.ConversationAlias.conversation_id).where(
        models.ConversationAlias.employee_id == employee_id, models.ConversationAlias.alias.in_(ids))).all())
    other_keys = [ext_key(a) for a in ids if a != external]
    if other_keys:
        cands |= set(db.scalars(select(models.Conversation.id).where(
            models.Conversation.employee_id == employee_id, models.Conversation.external_key.in_(other_keys))).all())
    if len(cands) == 1:
        return db.get(models.Conversation, cands.pop()), ids, None
    if len(cands) > 1:
        return None, ids, sorted(cands)
    return None, ids, None


def record_aliases(db, employee_id: int, conv, ids, source: str):
    """Attach verified identifiers to conv. Returns identifiers already owned by ANOTHER conversation."""
    if not ids:
        return []
    have = {a.alias: a.conversation_id for a in db.scalars(select(models.ConversationAlias).where(
        models.ConversationAlias.employee_id == employee_id, models.ConversationAlias.alias.in_(ids))).all()}
    conflicts = []
    for i, a in enumerate(ids):
        if a in have:
            if have[a] != conv.id:
                conflicts.append((a, have[a]))
            continue
        evidence = ('desktop_jid' if source == DESKTOP else 'extension_waid') if i == 0 else 'whatsapp_alt'
        try:
            with db.begin_nested():
                db.add(models.ConversationAlias(employee_id=employee_id, conversation_id=conv.id, alias=a,
                                                kind=jid_kind(a), evidence=evidence))
                db.flush()
        except IntegrityError:  # recorded concurrently by the other collector
            pass
    return conflicts


def hold(db, employee_id: int, kind: str, reason: str, payload: dict, *, conversation_id=None, candidates='', source=''):
    """Keep an unresolved record recoverable (idempotent per payload). Returns True if newly held."""
    body = json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str)
    digest = hashlib.sha256(f'{kind}\0{conversation_id}\0{body}'.encode('utf-8')).hexdigest()
    try:
        with db.begin_nested():
            db.add(models.IngestReview(employee_id=employee_id, conversation_id=conversation_id, kind=kind,
                                       reason=reason[:300], candidates=str(candidates)[:300], source=source or '',
                                       payload=body, payload_hash=digest))
            db.flush()
        return True
    except IntegrityError:
        return False


def _utc(dt):
    return dt if dt is None or dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def probable_twin(db, conversation_id: int, m, occurred, *, keyed: bool):
    """An existing row of the OTHER identity kind (keyed = has a WhatsApp id) that may be the same message:
    same direction, media and exact text within 2 minutes. Used only to HOLD (not to merge / drop)."""
    if occurred is None or not (m.text or '').strip():
        return None
    q = select(models.Message.id).where(
        models.Message.conversation_id == conversation_id, models.Message.from_me == bool(m.fromMe),
        models.Message.media == (m.media or ''), models.Message.text == m.text,
        models.Message.occurred_at.between(occurred - MATCH_WINDOW, occurred + MATCH_WINDOW),
        models.Message.source_key.is_not(None) if keyed else models.Message.source_key.is_(None))
    return db.scalar(q.limit(1))


def enrich(db, saved, m, *, desktop: bool, occurred=None, quality='unknown') -> int:
    """Same WhatsApp message seen again: fill gaps, never blank or downgrade verified data. Returns voice assets added.
    Desktop = WhatsApp protocol key (direction verified). Extension input on a Desktop row may only fill empty fields."""
    added = 0
    inc = (m.media or '').strip().lower()
    sm = (saved.media or '').strip().lower()
    if desktop:
        saved.from_me = bool(m.fromMe)
        if saved.source_kind is None and not saved.source_message_id:
            saved.source_message_id = m.source_message_id
        if m.text and sm not in ('voice', 'audio', 'call') and (not saved.text or getattr(m, 'edited', False)):
            saved.text = m.text
    if m.sender and not saved.sender:
        saved.sender = m.sender
    if inc in ('voice', 'audio') and sm in ('', 'image') and not (saved.text or '').strip():
        saved.media = inc  # metadata-only placeholder of the SAME message id becomes the voice note
        sm = inc
    if inc == 'call' and sm in ('', 'system') and not (saved.text or '').strip():
        saved.media = 'call'
        sm = 'call'
    if inc == sm and inc in ('voice', 'audio', 'call', 'video') and m.mediaDuration and not saved.media_duration:
        saved.media_duration = m.mediaDuration  # unknown -> known only; a valid duration is never overwritten
    if sm in ('voice', 'audio'):
        asset = db.scalar(select(models.VoiceAsset).where(models.VoiceAsset.message_id == saved.id))
        if not asset:
            db.add(models.VoiceAsset(message_id=saved.id, status='pending'))
            added += 1
        elif asset.status == 'source_missing' and saved.source_message_id:
            asset.status = 'pending'
    if saved.occurred_at is None and occurred is not None:
        saved.occurred_at, saved.time_quality = occurred, quality
    return added


def insert_rows(db, rows):
    """Insert new messages (dicts) for one chat. Fast path: a single batched flush. On a unique violation (the
    other collector inserted one of them concurrently) fall back to one savepoint per row and skip duplicates."""
    if not rows:
        return []
    try:
        with db.begin_nested():
            objs = [models.Message(**r) for r in rows]
            db.add_all(objs)
            db.flush()
        return objs
    except IntegrityError:
        pass
    out = []
    for r in rows:
        try:
            with db.begin_nested():
                o = models.Message(**r)
                db.add(o)
                db.flush()
            out.append(o)
        except IntegrityError:
            continue
    return out


def _digits(v):
    d = re.sub(r'\D', '', v or '')
    return d if 7 <= len(d) <= 15 else ''


def _legacy_chat(source):
    m = _LEGACY_ID.match((source or '').strip())
    return norm_jid(m.group(1)) if m else None


def name_fallback_conflict(db, employee_id: int, chat, external: str, exact):
    """EXT 3.0.26 keys a chat by its casefolded NAME when no WhatsApp id was readable. A name is not an identity:
    before such a payload may use (or create) the name-keyed conversation, compare every verified signal it carries
    (chat JID inside legacy message ids, visible phone number) with what is known. Any contradiction, or a
    verified-identity conversation with the same name, -> reason string (caller holds the chat). None = no evidence
    against the existing behaviour."""
    jids = {j for m in chat.messages for j in (_legacy_chat(m.source_message_id), _legacy_chat(m.id)) if j}
    if len(jids) > 1:
        return 'Name-keyed chat carries messages of more than one WhatsApp chat'
    number = _digits(chat.contact_number)
    same_name_verified = db.scalars(select(models.Conversation.id).where(
        models.Conversation.employee_id == employee_id, models.Conversation.wa_id.is_not(None),
        func.lower(models.Conversation.title) == external)).all()
    if same_name_verified:
        return 'A conversation with a verified WhatsApp id has the same name; name alone cannot identify the customer'
    if exact is None:
        return None
    if number and _digits(exact.contact_number) and number != _digits(exact.contact_number):
        return 'Same name, different phone number than the existing name-keyed conversation'
    if jids:
        known = {exact.wa_id} if exact.wa_id else set()
        known |= set(db.scalars(select(models.ConversationAlias.alias).where(models.ConversationAlias.conversation_id == exact.id)).all())
        for s in db.scalars(select(models.Message.source_message_id).where(
                models.Message.conversation_id == exact.id, or_(models.Message.source_message_id.ilike('true_%'), models.Message.source_message_id.ilike('false_%'))).limit(500)):
            j = _legacy_chat(s)
            if j:
                known.add(j)
        if known and not (jids & known):
            return 'Same name, but the messages belong to a different WhatsApp chat than the existing conversation'
    return None


def call_twin(db, conversation_id: int, m, occurred, *, desktop: bool):
    """Calls carry different ids per collector (extension: chat row id; Desktop: WhatsApp call id). A call row from
    the OTHER collector, same direction, within 2 minutes -> possibly the same call: hold, never insert twice."""
    if occurred is None:
        return None
    other = models.Message.source_kind.is_(None) if desktop else models.Message.source_kind == DESKTOP
    return db.scalar(select(models.Message.id).where(
        models.Message.conversation_id == conversation_id, func.lower(models.Message.media) == 'call',
        models.Message.from_me == bool(m.fromMe), other,
        models.Message.occurred_at.between(occurred - MATCH_WINDOW, occurred + MATCH_WINDOW)).limit(1))
