import hashlib, json, re, uuid
from pathlib import Path
from zoneinfo import ZoneInfo
from datetime import datetime, timezone, timedelta, date, time
from contextlib import asynccontextmanager
from sqlalchemy import select, func, distinct, and_, or_, not_, delete, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from fastapi import FastAPI, Depends, HTTPException, Response, Query, Request
from fastapi.responses import JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from . import models
from .db import get_db, create_tables
from .security import hash_password, check_password, token_for, current_user, admin_only, assert_scope
from .sync_permissions import router as sync_permissions_router, resolve_permission, revoke_all_for_employee, bearer as _sp_bearer
from .schemas import SignUp, Login, Approval, ShiftSet, SyncIn, AuditRequest, ContactCorrection, VoiceUpload, VoiceFailure, AdminPasswordSet, PasswordChangeRequest, DrillPdf
from . import reporting
from .analysis import classify, build_summary, group_conversation_condition
from .config import production_check
from .sync_windows import since_for_sync
from .media_recovery import can_promote_image_to_voice, can_promote_call_placeholder
from . import identity as ident
from . import rate_limit as rl


def rl_user(group):
    """Phase 8: per-employee rate limit (identity from the already-authenticated session / B1 token)."""
    def dep(user: models.User = Depends(current_user), db: Session = Depends(get_db)):
        rl.enforce(db, group, identity=user.id)
    return dep


def rl_admin(group):
    def dep(user: models.User = Depends(admin_only), db: Session = Depends(get_db)):
        rl.enforce(db, group, identity=user.id)
    return dep
from .legacy_dates import infer_date_order, recover_message_date, recover_with_company_evidence
from .metrics import is_call_event, is_message_record
from .voice_storage import decode_audio_url, write_audio, read_audio
from .chat_overview import analyze_message_rows,resolve_from_me,call_duration_seconds,collapse_echoes
from .inbox_ordering import recent_conversation_order

@asynccontextmanager
async def lifespan(app):
    production_check()
    create_tables()
    yield

app=FastAPI(title='Scholarshiphive CSR API',version='3.0.0', lifespan=lifespan, docs_url='/docs')
app.include_router(sync_permissions_router)  # B1 (CSR Desktop 3.0, additive)
_WEB = Path(__file__).resolve().parents[2] / 'admin-web'
if _WEB.exists():
    app.mount('/admin-assets', StaticFiles(directory=str(_WEB)), name='admin-assets')
    @app.get('/admin', include_in_schema=False)
    def admin_page():
        return FileResponse(str(_WEB / 'index.html'), headers={'Cache-Control':'no-store'})


def person(u):
    return {'id':u.id,'name':u.full_name,'email':u.email,'employee_code':u.employee_code,'phone':u.phone,
            'whatsapp_number':u.whatsapp_number,'department':u.department,'designation':u.designation,
            'role':u.role,'approved':u.approved,'active':u.active,'shift':u.shift,'created_at':u.created_at.isoformat(),
            'pending_password_change':bool(u.pending_password_hash),
            'pending_password_requested_at':u.pending_password_requested_at.isoformat() if u.pending_password_requested_at else None}

def log_event(db,actor,action,subject=None,source=None):
    db.add(models.SecurityEvent(actor_id=actor,action=action,subject_id=subject,source=source))

_UA_FAMILIES=(('Edg/','Edge'),('OPR/','Opera'),('Chrome/','Chrome'),('Firefox/','Firefox'),('Safari/','Safari'),('python-httpx','httpx'),('python-requests','requests'),('node','node'),('curl/','curl'),('Electron/','Electron'),('testclient','testclient'))
def auth_source(request:Request)->str:
    """Phase 9: sanitized authentication source for the audit trail - client address (trusted-proxy rule) + client family
    only. Never credentials, cookies, tokens or the full user-agent string."""
    ua=(request.headers.get('user-agent') or '')[:300]
    fam=next((n for k,n in _UA_FAMILIES if k.lower() in ua.lower()),'other' if ua else 'none')
    return f'ip={rl.client_ip(request)[:45]} ua={fam}'

@app.get('/health')
def health():return {'ok':True,'service':'csr-api'}

# Phase 8.5: CSR Desktop compatibility descriptor (public, no secrets, no tenant data). A Desktop installation verifies
# this BEFORE sending any employee credential. It proves API compatibility only - NOT authorization (licence: Phase 8.6).
DESKTOP_COMPAT={'service':'csr-api','api':'csr-desktop-sync','api_version':1,
    'capabilities':['sync_permissions','consent_horizon','source_checkpoints','desktop_source','conversation_aliases','ingest_reviews','rate_limits'],
    'limits':{'messages_per_chat':20000,'chats_per_request':200}}
@app.get('/desktop/compat')
def desktop_compat():return DESKTOP_COMPAT

@app.post('/auth/signup',status_code=201,dependencies=[Depends(rl.by_ip('signup'))])
def signup(data:SignUp,db:Session=Depends(get_db)):
    number=re.sub(r'\s+','',data.whatsapp_number)
    if not re.fullmatch(r'\+?[0-9]{7,18}',number):raise HTTPException(422,'Enter your WhatsApp number with country code')
    # PostgreSQL users.id is an auto-incrementing integer. Allocate the record first,
    # then issue a public EMP-xxxxxxxx code from its immutable primary key.
    # A unique temporary code is used only inside this single DB transaction.
    u=models.User(full_name=data.full_name.strip(),email=str(data.email).lower(),
        employee_code='TMP-'+uuid.uuid4().hex,whatsapp_number=number,
        password_hash=hash_password(data.password),phone=data.phone.strip(),
        department=data.department.strip(),designation=data.designation.strip(),
        role='employee',approved=False)
    db.add(u)
    try:
        db.flush()  # Allocates users.id without committing a temporary employee code.
        code=f'EMP-{u.id:08d}'
        # Preserve any legacy manually assigned IDs; avoid colliding with existing codes.
        suffix=1
        while db.scalar(select(models.User.id).where(models.User.employee_code==code,models.User.id!=u.id)) is not None:
            code=f'EMP-{u.id:08d}-{suffix}'
            suffix+=1
        u.employee_code=code
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409,'Email or WhatsApp number already registered')
    return {'ok':True,'message':f'Signup received. Your Employee ID is {u.employee_code}. Admin approval required before login.',
            'user_id':u.id,'employee_code':u.employee_code}

@app.post('/auth/login')
def login(data:Login,request:Request,db:Session=Depends(get_db)):
    rl.enforce(db,'login',identity=str(data.email).lower(),ip=rl.client_ip(request))  # Phase 8
    u=db.scalar(select(models.User).where(models.User.email==str(data.email).lower()))
    src=auth_source(request)
    if not u or not check_password(data.password,u.password_hash):
        # Phase 9: failed sign-ins are audited too (actor only when the account exists; no e-mail/password stored)
        log_event(db,u.id if u else None,'login_failed',u.id if u else None,src);db.commit()
        raise HTTPException(401,'Invalid email or password')
    if not u.approved:log_event(db,u.id,'login_refused_pending',u.id,src);db.commit();raise HTTPException(403,'Pending admin approval')
    if not u.active:log_event(db,u.id,'login_refused_disabled',u.id,src);db.commit();raise HTTPException(403,'Account disabled')
    log_event(db,u.id,'login',u.id,src);db.commit()
    return {'access_token':token_for(u),'token_type':'bearer','user':person(u)}

@app.post('/auth/request-password-change')
def request_password_change(data:PasswordChangeRequest,db:Session=Depends(get_db)):
    # Unauthenticated (the employee forgot their password). The new password is stored
    # as PENDING and only takes effect once an admin approves it from the Team tab. The
    # response is always the same to avoid revealing whether an email exists.
    u=db.scalar(select(models.User).where(models.User.email==str(data.email).lower()))
    if u and u.role=='employee' and u.approved:
        u.pending_password_hash=hash_password(data.new_password)
        u.pending_password_requested_at=datetime.now(timezone.utc)
        log_event(db,u.id,'password_change_requested',u.id);db.commit()
    return {'ok':True,'message':'Your password change request was submitted. The new password will work once an admin approves it.'}

@app.get('/auth/me')
def me(user:models.User=Depends(current_user)):return person(user)

@app.post('/auth/logout')
def logout(user:models.User=Depends(current_user),db:Session=Depends(get_db)):
    user.token_version+=1;log_event(db,user.id,'logout',user.id);db.commit()
    return {'ok':True}

