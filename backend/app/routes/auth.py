import logging

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Request,
    status,
)
from sqlalchemy.orm import Session

from app import models, schemas
from app.auth import (
    check_login,
    get_current_user,
    get_user_by_email,
)
from app.database import get_db
from app.services import login_throttle

# Log lines carry ids, fixed words and counts only: never the password, the
# email or the IP (email_ref / ip_ref are the start of the stored keyed hash).
# WARNING, so the lines reach the platform log without an extra handler.
logger = logging.getLogger("caseflow.auth")

router = APIRouter(
    prefix="/auth",
    tags=["Authentication"],
)


def _user_id_for_log(user: models.User | None) -> str:
    return str(user.id) if user is not None else "-"


@router.post(
    "/login",
    response_model=schemas.LoginResponse,
)
def login(
    login_data: schemas.LoginRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    attempt = login_throttle.begin_attempt(
        db,
        email=login_data.email,
        ip=login_throttle.client_ip(request),
    )

    blocked_scope = login_throttle.blocked_scope(attempt)
    if blocked_scope is not None:
        # The password is not checked while blocked.
        known_user = get_user_by_email(db, login_data.email)
        db.commit()
        logger.warning(
            "login blocked: scope=%s user_id=%s email_ref=%s ip_ref=%s",
            blocked_scope,
            _user_id_for_log(known_user),
            attempt.email_ref,
            attempt.ip_ref,
        )
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=login_throttle.TOO_MANY_ATTEMPTS,
        )

    user, failure_reason = check_login(
        db=db,
        email=login_data.email,
        password=login_data.password,
    )

    if failure_reason is not None:
        login_throttle.record_failure(db, attempt)
        db.commit()
        logger.warning(
            "login failed: reason=%s user_id=%s email_ref=%s ip_ref=%s "
            "email_failures=%s ip_failures=%s",
            failure_reason,
            _user_id_for_log(user),
            attempt.email_ref,
            attempt.ip_ref,
            attempt.email_row.failures,
            attempt.ip_row.failures,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="E-Mail-Adresse oder Passwort ist falsch",
        )

    login_throttle.record_success(db, attempt)
    db.commit()

    request.session.clear()
    request.session["user_id"] = user.id

    return {
        "message": "Anmeldung erfolgreich",
        "user": user,
    }


@router.post("/logout")
def logout(request: Request):
    request.session.clear()

    return {
        "message": "Abmeldung erfolgreich",
    }


@router.get(
    "/me",
    response_model=schemas.CurrentUserResponse,
)
def get_my_profile(
    current_user: models.User = Depends(
        get_current_user
    ),
):
    return current_user