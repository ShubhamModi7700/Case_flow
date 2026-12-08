from functools import lru_cache

from fastapi import (
    Depends,
    HTTPException,
    Request,
    status,
)
from pwdlib import PasswordHash
from sqlalchemy.orm import Session

from app import models
from app.database import get_db

password_hash = PasswordHash.recommended()


def hash_password(password: str) -> str:
    return password_hash.hash(password)


def verify_password(
    plain_password: str,
    hashed_password: str,
) -> bool:
    return password_hash.verify(
        plain_password,
        hashed_password,
    )


def get_user_by_email(
    db: Session,
    email: str,
) -> models.User | None:
    normalized_email = email.strip().lower()

    return (
        db.query(models.User)
        .filter(models.User.email == normalized_email)
        .first()
    )


LOGIN_UNKNOWN_EMAIL = "unknown_email"
LOGIN_INACTIVE_USER = "inactive_user"
LOGIN_WRONG_PASSWORD = "wrong_password"


@lru_cache(maxsize=1)
def _dummy_password_hash() -> str:
    return password_hash.hash("caseflow-login-timing-dummy")


def check_login(
    db: Session,
    email: str,
    password: str,
) -> tuple[models.User | None, str | None]:
    """(user, None) on success; otherwise (user or None, reason for the log).

    An unknown or inactive account is checked against a dummy hash, so it
    takes as long as a wrong password and the answer time does not reveal
    whether an account exists (step 31).
    """
    user = get_user_by_email(db, email)

    if user is None or not user.is_active:
        verify_password(password, _dummy_password_hash())
        reason = LOGIN_UNKNOWN_EMAIL if user is None else LOGIN_INACTIVE_USER
        return user, reason

    if not verify_password(
        password,
        user.hashed_password,
    ):
        return user, LOGIN_WRONG_PASSWORD

    return user, None


def authenticate_user(
    db: Session,
    email: str,
    password: str,
) -> models.User | None:
    user, reason = check_login(db, email, password)
    return user if reason is None else None


def get_current_user(
    request: Request,
    db: Session = Depends(get_db),
) -> models.User:
    user_id = request.session.get("user_id")

    if not isinstance(user_id, int):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentifizierung erforderlich",
        )

    user = (
        db.query(models.User)
        .filter(models.User.id == user_id)
        .first()
    )

    if user is None or not user.is_active:
        request.session.clear()

        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Ungültige oder abgelaufene Sitzung",
        )

    return user

def require_roles(*allowed_roles: str):
    normalized_allowed = {role.strip().title() for role in allowed_roles}

    def dependency(
        current_user: models.User = Depends(get_current_user),
    ) -> models.User:
        current_role = (current_user.role or "").strip().title()
        if current_role == "Admin":
            current_role = "Manager"

        if current_role not in normalized_allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Sie haben keine Berechtigung für diese Aktion",
            )

        return current_user

    return dependency


require_manager = require_roles("Manager")
require_editor = require_roles("Manager", "User")