@app.get('/admin/employees')
def employees(user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    return {'employees':[person(u) for u in db.scalars(select(models.User).order_by(models.User.id)).all()]}

@app.get('/admin/employee-cards')
def admin_employee_cards(start:date|None=None,end:date|None=None,
                         user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    """Small admin-only aggregates for counselor cards; never exposes chat content.

    Date-filtered chats use exactly the saved/updated OR dated message rule
    used by /admin/analytics and /conversations. Messages use event dates only.
    Unread is intentionally the latest per-counselor snapshot, not historical.
    """
    if (start is None)!=(end is None):
        raise HTTPException(422,'Provide both start and end dates or neither')
    if start is not None and (end<start or (end-start).days>730):
        raise HTTPException(422,'Select a valid range of up to 731 days')
    begin=stop=None
    if start is not None:
        tz=ZoneInfo('Asia/Karachi')
        begin=datetime.combine(start,time.min,tzinfo=tz).astimezone(timezone.utc)
        stop=datetime.combine(end+timedelta(days=1),time.min,tzinfo=tz).astimezone(timezone.utc)
    cq=(select(models.Conversation.employee_id,func.count(models.Conversation.id))
         .group_by(models.Conversation.employee_id))
    if begin is not None:
        cq=cq.where(or_(
            and_(models.Conversation.first_seen_at>=begin,models.Conversation.first_seen_at<stop),
            and_(models.Conversation.last_seen_at>=begin,models.Conversation.last_seen_at<stop),
            select(models.Message.id).where(
                models.Message.conversation_id==models.Conversation.id,
                models.Message.occurred_at>=begin,models.Message.occurred_at<stop,
                is_message_record(models.Message.media)).exists()
        ))
    conversation_counts=dict(db.execute(cq).all())
    mq=(select(models.Conversation.employee_id,func.count(models.Message.id))
        .join(models.Message,models.Message.conversation_id==models.Conversation.id)
        .where(is_message_record(models.Message.media))
        .group_by(models.Conversation.employee_id))
    if begin is not None:
        mq=mq.where(models.Message.occurred_at>=begin,models.Message.occurred_at<stop)
    message_counts=dict(db.execute(mq).all())
    latest_ids=(select(models.SyncLog.employee_id,func.max(models.SyncLog.id).label('latest_id'))
                .group_by(models.SyncLog.employee_id).subquery())
    unread=dict(db.execute(
        select(models.SyncLog.employee_id,models.SyncLog.unread_excluded)
        .join(latest_ids,models.SyncLog.id==latest_ids.c.latest_id)).all())
    # Most recent successful sync time per counsellor (for card ordering + display).
    last_sync=dict(db.execute(select(models.SyncLog.employee_id,func.max(models.SyncLog.created_at))
                   .group_by(models.SyncLog.employee_id)).all())
    # Main dashboard shows only APPROVED counsellors (pending/unapproved accounts are
    # managed from the Team tab, which lists everyone).
    people=db.scalars(select(models.User).where(models.User.role=='employee',models.User.approved.is_(True)).order_by(models.User.id)).all()
    items=[{'employee_id':u.id,'name':u.full_name,'employee_code':u.employee_code,
            'conversations':conversation_counts.get(u.id,0),'messages':message_counts.get(u.id,0),
            'unread_excluded':unread.get(u.id,0),
            'last_sync_at':last_sync[u.id].isoformat() if last_sync.get(u.id) else None} for u in people]
    # Order by most recent sync first; counsellors who never synced go last. Stable
    # sort keeps a name A-Z tiebreak within equal/again-null sync times.
    items.sort(key=lambda item:item['name'].lower())
    items.sort(key=lambda item:item['last_sync_at'] or '',reverse=True)
    return {'scope':'date_range' if begin is not None else 'all_time','employees':items,
            'note':'Unread excluded is the latest sync snapshot. Date-filtered messages require a source event date.'}


@app.patch('/admin/employees/{employee_id}')
def change_employee(employee_id:int,change:Approval,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    target=db.get(models.User,employee_id)
    if not target:raise HTTPException(404,'Employee not found')
    if target.role=='admin':raise HTTPException(403,'Admin status cannot be modified here')
    if change.approved is not None:target.approved=change.approved
    if change.active is not None:target.active=change.active
    target.token_version+=1
    if not target.active or not target.approved:  # B9: Desktop sync permission ends too
        revoke_all_for_employee(db,target.id,'employee_disabled' if not target.active else 'employee_unapproved')
    log_event(db,user.id,'employee_status_changed',target.id);db.commit()
    return {'ok':True,'employee':person(target)}

@app.post('/admin/employees/{employee_id}/shift')
def set_employee_shift(employee_id:int,data:ShiftSet,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    # Assign a work shift ('morning'/'evening') that drives the daily scheduled audit,
    # or clear it (null) so the employee gets no automatic report. Employees only.
    shift=(data.shift or '').strip().lower() or None
    if shift not in (None,'morning','evening'):
        raise HTTPException(422,"shift must be 'morning', 'evening', or null")
    target=db.get(models.User,employee_id)
    if not target:raise HTTPException(404,'Employee not found')
    if target.role!='employee':raise HTTPException(403,'Only employee shifts can be set here')
    target.shift=shift
    log_event(db,user.id,'employee_shift_changed',target.id);db.commit()
    return {'ok':True,'employee':person(target)}

@app.post('/admin/employees/{employee_id}/password')
def set_employee_password(employee_id:int,data:AdminPasswordSet,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    # Admin sets a counselor's password from the Team tab. Only employee accounts can
    # be changed here (never another admin). Existing employee sessions are invalidated.
    target=db.get(models.User,employee_id)
    if not target:raise HTTPException(404,'Employee not found')
    if target.role!='employee':raise HTTPException(403,'Only employee passwords can be changed here')
    target.password_hash=hash_password(data.password)
    target.token_version+=1
    revoke_all_for_employee(db,target.id,'password_reset')  # B9
    log_event(db,user.id,'employee_password_reset',target.id);db.commit()
    return {'ok':True,'employee_id':target.id}

@app.delete('/admin/employees/{employee_id}')
def delete_employee(employee_id:int,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    # Permanently remove a NON-active or UNAPPROVED employee and all of their synced
    # data. An approved+active employee must be disabled or have approval revoked first
    # (guards against deleting a live account by mistake). Admins are never deletable.
    target=db.get(models.User,employee_id)
    if not target:raise HTTPException(404,'Employee not found')
    if target.role=='admin':raise HTTPException(403,'Admin accounts cannot be deleted here')
    if target.approved and target.active:
        raise HTTPException(409,'Disable the account or revoke approval before deleting it')
    uid=target.id
    conv_ids=select(models.Conversation.id).where(models.Conversation.employee_id==uid)
    msg_ids=select(models.Message.id).where(models.Message.conversation_id.in_(conv_ids))
    db.execute(delete(models.ConversationAlias).where(models.ConversationAlias.employee_id==uid))
    db.execute(delete(models.IngestReview).where(models.IngestReview.employee_id==uid))
    db.execute(delete(models.SyncSourceCheckpoint).where(models.SyncSourceCheckpoint.employee_id==uid))
    db.execute(delete(models.VoiceAsset).where(models.VoiceAsset.message_id.in_(msg_ids)))
    db.execute(delete(models.Message).where(models.Message.conversation_id.in_(conv_ids)))
    db.execute(delete(models.Conversation).where(models.Conversation.employee_id==uid))
    db.execute(delete(models.SyncLog).where(models.SyncLog.employee_id==uid))
    db.execute(delete(models.SyncCheckpoint).where(models.SyncCheckpoint.employee_id==uid))
    db.execute(delete(models.SyncRun).where(models.SyncRun.employee_id==uid))
    # B1 Desktop sync permissions (already revoked by disable/unapprove) reference the user row.
    db.execute(delete(models.SyncPermission).where(models.SyncPermission.employee_id==uid))
    db.execute(delete(models.AuditJob).where(or_(models.AuditJob.employee_id==uid,models.AuditJob.requested_by==uid)))
    # Keep the audit trail but detach the actor reference so the user row can go.
    db.execute(update(models.SecurityEvent).where(models.SecurityEvent.actor_id==uid).values(actor_id=None))
    log_event(db,user.id,'employee_deleted',uid)
    db.delete(target)
    db.commit()
    return {'ok':True,'deleted':uid}

@app.post('/admin/employees/{employee_id}/password-change/approve')
def approve_password_change(employee_id:int,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    # Approve an employee's pending password change: the pending hash becomes the real
    # password and existing sessions are invalidated. Verify the request with the
    # employee before approving (the request itself is unauthenticated).
    target=db.get(models.User,employee_id)
    if not target:raise HTTPException(404,'Employee not found')
    if not target.pending_password_hash:raise HTTPException(409,'No pending password change for this employee')
    target.password_hash=target.pending_password_hash
    target.pending_password_hash=None;target.pending_password_requested_at=None
    target.token_version+=1
    revoke_all_for_employee(db,target.id,'password_changed')  # B9
    log_event(db,user.id,'password_change_approved',target.id);db.commit()
    return {'ok':True,'employee_id':target.id}

@app.post('/admin/employees/{employee_id}/password-change/reject')
def reject_password_change(employee_id:int,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    target=db.get(models.User,employee_id)
    if not target:raise HTTPException(404,'Employee not found')
    target.pending_password_hash=None;target.pending_password_requested_at=None
    log_event(db,user.id,'password_change_rejected',target.id);db.commit()
    return {'ok':True,'employee_id':target.id}

@app.get('/dashboard')
def dashboard(employee_id:int|None=None,user:models.User=Depends(current_user),db:Session=Depends(get_db)):
    is_admin=user.role=='admin'
    if is_admin:
        if employee_id is not None:
            selected=db.get(models.User,employee_id)
            if not selected or selected.role!='employee':
                raise HTTPException(404,'Employee not found')
        target_id=employee_id
    else:
        if employee_id is not None and employee_id!=user.id:
            raise HTTPException(403,'You can access only your own records')
        target_id=user.id

    c_stmt=select(func.count()).select_from(models.Conversation)
    m_stmt=select(func.count()).select_from(models.Message).join(models.Conversation)
    call_stmt=select(func.count()).select_from(models.Message).join(models.Conversation).where(is_call_event(models.Message.media))
    # Voice notes, media and text remain messages. WhatsApp call system placeholders
    # are retained separately, never misrepresented as counselor messages.
    m_stmt=m_stmt.where(is_message_record(models.Message.media))
    a_stmt=select(models.AuditJob.status,func.count()).group_by(models.AuditJob.status)
    sync_stmt=select(models.SyncLog).order_by(models.SyncLog.id.desc())
    if target_id is not None:
        c_stmt=c_stmt.where(models.Conversation.employee_id==target_id)
        m_stmt=m_stmt.where(models.Conversation.employee_id==target_id)
        call_stmt=call_stmt.where(models.Conversation.employee_id==target_id)
        a_stmt=a_stmt.where(models.AuditJob.employee_id==target_id)
        sync_stmt=sync_stmt.where(models.SyncLog.employee_id==target_id)
    counts=dict(db.execute(a_stmt).all())
    latest=db.scalars(sync_stmt.limit(1)).first()
    checkpoint=db.get(models.SyncCheckpoint,target_id) if target_id is not None else None
    # Phase 5: last successful sync from either collector (extension checkpoint or Desktop source watermark).
    desk=db.get(models.SyncSourceCheckpoint,(target_id,ident.DESKTOP)) if target_id is not None else None
    last_done=max([x if x.tzinfo else x.replace(tzinfo=timezone.utc) for x in (checkpoint.last_completed_at if checkpoint else None,desk.last_completed_at if desk else None) if x],default=None)
    if target_id is not None:
        unread=latest.unread_excluded if latest else 0
    else:
        # Company aggregate: latest unread snapshot per employee, NOT a sum of every sync.
        latest_per_employee=db.execute(select(models.SyncLog.employee_id,func.max(models.SyncLog.id))
            .join(models.User,models.User.id==models.SyncLog.employee_id)
            .where(models.User.role=='employee')
            .group_by(models.SyncLog.employee_id)).all()
        ids=[x[1] for x in latest_per_employee]
        unread=sum(x.unread_excluded for x in db.scalars(select(models.SyncLog)
            .where(models.SyncLog.id.in_(ids))).all()) if ids else 0
    return {'role':user.role,'selected_employee_id':target_id if is_admin else user.id,
        'employees':db.scalar(select(func.count()).select_from(models.User)
            .where(models.User.role=='employee')) if is_admin else 1,
        'chats':db.scalar(c_stmt),'messages':db.scalar(m_stmt),'call_placeholders':db.scalar(call_stmt),
        'unread_excluded':unread,
        'pending_audits':counts.get('pending',0)+counts.get('processing',0),
        'completed_audits':counts.get('completed',0),
        'last_sync_at':(last_done.isoformat() if last_done else (latest.created_at.isoformat() if latest and (target_id is None or not db.scalar(select(models.SyncRun.id).where(models.SyncRun.employee_id==target_id).limit(1))) else None)),
        'latest_sync_status':latest.status if latest else 'never',
        'note':'Unread metric is last observed excluded count, not guaranteed live WhatsApp state.'}

@app.get('/sync-permissions/me')
def sync_permission_me(auth=Depends(_sp_bearer),db:Session=Depends(get_db)):
    """B1 read-only own-stats for the Desktop: same canonical counts as /dashboard."""
    if not auth or not auth.credentials.startswith('csrsp_'):raise HTTPException(401,'Sync permission token required')
    perm,user=resolve_permission(auth.credentials,db)
    rl.enforce(db,'perm_me',identity=perm.id)  # Phase 8
    d=dashboard(employee_id=None,user=user,db=db)
    from .sync_permissions import _public
    # Phase 4: whatsapp_number lets the WhatsApp provider compare the linked account's verified identity
    # with the CSR record (it never assumes ownership when they differ or the record has no number).
    return {'employee':{'id':user.id,'employee_code':user.employee_code,'name':user.full_name,'email':user.email,
                        'whatsapp_number':user.whatsapp_number or ''},
            'permission':_public(perm),
            'stats':{'chats':d['chats'],'messages':d['messages'],'last_sync_at':d['last_sync_at'],
                     'latest_sync_status':d['latest_sync_status']}}

@app.post('/sync/start',dependencies=[Depends(rl_user('sync_run'))])
def start_sync(data:dict|None=None,user:models.User=Depends(current_user),db:Session=Depends(get_db)):
    if user.role!='employee':raise HTTPException(403,'Employee sync only')
    now_at=datetime.now(timezone.utc)
    # Phase 5: {'source':'desktop'} uses the Desktop provider's own watermark (same 8-day / 90-minute rules);
    # the extension (no source) keeps the existing sync_checkpoints semantics unchanged.
    source=ident.DESKTOP if isinstance(data,dict) and data.get('source')==ident.DESKTOP else None
    if source:
        checkpoint=db.get(models.SyncSourceCheckpoint,(user.id,source))
    else:
        checkpoint=db.get(models.SyncCheckpoint,user.id)
    previous=checkpoint.last_completed_at if checkpoint else None
    # First successful import: eight rolling 24-hour days. Subsequent syncs:
    # bounded overlap also rechecks media that became visible after an earlier sync.
    since_at=since_for_sync(now_at, previous)
    if (now_at-since_at).days>729:
        raise HTTPException(409,'Sync gap exceeds collector history limit; contact the admin for review')
    run=models.SyncRun(id=str(uuid.uuid4()),employee_id=user.id,since_at=since_at,
                       planned_until=now_at,initial=previous is None,source=source)
    db.add(run);db.commit()
    return {'run_id':run.id,'since_at':since_at.isoformat(),
            'until_at':now_at.isoformat(),'initial':run.initial,
            'window_hours':max(1,(now_at-since_at).total_seconds()/3600)}

@app.post('/sync/finish',dependencies=[Depends(rl_user('sync_run'))])
def finish_sync(data:dict,user:models.User=Depends(current_user),db:Session=Depends(get_db)):
    if user.role!='employee':raise HTTPException(403,'Employee sync only')
    run=db.get(models.SyncRun,str(data.get('run_id','')))
    if not run or run.employee_id!=user.id:raise HTTPException(404,'Sync run not found')
    if run.status=='completed':return {'ok':True,'completed_at':run.completed_at.isoformat(),'already_completed':True}
    if run.status!='processing':raise HTTPException(409,'Sync run is not active')
    if run.batches_saved<1:raise HTTPException(409,'Cannot finish a sync without an acknowledged upload')
    if run.source:
        checkpoint=db.get(models.SyncSourceCheckpoint,(user.id,run.source))
        if not checkpoint:
            checkpoint=models.SyncSourceCheckpoint(employee_id=user.id,source=run.source)
            db.add(checkpoint)
    else:
        checkpoint=db.get(models.SyncCheckpoint,user.id)
        if not checkpoint:
            checkpoint=models.SyncCheckpoint(employee_id=user.id)
            db.add(checkpoint)
    # Never move a checkpoint backwards when two browser windows overlap.
    existing=checkpoint.last_completed_at
    if not existing or run.planned_until>existing:checkpoint.last_completed_at=run.planned_until
    checkpoint.updated_at=datetime.now(timezone.utc)
    run.status='completed';run.completed_at=datetime.now(timezone.utc)
    db.commit()
    return {'ok':True,'completed_at':checkpoint.last_completed_at.isoformat()}

def _bare_source_id(source:str)->str:
    return ident.bare_source_id(source)

@app.post('/sync/chats',dependencies=[Depends(rl_user('sync_chats'))])
def sync_chats(data:SyncIn,user:models.User=Depends(current_user),db:Session=Depends(get_db)):
    # A user can sync only into their own server-selected employee account. Never trust employee_id from client.
    if user.role!='employee':raise HTTPException(403,'Employee sync only')
    run=None
    if data.sync_run_id:
        run=db.get(models.SyncRun,data.sync_run_id)
        if not run or run.employee_id!=user.id or run.status!='processing':
            raise HTTPException(409,'Invalid or inactive sync run')
    new_messages=0;new_call_placeholders=0;review=0
    voice_assets_added=0;held=0;unresolved=[]
    # A single employee's WhatsApp session has one date locale. Trusted exact
    # source/event pairs can disambiguate old strings such as 10/11/2026.
    # Limit the sample and never use previously recovered/inferred times as proof.
    dated_evidence=db.execute(select(
        models.Message.timestamp,models.Message.occurred_at,models.Message.time_quality
    ).join(models.Conversation).where(
        models.Conversation.employee_id==user.id,
        models.Message.occurred_at.is_not(None),
        models.Message.time_quality=='exact'
    ).order_by(models.Message.id.desc()).limit(3000)).all()
    employee_order=infer_date_order([r[0] for r in dated_evidence],dated_evidence)
    # Cross-employee source/exact-event evidence can help only when this
    # employee has no own locale signal AND the alternative interpretation
    # conflicts with the original eight-day ingestion window.
    # Original raw timestamps across company employees may include hard
    # calendar signals such as 31/10, even when occurred_at was recovered.
    # The fallback still requires the alternative interpretation to be
    # inconsistent with each message's original eight-day insertion window.
    company_evidence=db.execute(select(
        models.Message.timestamp,models.Message.occurred_at,models.Message.time_quality
    ).join(models.Conversation).join(models.User,models.Conversation.employee_id==models.User.id).where(
        models.User.role=='employee'
    ).order_by(models.Message.id.desc()).limit(20000)).all()
    company_order=infer_date_order([r[0] for r in company_evidence],company_evidence)
    for chat in data.chats:
        external=(chat.id or chat.title).strip().casefold()
        key=hashlib.sha256(external.encode('utf-8')).hexdigest()
        # When the collector supplied a stable WhatsApp id (JID/@lid), record it so
        # same-name duplicates can be told apart and superseded leftovers archived.
        wa_id=external if external.endswith(('@c.us','@g.us','@lid')) else None
        is_desktop=(chat.source or '').strip().lower()==ident.DESKTOP
        # Phase 5: exact key (existing behaviour) first, then verified WhatsApp aliases (phone JID <-> @lid).
        # Several candidate conversations = ambiguous: the chat is held for review, never merged.
        c,chat_ids,conflict=ident.resolve_conversation(db,user.id,chat,external,key)
        if not conflict and not wa_id:
            # Extension name-key fallback (no readable WhatsApp id): never let a name merge different customers.
            reason=ident.name_fallback_conflict(db,user.id,chat,external,c)
            if reason:
                ident.hold(db,user.id,'conversation_identity',reason,chat.model_dump(),
                           conversation_id=c.id if c else None,candidates=str(c.id) if c else '',source=chat.source or 'extension')
                held+=max(1,len(chat.messages));unresolved.append(chat.id or chat.title);review+=1
                continue
        if conflict:
            ident.hold(db,user.id,'conversation_identity','Identifiers of this chat belong to more than one existing conversation',
                       chat.model_dump(),candidates=','.join(map(str,conflict)),source=chat.source)
            held+=max(1,len(chat.messages));unresolved.append(chat.id or chat.title);review+=1
            continue
        # First sighting of a contact's stable @lid: adopt the conversation the
        # pre-@lid (name-keyed) sync created for the same contact, instead of
        # creating a duplicate row. Only a conversation that has NO wa_id yet is
        # eligible, so a @lid already assigned is never stolen and genuine
        # same-name contacts keep their own rows. legacy_id is the exact name key
        # the old sync used, so the match is precise.
        if not c and wa_id and (chat.legacy_id or '').strip():
            legacy_external=chat.legacy_id.strip().casefold()
            if legacy_external and legacy_external!=external:
                legacy_key=hashlib.sha256(legacy_external.encode('utf-8')).hexdigest()
                legacy=db.scalar(select(models.Conversation).where(
                    models.Conversation.employee_id==user.id,
                    models.Conversation.external_key==legacy_key,
                    models.Conversation.wa_id.is_(None)))
                if legacy:
                    legacy.external_key=key
                    legacy.wa_id=wa_id
                    c=legacy
        if not c:
            try:
                with db.begin_nested():
                    c=models.Conversation(employee_id=user.id,external_key=key,title=chat.title,contact_number=chat.contact_number,needs_review=chat.needs_review,review_reason=chat.review_reason,wa_id=wa_id)
                    db.add(c);db.flush()
            except IntegrityError:  # created concurrently by the other collector
                c=db.scalar(select(models.Conversation).where(models.Conversation.employee_id==user.id,models.Conversation.external_key==key))
        else:
            # Conflict policy: the Desktop never replaces an existing title / number / wa_id (the extension's
            # saved-contact label wins); it only fills gaps. Extension behaviour unchanged.
            if not is_desktop or not (c.title or '').strip():c.title=chat.title
            if wa_id and (not is_desktop or not c.wa_id):c.wa_id=wa_id
            if chat.contact_number and (not is_desktop or not c.contact_number):c.contact_number=chat.contact_number
            # Successful extraction can clear an earlier needs_review marker.
            c.needs_review=bool(chat.needs_review and not chat.messages)
            c.review_reason=chat.review_reason if c.needs_review else ''
        for alias,owner in ident.record_aliases(db,user.id,c,chat_ids,ident.DESKTOP if is_desktop else 'extension'):
            ident.hold(db,user.id,'alias_conflict',f'{ident.jid_kind(alias)} identifier already belongs to conversation {owner}',
                       {'conversation':c.id,'other':owner,'kind':ident.jid_kind(alias)},conversation_id=c.id,candidates=str(owner),source=chat.source)
        if c.needs_review:review+=1
        # Load fingerprints once. A duplicate can enrich an old record's missing
        # event timestamp without adding a message or changing any other data.
        # This is critical for v2 records imported before `occurred_at` existed.
        known=set(db.scalars(select(models.Message.fingerprint).where(models.Message.conversation_id==c.id)).all())
        existing_voice_ids=set(db.scalars(select(models.Message.source_message_id).where(
            models.Message.conversation_id==c.id,
            models.Message.media.in_(['voice','audio']),models.Message.source_message_id!='')).all())
        existing_source_ids=set(db.scalars(select(models.Message.source_message_id).where(
            models.Message.conversation_id==c.id,
            models.Message.source_message_id!='')).all())
        # CSR Desktop 3.0 Phase 5 (additive): one WhatsApp message may arrive as the legacy serialized
        # id (true_/false_<chat>_<ID>) from one collector and as the bare <ID> from another (Desktop
        # provider / newer extension build). Track the bare form of every stored id so either form is
        # recognised as already saved in this conversation (no second row; stored row left unchanged).
        existing_bare={_bare_source_id(x) for x in existing_source_ids}
        # Rows of the other identity kind (with / without a WhatsApp id) - only then is a twin check needed.
        has_keyless=db.scalar(select(models.Message.id).where(models.Message.conversation_id==c.id,
            models.Message.source_key.is_(None),models.Message.occurred_at.is_not(None)).limit(1)) is not None
        has_keyed=bool(existing_bare)
        undated={m.fingerprint:m for m in db.scalars(select(models.Message).where(
            models.Message.conversation_id==c.id,models.Message.occurred_at.is_(None))).all()}
        inserted_here=0;to_insert=[]
        # Rows already stored under any id form of this payload's messages: ONE indexed lookup per chat.
        payload_keys={_bare_source_id(x.source_message_id) for x in chat.messages if (x.source_message_id or '').strip()}
        stored_by_key={}
        if payload_keys & existing_bare:
            keys=list(payload_keys & existing_bare)
            for i in range(0,len(keys),1000):
                for row in db.scalars(select(models.Message).where(models.Message.conversation_id==c.id,models.Message.source_key.in_(keys[i:i+1000]))):
                    stored_by_key[row.source_key]=row
        # Phase 8.3: rows already loaded above are reused for exact-id lookups (was one un-indexed query per re-sent
        # message -> quadratic on large chats). Exact source_message_id match only; anything else uses the original query.
        def _saved_by_source(src,_m=stored_by_key,_cid=c.id):
            row=_m.get(_bare_source_id(src))
            if row is not None and row.source_message_id==src:
                return row
            return db.scalar(select(models.Message).where(models.Message.conversation_id==_cid,models.Message.source_message_id==src))
        # Per-chat exact epochs supplement employee-level date-order evidence.
        incoming_evidence=[]
        for sample in chat.messages:
            if sample.timestamp_ms is None or sample.timestamp_quality!='exact':
                continue
            try:
                sample_dt=datetime.fromtimestamp(sample.timestamp_ms/1000,timezone.utc)
                incoming_evidence.append((sample.timestamp,sample_dt,'exact'))
            except (ValueError,OSError,OverflowError):
                continue
        local_order=infer_date_order([m.timestamp for m in chat.messages],incoming_evidence)
        order=local_order or employee_order
        if local_order and employee_order and local_order!=employee_order:
            # Conflicting locale signals: do not force ambiguous source dates.
            order=None
        inserted_at=datetime.now(timezone.utc)
        occurrences={}
        for m in chat.messages:
            # Direction is established by the original WhatsApp message ID
            # whenever it explicitly identifies the owner of the message.
            source=(m.source_message_id or '').strip()
            sk=_bare_source_id(source) if source else None
            occ,occ_q=None,'unknown'
            if m.timestamp_ms is not None and m.timestamp_quality in ('exact','inferred'):
                try:
                    occ=datetime.fromtimestamp(m.timestamp_ms/1000,timezone.utc);occ_q=m.timestamp_quality
                    if not (datetime(2000,1,1,tzinfo=timezone.utc)<=occ<=datetime.now(timezone.utc)+timedelta(days=2)):occ,occ_q=None,'unknown'
                except (ValueError,OSError,OverflowError):occ,occ_q=None,'unknown'
            if sk and sk in existing_bare:
                # Same WhatsApp message already stored (any id form / collector): enrich gaps, never duplicate.
                # Desktop input, or any input on a Desktop (protocol-verified) row -> gap-filling only. Extension
                # input on an extension row with the identical id keeps the existing correction paths below.
                saved=stored_by_key.get(sk)
                if saved is not None:
                    if is_desktop or saved.source_kind==ident.DESKTOP:
                        voice_assets_added+=ident.enrich(db,saved,m,desktop=is_desktop,occurred=occ,quality=occ_q)
                        continue
                    if source!=saved.source_message_id:
                        continue
            if source and re.match(r'^(?:true|false)_[^\s|]{6,}$',source,re.I):
                m.fromMe=source.lower().startswith('true_')
                if source in existing_source_ids:
                    # Same WhatsApp id = same message: correct a previously
                    # mis-extracted TEXT in place (e.g. a reply that had stored the
                    # quoted preview). Text messages only; media rows are handled
                    # by the promotion branches below.
                    if m.text:
                        saved_txt=_saved_by_source(source)
                        if saved_txt and saved_txt.text!=m.text and (saved_txt.media or '').lower() not in ('voice','audio','call'):
                            saved_txt.text=m.text
                    # An older WhatsApp DOM can expose an audio avatar before
                    # the actual player. If that same trusted message ID was
                    # saved as an *empty image placeholder*, upgrade it safely
                    # without creating a second message or changing text.
                    if (m.media or '').lower() in ('voice', 'audio'):
                        saved=_saved_by_source(source)
                        if saved and can_promote_image_to_voice(
                            saved_media=saved.media, saved_text=saved.text,
                            incoming_media=m.media, existing_source=saved.source_message_id,
                            incoming_source=source):
                            saved.media='voice'
                            if m.mediaDuration:
                                saved.media_duration=m.mediaDuration
                            voice_asset=db.scalar(select(models.VoiceAsset).where(
                                models.VoiceAsset.message_id==saved.id))
                            if not voice_asset:
                                db.add(models.VoiceAsset(message_id=saved.id,status='pending'))
                                voice_assets_added+=1
                            existing_voice_ids.add(source)
                    # v4.9: a formerly missed real call event could have been
                    # saved as an EMPTY media placeholder. Only a strong exact
                    # ID match and pre-existing system-call wording qualify.
                    elif (m.media or '').strip().lower() == 'call':
                        saved=_saved_by_source(source)
                        if saved and can_promote_call_placeholder(
                            saved_media=saved.media, saved_text=saved.text,
                            incoming_media=m.media, existing_source=saved.source_message_id,
                            incoming_source=source):
                            saved.media='call'
                            if m.mediaDuration:saved.media_duration=m.mediaDuration
                    continue
                if _bare_source_id(source) in existing_bare:
                    continue
                existing_source_ids.add(source);existing_bare.add(_bare_source_id(source))
            # Current WhatsApp exposes a bare message id (uppercase hex, no
            # true_/false_ prefix). The legacy block above skips it, so these
            # never reached existing_source_ids and text duplicates slipped
            # through to fingerprint de-dup -- which changes whenever a direction
            # correction flips from_me, creating a second row for the SAME
            # message. Key on the stable message id instead: if already saved,
            # update its direction/sender in place and never insert a duplicate.
            # (Direction itself comes from the extension's verified from_me; a
            #  bare id does not encode message ownership.)
            if source and not re.match(r'^(?:true|false)_', source, re.I):
                if source in existing_source_ids:
                    saved=_saved_by_source(source)
                    if saved:
                        if saved.from_me!=bool(m.fromMe): saved.from_me=bool(m.fromMe)
                        if m.sender and saved.sender!=m.sender: saved.sender=m.sender
                        # Same WhatsApp id = same message: correct a previously
                        # mis-extracted text in place (e.g. a reply that had stored
                        # the quoted preview instead of the actual message).
                        if m.text and saved.text!=m.text: saved.text=m.text
                    continue
                if _bare_source_id(source) in existing_bare:
                    continue
                existing_source_ids.add(source);existing_bare.add(_bare_source_id(source))
            # Voice without full directional ID: dedup only by exact source ID;
            # never merge recordings solely by duration or timestamp.
            if (m.media or '').lower() in ('voice','audio') and source:
                if source in existing_voice_ids:
                    continue
                existing_voice_ids.add(source)
            common=f'{m.id}\0{m.sender}\0{m.timestamp}\0{m.text}\0{m.media}\0{m.mediaDuration}\0{m.fromMe}'
            n=occurrences.get(common,0);occurrences[common]=n+1
            fingerprint=hashlib.sha256((common+f'\0{n}').encode('utf-8')).hexdigest()
            occurred=None
            if m.timestamp_ms is not None and m.timestamp_quality in ('exact','inferred'):
                try:
                    occurred=datetime.fromtimestamp(m.timestamp_ms/1000,timezone.utc)
                    if not (datetime(2000,1,1,tzinfo=timezone.utc) <= occurred <= datetime.now(timezone.utc)+timedelta(days=2)):
                        occurred=None
                except (ValueError,OSError,OverflowError):occurred=None
            quality=m.timestamp_quality if occurred else 'unknown'
            if occurred is None and (m.timestamp or '').strip():
                # Fallback for source text that the DOM couldn't normalize.
                # Ambiguous dates are accepted only with established date order.
                occurred=recover_message_date(m.timestamp,inserted_at,order)
                if occurred is None and order is None and not local_order and not employee_order:
                    occurred=recover_with_company_evidence(m.timestamp,inserted_at,company_order)
                if occurred is not None:quality='recovered'
            if fingerprint not in known:
                known.add(fingerprint)
                # Identity cannot be proven against an existing row of the other kind (one has a WhatsApp id, the
                # other not; same direction/media/text within 2 min): hold for review instead of a possible duplicate.
                if occurred is not None and (m.media or '').strip().lower()=='call':
                    twin=ident.call_twin(db,c.id,m,occurred,desktop=is_desktop)
                    if twin:
                        if ident.hold(db,user.id,'message_identity','Possible duplicate call reported by the other collector (different ids)',
                                      m.model_dump(),conversation_id=c.id,candidates=str(twin),source=chat.source):held+=1
                        continue
                if occurred is not None and ((sk and has_keyless) or (not sk and has_keyed)):
                    twin=ident.probable_twin(db,c.id,m,occurred,keyed=not sk)
                    if twin:
                        if ident.hold(db,user.id,'message_identity','Possible duplicate of an existing message without a shared WhatsApp id',
                                      m.model_dump(),conversation_id=c.id,candidates=str(twin),source=chat.source):held+=1
                        continue
                to_insert.append(dict(conversation_id=c.id,fingerprint=fingerprint,sender=m.sender,from_me=m.fromMe,
                    text=m.text,timestamp=m.timestamp,media=m.media,media_duration=m.mediaDuration,
                    source_message_id=m.source_message_id,occurred_at=occurred,time_quality=quality,
                    source_key=sk or None,source_kind=ident.DESKTOP if is_desktop else None))
            else:
                if fingerprint in undated and occurred is not None:
                    undated[fingerprint].occurred_at=occurred
                    undated[fingerprint].time_quality=quality
                if (m.media or '').lower() in ('voice','audio') and m.source_message_id:
                    existing_voice=db.scalar(select(models.Message).where(
                        models.Message.conversation_id==c.id,models.Message.fingerprint==fingerprint))
                    if existing_voice:
                        if not existing_voice.source_message_id:
                            existing_voice.source_message_id=m.source_message_id
                        asset=db.scalar(select(models.VoiceAsset).where(models.VoiceAsset.message_id==existing_voice.id))
                        if not asset:
                            db.add(models.VoiceAsset(message_id=existing_voice.id,status='pending'))
                            voice_assets_added+=1
                        elif asset.status=='source_missing':
                            asset.status='pending'
        # Phase 5: one batched insert per chat; only if another collector inserted the same message concurrently
        # (unique source_key / fingerprint) is the chat retried row by row, skipping the duplicates.
        for row in ident.insert_rows(db,to_insert):
            media=(row.media or '').strip().lower()
            if media in ('voice','audio'):
                db.add(models.VoiceAsset(message_id=row.id,status='pending' if row.source_message_id else 'source_missing'))
                voice_assets_added+=1
            # A call event is persisted, but isn't a newly saved chat message.
            if media=='call':new_call_placeholders+=1
            else:new_messages+=1
            inserted_here+=1
        if inserted_here:c.last_seen_at=models.now()
        # Business category is independent of needs_review (spec 2): a chat that
        # needs review still keeps its real lead/staff/unclassified category.
        if chat.messages or c.needs_review:c.state=classify(' '.join(m.text for m in chat.messages))
    log=models.SyncLog(employee_id=user.id,conversations_seen=len(data.chats),new_messages=new_messages,
                       unread_excluded=data.unread_count,review_count=review,window_hours=data.window_hours)
    db.add(log)
    if run:run.batches_saved+=1
    db.commit()
    return {'ok':True,'conversations_seen':len(data.chats),'new_messages':new_messages,
            'new_call_placeholders':new_call_placeholders,'voice_assets_queued':voice_assets_added,'needs_review':review,
            'unread_excluded':data.unread_count,'sync_id':log.id,'held_for_review':held,'unresolved_chats':unresolved}

@app.get('/sync/voice-pending',dependencies=[Depends(rl_user('voice'))])
def voice_pending(limit:int=Query(12,ge=1,le=40),user:models.User=Depends(current_user),db:Session=Depends(get_db)):
    if user.role!='employee':raise HTTPException(403,'Employee voice sync only')
    # Retrieve only own, never uploaded, bounded retry candidates. No file data in response.
    rows=db.execute(select(models.VoiceAsset,models.Message.source_message_id).join(models.Message,
        models.VoiceAsset.message_id==models.Message.id).join(models.Conversation,
        models.Message.conversation_id==models.Conversation.id).where(
        models.Conversation.employee_id==user.id,
        models.VoiceAsset.status.in_(['pending','retry']),
        models.VoiceAsset.attempts<3,
        models.Message.source_message_id!='').order_by(models.VoiceAsset.id).limit(limit)).all()
    return {'voices':[{'message_id':voice.message_id,'source_message_id':source} for voice,source in rows]}

@app.post('/sync/voice-upload',dependencies=[Depends(rl_user('voice'))])
def voice_upload(data:VoiceUpload,user:models.User=Depends(current_user),db:Session=Depends(get_db)):
    if user.role!='employee':raise HTTPException(403,'Employee voice sync only')
    voice=db.scalar(select(models.VoiceAsset).join(models.Message,
        models.VoiceAsset.message_id==models.Message.id).join(models.Conversation,
        models.Message.conversation_id==models.Conversation.id).where(
        models.VoiceAsset.message_id==data.message_id,
        models.Conversation.employee_id==user.id))
    if not voice:raise HTTPException(404,'Voice record not found')
    if voice.status=='available':return {'ok':True,'already_saved':True}
    if voice.attempts>=3:raise HTTPException(409,'Voice retry limit reached')
    try:audio,mime,ext,digest=decode_audio_url(data.data_url)
    except ValueError as err:raise HTTPException(422,str(err))
    # Primary store is Postgres so audio survives container redeploys (the local disk
    # is ephemeral on Railway and previously wiped saved voices). The on-disk copy is
    # now a best-effort cache only and never blocks saving.
    try:key=write_audio(data.message_id,audio,ext,digest)
    except OSError:key=''
    voice.audio_data=audio
    voice.mime=mime;voice.storage_key=key;voice.sha256=digest;voice.byte_size=len(audio)
    voice.status='available';voice.error='';voice.updated_at=datetime.now(timezone.utc)
    db.commit()
    return {'ok':True,'bytes_saved':len(audio)}

@app.post('/sync/voice-failure',dependencies=[Depends(rl_user('voice'))])
def voice_failure(data:VoiceFailure,user:models.User=Depends(current_user),db:Session=Depends(get_db)):
    if user.role!='employee':raise HTTPException(403,'Employee voice sync only')
    voice=db.scalar(select(models.VoiceAsset).join(models.Message,
        models.VoiceAsset.message_id==models.Message.id).join(models.Conversation,
        models.Message.conversation_id==models.Conversation.id).where(
        models.VoiceAsset.message_id==data.message_id,
        models.Conversation.employee_id==user.id))
    if not voice:raise HTTPException(404,'Voice record not found')
    if voice.status=='available':return {'ok':True,'status':'available'}
    voice.attempts+=1
    voice.status='failed' if voice.attempts>=3 else 'retry'
    voice.error=data.reason[:220];voice.updated_at=datetime.now(timezone.utc)
    db.commit()
    return {'ok':True,'status':voice.status,'attempts':voice.attempts}

@app.get('/admin/diagnostics/proxy-chain')
def proxy_chain_diagnostic(request:Request,user:models.User=Depends(admin_only)):
    """Phase 10 prep: read-only check used ONCE to verify the real Railway proxy chain before TRUSTED_PROXY_HOPS is set.
    Shows only the CALLING admin's own request path (no storage, no other users). Compare `forwarded_for` with the admin's
    known public address: the number of trailing proxy entries after it is the hop count."""
    chain=[x.strip()[:45] for x in (request.headers.get('x-forwarded-for') or '').split(',') if x.strip()][:10]
    return {'forwarded_for':chain,'entries':len(chain),'peer':(request.client.host if request.client else '')[:45],
            'configured_trusted_proxy_hops':rl.TRUSTED_PROXY_HOPS,'resolved_client_ip':rl.client_ip(request)[:45]}

@app.get('/admin/ingest-reviews/summary')
def ingest_review_summary(user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    """Phase 5 diagnostic: records HELD instead of merged (identity not provable). Counts + reasons only; no
    message contents, numbers or payloads are returned. Full review/resolve interface: Phase 7."""
    R=models.IngestReview
    rows=db.execute(select(R.employee_id,models.User.employee_code,R.kind,R.status,R.reason,R.source,func.count(),
        func.min(R.created_at),func.max(R.created_at)).join(models.User,models.User.id==R.employee_id)
        .group_by(R.employee_id,models.User.employee_code,R.kind,R.status,R.reason,R.source)
        .order_by(R.employee_id,R.kind)).all()
    items=[{'employee_id':r[0],'employee_code':r[1],'kind':r[2],'status':r[3],'reason':r[4],'source':r[5] or 'extension',
            'count':r[6],'first_at':r[7].isoformat() if r[7] else None,'last_at':r[8].isoformat() if r[8] else None} for r in rows]
    return {'open':sum(i['count'] for i in items if i['status']=='open'),'total':sum(i['count'] for i in items),'groups':items,
            'note':'Held records are stored complete and are not counted as synchronized messages until resolved.'}

@app.post('/admin/voices/{message_id}/retry')
def voice_retry(message_id:int,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    asset=db.scalar(select(models.VoiceAsset).where(models.VoiceAsset.message_id==message_id))
    if not asset:raise HTTPException(404,'Voice record not found')
    msg=db.get(models.Message,message_id)
    if not msg or not msg.source_message_id:
        raise HTTPException(409,'No original WhatsApp voice identifier is available')
    if asset.status=='available':return {'ok':True,'status':'available'}
    asset.status='pending';asset.attempts=0;asset.error='';asset.updated_at=datetime.now(timezone.utc)
    db.commit()
    return {'ok':True,'status':'pending','note':'Employee Chrome/WhatsApp must be open to retry audio collection'}

@app.get('/admin/voices/{message_id}')
def voice_file(message_id:int,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    asset=db.scalar(select(models.VoiceAsset).where(models.VoiceAsset.message_id==message_id))
    if not asset or asset.status!='available':raise HTTPException(404,'Voice not available')
    _vhdr={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
           'Content-Security-Policy':"default-src 'none'",
           'Content-Disposition':f'inline; filename="voice-{message_id}"'}
    # Prefer the Postgres copy (survives redeploys); fall back to the legacy on-disk file.
    if asset.audio_data:
        return Response(content=bytes(asset.audio_data),media_type=asset.mime or 'application/octet-stream',headers=_vhdr)
    try:path=read_audio(asset.storage_key)
    except ValueError:raise HTTPException(404,'Invalid voice storage record')
    if not path.is_file():raise HTTPException(404,'Stored voice file missing from disk')
    return FileResponse(str(path),media_type=asset.mime,filename=f'voice-{message_id}',
        content_disposition_type='inline',headers={'Cache-Control':'private, no-store',
        'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'"})

def _contact_payload(c:models.Conversation):
    return {
        'id':c.id,'employee_id':c.employee_id,
        'title':c.display_name_override or c.title,
        'raw_title':c.title,
        'contact_number':(c.contact_number_override if c.contact_number_override is not None else c.contact_number) or '',
        'name_corrected':bool(c.display_name_override),
        'number_corrected':c.contact_number_override is not None,
        'state':c.state,'needs_review':c.needs_review,'review_reason':c.review_reason,
        'last_seen_at':c.last_seen_at.isoformat(),
    }


@app.get('/admin/chats/summary')
def admin_chat_summary(employee_id:int|None=None,start:date|None=None,end:date|None=None,
                       state:str=Query('',max_length=40),
                       user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    """Admin-only overview; returns aggregates, never raw message contents.

    Chats follow the same saved/updated-or-message-date rule as the inbox.
    Message-level response/call statistics require trustworthy event timestamps.
    Unread is the latest employee sync snapshot (not historical for a date filter).
    """
    if (start is None) != (end is None):
        raise HTTPException(422,'Provide both start and end dates')
    if start is not None and (end < start or (end-start).days > 730):
        raise HTTPException(422,'Invalid date range')
    if employee_id is not None:
        owner = db.get(models.User,employee_id)
        if not owner or owner.role != 'employee':
            raise HTTPException(404,'Employee not found')
    begin = stop = None
    if start is not None:
        tz=ZoneInfo('Asia/Karachi')
        begin=datetime.combine(start,time.min,tzinfo=tz).astimezone(timezone.utc)
        stop=datetime.combine(end+timedelta(days=1),time.min,tzinfo=tz).astimezone(timezone.utc)
    cq=select(models.Conversation.id,models.Conversation.state,models.Conversation.needs_review)
    if employee_id is not None:
        cq=cq.where(models.Conversation.employee_id==employee_id)
    if state == 'needs_review':
        cq=cq.where(models.Conversation.needs_review.is_(True))
    elif state:
        cq=cq.where(models.Conversation.state==state)
    if begin is not None:
        # Spec 3 (end-to-end consistency): a conversation belongs to the selected
        # period ONLY if it has at least one message DATED inside it -- exactly the
        # message-level rule the audit uses. This replaces the older first/last_seen
        # overlap, which counted recently-touched chats that had no in-window message
        # and made the dashboard total disagree with the audit's eligible-chats count.
        cq=cq.where(select(models.Message.id).where(models.Message.conversation_id==models.Conversation.id,
                        models.Message.occurred_at>=begin, models.Message.occurred_at<stop).exists())
    conversations = db.execute(cq).all()
    ids={c[0] for c in conversations}
    # Three independent dimensions (spec 2): report the business category breakdown
    # and the needs_review flag SEPARATELY. A chat that needs review is still counted
    # under its real business category -- the two are never conflated or summed.
    classifications={}
    needs_review_total=0
    for cid,category,review in conversations:
        name=category or 'unclassified'
        classifications[name]=classifications.get(name,0)+1
        if review:needs_review_total+=1
    # Never query messages until the employee/date/status-scoped chat set exists.
    # Rows have no text or media bytes, only metadata for counting and response timing.
    if ids:
        msg_rows=db.execute(select(models.Message.id,models.Message.conversation_id,
                models.Message.from_me,models.Message.occurred_at,models.Message.media,
                models.Message.media_duration,models.Message.sender,models.Message.source_message_id,
                models.Conversation.title,models.Conversation.employee_id).join(models.Conversation,
                models.Message.conversation_id==models.Conversation.id).where(models.Message.conversation_id.in_(ids))
                .order_by(models.Message.conversation_id,models.Message.occurred_at,models.Message.id)).yield_per(1000)
    else:
        msg_rows=[]
    employee_names=dict(db.execute(select(models.User.id,models.User.full_name)
                        .where(models.User.role=='employee')).all())
    normalized_rows=((mid,cid,resolve_from_me(outgoing,sender,source,title,
                     employee_names.get(emp_id,'')),dt,media,duration)
                     for mid,cid,outgoing,dt,media,duration,sender,source,title,emp_id in msg_rows)
    metrics=analyze_message_rows(normalized_rows,ids,begin=begin,stop=stop)
    # Unread-excluded counts are latest snapshots, not attributable to an event month.
    uq=select(models.User.id).where(models.User.role=='employee')
    if employee_id is not None:uq=uq.where(models.User.id==employee_id)
    unread=0
    for uid in db.scalars(uq):
        latest=db.scalar(select(models.SyncLog).where(models.SyncLog.employee_id==uid)
                         .order_by(models.SyncLog.id.desc()).limit(1))
        unread += latest.unread_excluded if latest else 0
    return {'employee_id':employee_id,'scope':'date_range' if begin is not None else 'all_time',
            'start':start.isoformat() if start else None,'end':end.isoformat() if end else None,
            'total_conversations':len(ids),'classifications':classifications,
            'needs_review':needs_review_total,
            'unread_excluded_latest':unread,**metrics,
            'note':'Unread is the latest per-employee sync snapshot, not historical. Responses count only timestamp-supported customer-to-counselor pairs. No-reply observed does not imply an SLA violation. Calls are WhatsApp placeholders and call recordings are not available.'}


@app.get('/admin/calls')
def admin_call_events(employee_id:int|None=None,start:date|None=None,end:date|None=None,
                      limit:int=Query(100,ge=1,le=200),user:models.User=Depends(admin_only),
                      db:Session=Depends(get_db)):
    """WhatsApp call event metadata, not recordings or guessed durations."""
    if (start is None)!=(end is None) or (start is not None and (end<start or (end-start).days>730)):
        raise HTTPException(422,'Provide a valid date range or All Time')
    if employee_id is not None:
        owner=db.get(models.User,employee_id)
        if not owner or owner.role!='employee':raise HTTPException(404,'Employee not found')
    q=(select(models.Message,models.Conversation,models.User.full_name)
       .join(models.Conversation,models.Message.conversation_id==models.Conversation.id)
       .join(models.User,models.Conversation.employee_id==models.User.id)
       .where(is_call_event(models.Message.media)))
    if employee_id is not None:q=q.where(models.Conversation.employee_id==employee_id)
    if start is not None:
        tz=ZoneInfo('Asia/Karachi')
        begin=datetime.combine(start,time.min,tzinfo=tz).astimezone(timezone.utc)
        stop=datetime.combine(end+timedelta(days=1),time.min,tzinfo=tz).astimezone(timezone.utc)
        q=q.where(models.Message.occurred_at>=begin,models.Message.occurred_at<stop)
    records=db.execute(q.order_by(models.Message.occurred_at.desc().nullslast(),models.Message.id.desc()).limit(limit)).all()
    events=[]
    for m,c,counselor in records:
        source=str(m.source_message_id or '')
        desktop=m.source_kind==ident.DESKTOP  # Phase 5: protocol-key direction = verified
        strong=desktop or source.lower().startswith(('true_','false_'))
        outgoing=bool(m.from_me) if desktop else resolve_from_me(m.from_me,m.sender,source,c.title,counselor)
        actor=counselor if outgoing else (c.display_name_override or c.title)
        events.append({'id':m.id,'conversation_id':c.id,'employee_id':c.employee_id,
            'contact_name':c.display_name_override or c.title,'employee_name':counselor,
            'actor':actor if (strong or outgoing) else 'Caller not confirmed',
            'direction':'outgoing' if outgoing else ('incoming' if strong else 'unverified'),
            'occurred_at':m.occurred_at.isoformat() if m.occurred_at else None,
            'source_time':m.timestamp or '',
            'duration':m.media_duration or '',
            'duration_seconds':call_duration_seconds(m.media_duration)})
    return {'events':events,'returned':len(events),'date_basis':'WhatsApp event date; unknown dates excluded from a date-filtered result',
            'note':'Calls are metadata placeholders. Unverified direction and unknown durations are not guessed.'}


@app.get('/conversations')
def conversations(employee_id:int|None=None,start:date|None=None,end:date|None=None,
                  search:str=Query('',max_length=100),state:str=Query('',max_length=40),
                  activity:str=Query('',max_length=30),kind:str=Query('',max_length=10),
                  limit:int=Query(100,ge=1,le=200),offset:int=Query(0,ge=0),
                  user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    # Admin-only; apply employee scope before COUNT, pagination, or fetching messages.
    if user.role!='admin':
        raise HTTPException(403,'Admin access only')
    if employee_id is not None:
        u=db.get(models.User,employee_id)
        if not u or u.role!='employee':raise HTTPException(404,'Employee not found')
    q=select(models.Conversation).where(models.Conversation.archived.is_(False))
    if employee_id is not None:q=q.where(models.Conversation.employee_id==employee_id)
    if state=='needs_review':q=q.where(models.Conversation.needs_review.is_(True))
    elif state:q=q.where(models.Conversation.state==state)
    if search.strip():
        # Bound strings and parameterized predicates; search is scoped to admin.
        term='%'+search.strip().replace('\\','\\\\').replace('%','\\%').replace('_','\\_')+'%'
        q=q.where(or_(models.Conversation.title.ilike(term,escape='\\'),
            models.Conversation.display_name_override.ilike(term,escape='\\'),
            models.Conversation.contact_number.ilike(term,escape='\\'),
            select(models.Message.id).where(models.Message.conversation_id==models.Conversation.id,
                models.Message.text.ilike(term,escape='\\')).exists()))
    if start is not None or end is not None:
        if start is None or end is None or end<start:raise HTTPException(422,'Valid start and end dates are required')
        tz=ZoneInfo('Asia/Karachi')
        begin=datetime.combine(start,time.min,tzinfo=tz).astimezone(timezone.utc)
        stop=datetime.combine(end+timedelta(days=1),time.min,tzinfo=tz).astimezone(timezone.utc)
        # This list follows the dashboard's "saved/updated in period" metric:
        # a chat qualifies when a message's EVENT date matches, OR the chat
        # record was first created/last updated in the selected period.
        # Import/DB activity never becomes a fabricated message event date.
        q=q.where(or_(
            and_(models.Conversation.first_seen_at>=begin,models.Conversation.first_seen_at<stop),
            and_(models.Conversation.last_seen_at>=begin,models.Conversation.last_seen_at<stop),
            select(models.Message.id).where(
                models.Message.conversation_id==models.Conversation.id,
                models.Message.occurred_at>=begin,models.Message.occurred_at<stop).exists()
        ))
    if activity not in ('','calls','voice','replied','no_reply'):
        raise HTTPException(422,'Unknown activity filter')
    if activity in ('calls','voice'):
        kinds=['call'] if activity=='calls' else ['voice','audio']
        sub=select(models.Message.id).where(models.Message.conversation_id==models.Conversation.id,
              models.Message.media.in_(kinds))
        # Chat cohort uses saved/updated date plus dated-message event activity.
        # Under a date range, only timestamped events establish event-type membership.
        if start is not None:sub=sub.where(models.Message.occurred_at>=begin,models.Message.occurred_at<stop)
        q=q.where(sub.exists())
    elif activity in ('replied','no_reply'):
        if employee_id is None:
            raise HTTPException(422,'Select a counselor to filter response status')
        candidate_ids=list(db.scalars(q.with_only_columns(models.Conversation.id).order_by(None)).all())
        if candidate_ids:
            owner_name=db.scalar(select(models.User.full_name).where(models.User.id==employee_id)) or ''
            rows=db.execute(select(models.Message.id,models.Message.conversation_id,models.Message.from_me,
                models.Message.occurred_at,models.Message.media,models.Message.media_duration,
                models.Message.sender,models.Message.source_message_id,models.Conversation.title).join(models.Conversation,models.Message.conversation_id==models.Conversation.id).where(models.Message.conversation_id.in_(candidate_ids))
                .order_by(models.Message.conversation_id,models.Message.occurred_at,models.Message.id))
            reconciled=((mid,cid,resolve_from_me(outgoing,sender,src,title,owner_name),dt,media,dur)
                        for mid,cid,outgoing,dt,media,dur,sender,src,title in rows)
            result=analyze_message_rows(reconciled,set(candidate_ids),
                begin=begin if start is not None else None,stop=stop if start is not None else None,
                include_chat_ids=True)
            q=q.where(models.Conversation.id.in_(result['response_chat_ids'][activity]))
        else:
            q=q.where(False)
    # Chats vs Groups split (derived from stored data; no re-sync needed).
    if kind not in ('','chats','groups'):
        raise HTTPException(422,'Unknown kind filter')
    if kind=='groups':
        q=q.where(group_conversation_condition())
    elif kind=='chats':
        q=q.where(not_(group_conversation_condition()))
    total=db.scalar(select(func.count()).select_from(q.order_by(None).subquery())) or 0
    # WhatsApp-like newest-first inbox: message event time takes priority.
    # DB last_seen_at is sync/import time and changes when old conversations
    # are re-imported, so it must not reorder dated conversations. Chats
    # without reliable message dates use their saved timestamp as fallback.
    rows=db.scalars(q.order_by(*recent_conversation_order(models.Conversation,models.Message))
                   .offset(offset).limit(limit)).all()
    ids=[c.id for c in rows]
    latest_msg=dict(db.execute(select(models.Message.conversation_id,func.max(models.Message.occurred_at))
                    .where(models.Message.conversation_id.in_(ids))
                    .group_by(models.Message.conversation_id)).all()) if ids else {}
    result=[]
    for c in rows:
        item=_contact_payload(c)
        dt=latest_msg.get(c.id)
        item['last_message_at']=dt.isoformat() if dt else None
        latest=db.scalar(select(models.Message).where(models.Message.conversation_id==c.id).order_by(models.Message.id.desc()).limit(1))
        item['last_preview']=(latest.text[:130] if latest and latest.text else ('['+latest.media+']' if latest and latest.media else 'No preview available'))
        result.append(item)
    return {'conversations':result,'total':total,'offset':offset,'limit':limit,'has_more':offset+len(rows)<total,
            'date_basis':'event_or_saved_record_activity' if start is not None else 'all_saved'}


@app.get('/conversations/{conversation_id}')
def conversation_detail(conversation_id:int,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    c=db.get(models.Conversation,conversation_id)
    if not c:raise HTTPException(404,'Conversation not found')
    msgs=db.scalars(select(models.Message).where(models.Message.conversation_id==c.id)
                    .order_by(models.Message.occurred_at.asc().nullslast(),models.Message.id).limit(1500)).all()
    statuses={asset.message_id:asset for asset in db.scalars(select(models.VoiceAsset).where(
        models.VoiceAsset.message_id.in_([m.id for m in msgs]))).all()} if msgs else {}
    employee=db.get(models.User,c.employee_id)
    employee_name=(employee.full_name if employee else '')
    def direction_evidence(m):
        src=str(m.source_message_id or '').strip().lower()
        if src.startswith(('true_','false_')):return 'whatsapp_id'
        # Phase 5: Desktop rows carry direction from the WhatsApp protocol key itself (verified, not inferred).
        if m.source_kind==ident.DESKTOP:return 'whatsapp_id'
        actor=' '.join(str(m.sender or '').split()).casefold()
        owner=' '.join(employee_name.split()).casefold()
        contact=' '.join(str(c.title or '').split()).casefold()
        if actor in ('you','me'):return 'sender_you'
        if actor and owner and actor!=contact:
            ot=owner.split();at=actor.split()
            if actor==owner or (len(ot)>=2 and at[:len(ot)]==ot):
                return 'employee_name_inferred'
        return 'stored_unverified'
    built=[]
    for m in msgs:
        built.append({'id':m.id,'sender':m.sender,
         'from_me':bool(m.from_me) if m.source_kind==ident.DESKTOP else resolve_from_me(m.from_me,m.sender,m.source_message_id,c.title,employee_name),
         'direction_source':direction_evidence(m),
         'source_id':m.source_message_id,'text':m.text,'timestamp':m.timestamp,
         'occurred_at':m.occurred_at.isoformat() if m.occurred_at else None,
         'media':m.media,'duration':m.media_duration,
         'voice_status':(statuses[m.id].status if m.id in statuses else ('not_captured' if m.media in ('voice','audio') else None)),
         'voice_error':(statuses[m.id].error if m.id in statuses else ''),
         'dt':m.occurred_at})
    # Hide WhatsApp-Web echo duplicates (counselor text mirrored into the customer
    # bubble). Display-only; stored messages are untouched.
    visible=collapse_echoes(built)
    collapsed=len(built)-len(visible)
    for r in visible:r.pop('dt',None)
    return {'conversation':_contact_payload(c),'messages':visible,'echoes_collapsed':collapsed}


@app.patch('/admin/conversations/{conversation_id}/contact')
def update_contact(conversation_id:int,data:ContactCorrection,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    c=db.get(models.Conversation,conversation_id)
    if not c:raise HTTPException(404,'Conversation not found')
    if data.display_name is None and data.contact_number is None:
        raise HTTPException(422,'Provide a contact name or number to correct')
    if data.display_name is not None:
        clean=data.display_name.strip()
        if clean and len(clean)<2:raise HTTPException(422,'Contact name must have at least two characters')
        c.display_name_override=clean or None
    if data.contact_number is not None:
        phone=data.contact_number.strip()
        if phone:
            phone=re.sub(r'[\s()\-]','',phone)
            if not re.fullmatch(r'\+?[0-9]{7,18}',phone):
                raise HTTPException(422,'Enter a valid phone number or leave empty to clear override')
        c.contact_number_override=phone or None
    log_event(db,user.id,'contact_metadata_corrected',conversation_id)
    db.commit()
    return {'ok':True,'conversation':_contact_payload(c)}


@app.get('/admin/unread-summary')
def admin_unread_summary(employee_id:int|None=None,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    q=select(models.User).where(models.User.role=='employee').order_by(models.User.id)
    if employee_id is not None:q=q.where(models.User.id==employee_id)
    people=db.scalars(q).all()
    if employee_id is not None and not people:raise HTTPException(404,'Employee not found')
    items=[]
    for u in people:
        latest=db.scalar(select(models.SyncLog).where(models.SyncLog.employee_id==u.id)
                         .order_by(models.SyncLog.id.desc()).limit(1))
        checkpoint=db.get(models.SyncCheckpoint,u.id)
        items.append({'employee_id':u.id,'employee_code':u.employee_code,'name':u.full_name,
                      'unread_excluded':latest.unread_excluded if latest else 0,
                      'last_completed_sync_at':checkpoint.last_completed_at.isoformat() if checkpoint and checkpoint.last_completed_at else None,
                      'snapshot_recorded_at':latest.created_at.isoformat() if latest else None})
    return {'unread_excluded':sum(x['unread_excluded'] for x in items),
            'employees':items,
            'note':'Latest recorded unread-excluded count per employee, not a sum across syncs. Unread chat identities are not stored by this collector.'}


@app.post('/audits',status_code=202,dependencies=[Depends(rl_admin('admin_heavy'))])
def submit_audit(data:AuditRequest,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    target=(data.employee_id if user.role=='admin' and data.employee_id is not None else user.id)
    assert_scope(user,target)
    if not db.get(models.User,target):raise HTTPException(404,'Employee not found')
    # Compute the reporting window at GENERATION TIME (now), in Asia/Karachi, and
    # store explicit UTC bounds so the worker, AI input and PDF all use the exact
    # same message-level window (DB requested-changes spec, 2026-11-17).
    tz=ZoneInfo('Asia/Karachi')
    now_utc=datetime.now(timezone.utc)
    period=(data.period or '').strip().lower()
    rolling={'last_25h':25,'last_7d':168,'last_15d':360,'last_30d':720}
    range_end=now_utc
    if period=='custom' or (data.start is not None or data.end is not None):
        if data.start is None or data.end is None:
            raise HTTPException(422,'Custom range requires both start and end dates')
        if data.end < data.start or (data.end-data.start).days>731:
            raise HTTPException(422,'Select a valid custom range of up to 731 days')
        range_start=datetime.combine(data.start,time.min,tzinfo=tz).astimezone(timezone.utc)
        range_end=datetime.combine(data.end+timedelta(days=1),time.min,tzinfo=tz).astimezone(timezone.utc)
        label=f'{data.start.isoformat()} to {data.end.isoformat()}'
        hours=max(1,round((range_end-range_start).total_seconds()/3600))
    elif period=='current_month':
        now_pkt=now_utc.astimezone(tz)
        first_this=now_pkt.replace(day=1,hour=0,minute=0,second=0,microsecond=0)
        range_start=first_this.astimezone(timezone.utc)
        range_end=now_utc
        label=f'Current month ({now_pkt.strftime("%b %Y")})'
        hours=max(1,round((range_end-range_start).total_seconds()/3600))
    elif period=='previous_month':
        now_pkt=now_utc.astimezone(tz)
        first_this=now_pkt.replace(day=1,hour=0,minute=0,second=0,microsecond=0)
        last_prev_end=first_this  # exclusive end = first of this month
        prev=(first_this-timedelta(days=1)).replace(day=1)
        range_start=prev.astimezone(timezone.utc)
        range_end=last_prev_end.astimezone(timezone.utc)
        label=f'Previous month ({prev.strftime("%b %Y")})'
        hours=max(1,round((range_end-range_start).total_seconds()/3600))
    else:
        hours=rolling.get(period, data.hours or 25)
        labels={25:'Last 25 hours',168:'Last 7 days',360:'Last 15 days',720:'Last 30 days'}
        label=labels.get(hours, f'Last {hours} hours')
        range_start=range_end-timedelta(hours=hours)
    job=models.AuditJob(employee_id=target,requested_by=user.id,hours=hours,
                        range_start=range_start,range_end=range_end,period_label=label)
    db.add(job);log_event(db,user.id,'audit_requested',target);db.commit()
    return {'ok':True,'job_id':job.id,'status':job.status,'period':label}

@app.get('/audits')
def audits(employee_id:int|None=None,start:date|None=None,end:date|None=None,
           limit:int=Query(30,ge=1,le=100),user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    if user.role!='admin':employee_id=user.id
    q=select(models.AuditJob).order_by(models.AuditJob.id.desc()).limit(limit)
    if employee_id is not None:q=q.where(models.AuditJob.employee_id==employee_id)
    if start is not None or end is not None:
        if start is None or end is None or end<start:raise HTTPException(422,'Valid start and end dates are required')
        tz=ZoneInfo('Asia/Karachi')
        begin=datetime.combine(start,time.min,tzinfo=tz).astimezone(timezone.utc)
        stop=datetime.combine(end+timedelta(days=1),time.min,tzinfo=tz).astimezone(timezone.utc)
        q=q.where(models.AuditJob.created_at>=begin,models.AuditJob.created_at<stop)
    rows=db.scalars(q).all()
    return {'jobs':[{'id':a.id,'employee_id':a.employee_id,'hours':a.hours,'period_label':a.period_label or f'Last {a.hours} hours','status':a.status,'created_at':a.created_at.isoformat(),'scheduled_for':a.scheduled_for.isoformat() if a.scheduled_for else None,'auto_generated':bool(a.auto_generated),'error':a.error} for a in rows]}

@app.get('/audits/{job_id}')
def audit_details(job_id:int,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    job=db.get(models.AuditJob,job_id)
    if not job:raise HTTPException(404,'Audit not found')
    assert_scope(user,job.employee_id)
    return {'id':job.id,'employee_id':job.employee_id,'hours':job.hours,'period_label':job.period_label or f'Last {job.hours} hours','status':job.status,'created_at':job.created_at.isoformat(),'scheduled_for':job.scheduled_for.isoformat() if job.scheduled_for else None,'auto_generated':bool(job.auto_generated),'error':job.error,'summary':json.loads(job.summary_json or '{}')}

@app.get('/audits/{job_id}/pdf')
def audit_pdf(job_id:int,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    job=db.get(models.AuditJob,job_id)
    if not job:raise HTTPException(404,'Audit not found')
    assert_scope(user,job.employee_id)
    if job.status!='completed' or not job.pdf_bytes:raise HTTPException(409,'PDF is not ready')
    return Response(job.pdf_bytes,media_type='application/pdf',headers={'Content-Disposition':f'attachment; filename="csr-audit-{job.id}.pdf"','Cache-Control':'no-store'})

@app.post('/audits/{job_id}/drill-pdf',dependencies=[Depends(rl_admin('admin_heavy'))])
def audit_drill_pdf(job_id:int,data:DrillPdf,user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    """Styled PDF of a single drill-down subset — the exact table shown in the admin popup."""
    job=db.get(models.AuditJob,job_id)
    if not job:raise HTTPException(404,'Audit not found')
    assert_scope(user,job.employee_id)
    employee=db.get(models.User,job.employee_id)
    name=(employee.full_name if employee else '') or f'Employee #{job.employee_id}'
    period=job.period_label or f'Last {job.hours} hours'
    cols=[str(c)[:60] for c in data.columns[:12]]
    ncol=len(cols)
    rows=[[str(c)[:400] for c in (list(r)[:ncol]+['']*(ncol-len(list(r)[:ncol])))] for r in data.rows[:500]]
    generated=(job.scheduled_for or job.created_at)
    pdf=reporting.generate_drill_pdf(name,data.label[:120],period,generated.isoformat() if generated else None,cols,rows)
    return Response(pdf,media_type='application/pdf',headers={'Content-Disposition':f'attachment; filename="csr-audit-detail-{job.id}.pdf"','Cache-Control':'no-store'})


def _archive_superseded(db,dry_run=True):
    """Hide (archive) old name-merged conversations that a stable-id (@lid)
    conversation now supersedes: within one employee + same title, if any
    conversation has a wa_id and any other has none, the ones WITHOUT a wa_id are
    the leftovers. NON-DESTRUCTIVE — it only sets archived=True (reversible)."""
    from collections import defaultdict
    report={'dry_run':dry_run,'conversations':0,'groups_with_leftovers':0,'archived':0,'titles':[]}
    convs=db.scalars(select(models.Conversation).where(models.Conversation.archived.is_(False))).all()
    report['conversations']=len(convs)
    groups=defaultdict(list)
    for c in convs:
        groups[(c.employee_id,' '.join(str(c.title or '').split()).casefold())].append(c)
    leftovers=[]
    for group in groups.values():
        if any(c.wa_id for c in group) and any(not c.wa_id for c in group):
            report['groups_with_leftovers']+=1
            leftovers.extend(c for c in group if not c.wa_id)
    report['archived']=len(leftovers)
    report['titles']=sorted({' '.join(str(c.title or '').split()) for c in leftovers})[:50]
    if not dry_run:
        for c in leftovers:c.archived=True
        db.commit()
    return report

@app.post('/admin/archive-superseded')
def admin_archive_superseded(dry_run:bool=Query(True),user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    """Archive (hide, NEVER delete) old name-merged conversations now superseded by a
    stable-id (@lid) conversation. dry_run=true (default) reports what it would hide;
    ?dry_run=false applies it. Reversible via /admin/conversations/{id}/archived."""
    return _archive_superseded(db,dry_run=dry_run)

@app.post('/admin/conversations/{conversation_id}/archived')
def admin_set_conversation_archived(conversation_id:int,archived:bool=Query(True),user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    """Manually archive/unarchive one conversation (reversible hide, no deletion)."""
    c=db.get(models.Conversation,conversation_id)
    if not c:raise HTTPException(404,'Conversation not found')
    assert_scope(user,c.employee_id)
    c.archived=bool(archived);db.commit()
    return {'id':c.id,'title':c.title,'archived':c.archived}

@app.post('/admin/unarchive-all')
def admin_unarchive_all(user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    """Reverse ALL archiving — make every hidden conversation visible again. No data
    was ever deleted, so this fully restores anything the cleanup hid."""
    n=db.execute(update(models.Conversation).where(models.Conversation.archived.is_(True)).values(archived=False)).rowcount
    db.commit()
    return {'unarchived':n}

@app.get('/admin/archived')
def admin_archived_list(user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    """List currently-hidden conversations (id, title) so you can see what the cleanup
    archived before reversing it."""
    rows=db.scalars(select(models.Conversation).where(models.Conversation.archived.is_(True)).order_by(models.Conversation.title)).all()
    return {'count':len(rows),'conversations':[{'id':c.id,'title':c.title,'employee_id':c.employee_id} for c in rows]}


def _merge_superseded(db,dry_run=True):
    """Combine a contact split across TWO rows by the name->@lid key change.
    Within one employee + same title, when EXACTLY ONE conversation carries a
    wa_id (@lid) and the rest carry none, the wa_id-less rows are the old
    name-keyed leftovers for the SAME contact: move their messages into the @lid
    conversation (skipping fingerprints it already has, so no duplicates) and
    ARCHIVE the emptied leftovers. NON-DESTRUCTIVE — no message or conversation
    is ever deleted; archiving is reversible via /admin/unarchive-all. A title
    group with TWO OR MORE @lid rows is a genuine same-name set and is left
    untouched, so distinct same-name contacts are never merged together."""
    from collections import defaultdict
    report={'dry_run':dry_run,'groups_merged':0,'conversations_merged':0,'messages_moved':0,'details':[]}
    convs=db.scalars(select(models.Conversation).where(models.Conversation.archived.is_(False))).all()
    groups=defaultdict(list)
    for c in convs:
        groups[(c.employee_id,' '.join(str(c.title or '').split()).casefold())].append(c)
    for group in groups.values():
        targets=[c for c in group if c.wa_id]
        leftovers=[c for c in group if not c.wa_id]
        if len(targets)!=1 or not leftovers:
            continue
        target=targets[0]
        known=set(db.scalars(select(models.Message.fingerprint).where(
            models.Message.conversation_id==target.id)).all())
        moved_here=0
        for lo in leftovers:
            msgs=db.scalars(select(models.Message).where(models.Message.conversation_id==lo.id)).all()
            for m in msgs:
                if m.fingerprint in known:continue
                known.add(m.fingerprint)
                moved_here+=1
                if not dry_run:m.conversation_id=target.id
            if not dry_run:lo.archived=True
            report['conversations_merged']+=1
        report['messages_moved']+=moved_here
        report['groups_merged']+=1
        report['details'].append({'title':target.title,'target_id':target.id,
            'leftovers':len(leftovers),'messages_moved':moved_here})
    report['details']=report['details'][:100]
    if not dry_run:db.commit()
    return report

@app.post('/admin/merge-duplicates')
def admin_merge_duplicates(dry_run:bool=Query(True),user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    """Merge contacts that the name->@lid key change split into two rows: move the
    old name-keyed row's messages into the @lid row (de-duped by fingerprint) and
    archive the emptied row. dry_run=true (default) previews what WOULD merge;
    ?dry_run=false applies it. Reversible via /admin/unarchive-all. Genuine
    same-name contacts (a title with 2+ @lid rows) are left untouched."""
    return _merge_superseded(db,dry_run=dry_run)

@app.get('/admin/analytics')
def admin_analytics(start:date|None=None,end:date|None=None,
                    employee_id:int|None=None,bucket:str='day',
                    user:models.User=Depends(admin_only),db:Session=Depends(get_db)):
    """Optional PKT inclusive date range. No bounds means the full historical dataset."""
    if (start is None)!=(end is None):
        raise HTTPException(422,'Provide both start and end dates or neither for All Time')
    filtered=start is not None
    if filtered and (end<start or (end-start).days>730):
        raise HTTPException(422,'Select a valid range of up to 731 days')
    if bucket not in ('day','month'):raise HTTPException(422,'bucket must be day or month')
    if employee_id is not None:
        u=db.get(models.User,employee_id)
        if not u or u.role!='employee':raise HTTPException(404,'Employee not found')
    tz=ZoneInfo('Asia/Karachi')
    if filtered:
        begin=datetime.combine(start,time.min,tzinfo=tz).astimezone(timezone.utc)
        stop=datetime.combine(end+timedelta(days=1),time.min,tzinfo=tz).astimezone(timezone.utc)
    # Bars rely on captured event timestamps; older undated messages are not guessed.
    stmt=(select(models.Message.occurred_at,models.Message.conversation_id)
          .join(models.Conversation,models.Conversation.id==models.Message.conversation_id)
          .where(models.Message.occurred_at.is_not(None),is_message_record(models.Message.media)))
    if filtered:stmt=stmt.where(models.Message.occurred_at>=begin,models.Message.occurred_at<stop)
    if employee_id is not None:stmt=stmt.where(models.Conversation.employee_id==employee_id)
    events=db.execute(stmt).all()
    counts={};conversations_by_period={}
    for event_time,conversation_id in events:
        local=event_time.astimezone(tz)
        key=local.strftime('%Y-%m' if bucket=='month' else '%Y-%m-%d')
        counts[key]=counts.get(key,0)+1
        conversations_by_period.setdefault(key,set()).add(conversation_id)
    series=[{'period':k,'messages':v,'conversations':len(conversations_by_period[k])} for k,v in sorted(counts.items())]
    dated_chat_ids={cid for ids in conversations_by_period.values() for cid in ids}
    # IMPORTANT: A conversation can be synced (created/updated in our DB)
    # without a trustworthy WhatsApp message date. These are DIFFERENT metrics.
    # Previous UI called the latter "Conversations active in period" and hid
    # chat records containing only undated messages, giving 27 instead of 36.
    # Count saved/updated conversations separately, without inventing event dates.
    if filtered:
        cohort_query=select(models.Conversation.id).where(or_(
            and_(models.Conversation.first_seen_at>=begin,models.Conversation.first_seen_at<stop),
            and_(models.Conversation.last_seen_at>=begin,models.Conversation.last_seen_at<stop),
            models.Conversation.id.in_(dated_chat_ids) if dated_chat_ids else False
        ))
        if employee_id is not None:
            cohort_query=cohort_query.where(models.Conversation.employee_id==employee_id)
        cohort_ids=set(db.scalars(cohort_query).all())
    else:
        cohort_query=select(models.Conversation.id)
        if employee_id is not None:
            cohort_query=cohort_query.where(models.Conversation.employee_id==employee_id)
        cohort_ids=set(db.scalars(cohort_query).all())
    classes={}
    if cohort_ids:
        class_stmt=select(models.Conversation.state,func.count()).where(models.Conversation.id.in_(cohort_ids)).group_by(models.Conversation.state)
        classes=dict(db.execute(class_stmt).all())
    classes={k or 'unclassified':v for k,v in classes.items()}
    reports_stmt=select(models.AuditJob.status,func.count())
    if filtered:reports_stmt=reports_stmt.where(models.AuditJob.created_at>=begin,models.AuditJob.created_at<stop)
    if employee_id is not None:reports_stmt=reports_stmt.where(models.AuditJob.employee_id==employee_id)
    reports=dict(db.execute(reports_stmt.group_by(models.AuditJob.status)).all())
    sync_stmt=select(func.count()).select_from(models.SyncRun).where(models.SyncRun.status=='completed')
    if filtered:sync_stmt=sync_stmt.where(models.SyncRun.completed_at>=begin,models.SyncRun.completed_at<stop)
    if employee_id is not None:sync_stmt=sync_stmt.where(models.SyncRun.employee_id==employee_id)
    unverified=select(func.count()).select_from(models.Message).join(models.Conversation).where(models.Message.occurred_at.is_(None),is_message_record(models.Message.media))
    if filtered:unverified=unverified.where(models.Message.received_at>=begin,models.Message.received_at<stop)
    if employee_id is not None:unverified=unverified.where(models.Conversation.employee_id==employee_id)
    undated_all=select(func.count()).select_from(models.Message).join(models.Conversation).where(models.Message.occurred_at.is_(None),is_message_record(models.Message.media))
    all_saved=select(func.count()).select_from(models.Message).join(models.Conversation).where(is_message_record(models.Message.media))
    all_calls=select(func.count()).select_from(models.Message).join(models.Conversation).where(is_call_event(models.Message.media))
    undated_calls=select(func.count()).select_from(models.Message).join(models.Conversation).where(is_call_event(models.Message.media),models.Message.occurred_at.is_(None))
    dated_calls_in_range=select(func.count()).select_from(models.Message).join(models.Conversation).where(is_call_event(models.Message.media),models.Message.occurred_at.is_not(None))
    if filtered:dated_calls_in_range=dated_calls_in_range.where(models.Message.occurred_at>=begin,models.Message.occurred_at<stop)
    if employee_id is not None:
        undated_all=undated_all.where(models.Conversation.employee_id==employee_id)
        all_saved=all_saved.where(models.Conversation.employee_id==employee_id)
        all_calls=all_calls.where(models.Conversation.employee_id==employee_id)
        undated_calls=undated_calls.where(models.Conversation.employee_id==employee_id)
        dated_calls_in_range=dated_calls_in_range.where(models.Conversation.employee_id==employee_id)
    total_all=db.scalar(all_saved) or 0
    total_undated=db.scalar(undated_all) or 0
    return {'start':start.isoformat() if filtered else None,'end':end.isoformat() if filtered else None,
            'scope':'date_range' if filtered else 'all_time','timezone':'Asia/Karachi','bucket':bucket,
            'employee_id':employee_id,'messages_with_verified_or_inferred_event_time':len(events),
            # Older field remains for callers interested in timestamp-proven
            # message activity. New field is the Admin's saved/updated count.
            'conversations_active_in_range':len(dated_chat_ids),
            'conversations_saved_or_updated_in_range':len(cohort_ids),
            'conversations_without_dated_message_in_range':len(cohort_ids-dated_chat_ids),
            'completed_sync_runs_in_range':db.scalar(sync_stmt),
            'unverified_legacy_messages_received_in_range':db.scalar(unverified),
            'all_saved_messages':total_all,
            'call_placeholders_all_time':db.scalar(all_calls) or 0,
            'call_placeholders_undated_all_time':db.scalar(undated_calls) or 0,
            'dated_call_events_in_range':db.scalar(dated_calls_in_range) or 0,
            'undated_event_messages_all_time':total_undated,
            'dated_messages_outside_selected_range':(total_all-total_undated-len(events)) if filtered else 0,
            'reports':reports,'lead_states':classes,'series':series,
            'note':('Messages exclude WhatsApp call-event placeholders. Call events remain saved separately; undated calls are not assigned an event month.'
                    if not filtered else 'Message counts exclude call placeholders. Charts use WhatsApp message event dates. Conversation count includes chats saved/updated in the system; undated calls are never assigned an event month.')}
