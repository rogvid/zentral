from __future__ import annotations

import asyncio
import multiprocessing
from typing import Any

import pytest
from sqlalchemy import delete, select, update

from tests.conftest import IS_POSTGRES, make_settings
from tests.helpers import audit_events, make_ticket
from zentral.audit.trail import AuditTrail
from zentral.db.models import AuditEvent, Base
from zentral.runtime import build_runtime


async def verify(client, auth) -> dict:
    r = await client.post("/api/v1/audit/verify", headers=auth("auditor"))
    assert r.status_code == 200
    return r.json()


async def seed(client, auth, n=4):
    for _ in range(n):
        await make_ticket(client, auth)


async def test_chain_verifies_and_is_contiguous(client, auth, db):
    await seed(client, auth)
    result = await verify(client, auth)
    assert result["ok"] is True and result["checked"] >= 4
    seqs = list((await db.scalars(select(AuditEvent.seq).order_by(AuditEvent.seq))).all())
    assert seqs == list(range(1, len(seqs) + 1))


async def test_modified_event_is_detected(client, auth, as_db_superuser):
    db = as_db_superuser
    await seed(client, auth)
    await db.execute(update(AuditEvent).where(AuditEvent.seq == 2).values(actor_id="someone-else"))
    await db.commit()
    assert await verify(client, auth) == {
        "ok": False,
        "checked": 1,
        "first_bad_seq": 2,
        "archived_through": 0,
    }


async def test_modified_details_are_detected(client, auth, as_db_superuser):
    db = as_db_superuser
    await seed(client, auth)
    await db.execute(update(AuditEvent).where(AuditEvent.seq == 3).values(details={"forged": True}))
    await db.commit()
    assert (await verify(client, auth))["first_bad_seq"] == 3


async def test_deleted_event_is_detected(client, auth, as_db_superuser):
    db = as_db_superuser
    await seed(client, auth)
    await db.execute(delete(AuditEvent).where(AuditEvent.seq == 2))
    await db.commit()
    assert (await verify(client, auth))["first_bad_seq"] == 2


async def test_truncated_tail_then_rewrite_needs_the_key(client, auth, as_db_superuser, runtime):
    db = as_db_superuser
    """An attacker with DB access but without the HMAC key cannot re-chain events."""
    await seed(client, auth)
    forger = AuditTrail("attacker-does-not-know-the-real-key")
    event = await db.get(AuditEvent, 2)
    event.action = "nothing.happened"
    event.hash = forger._digest(event.prev_hash, event)
    await db.commit()
    assert (await verify(client, auth))["first_bad_seq"] == 2
    assert (
        make_settings().audit_hmac_key.get_secret_value() != "attacker-does-not-know-the-real-key"
    )


async def test_audit_api_filters_and_paginates(client, auth):
    await seed(client, auth, 6)
    first = await client.get("/api/v1/audit/events", headers=auth("auditor"), params={"limit": 3})
    body = first.json()
    assert len(body["items"]) == 3 and body["next_before_seq"]
    second = await client.get(
        "/api/v1/audit/events",
        headers=auth("auditor"),
        params={"limit": 3, "before_seq": body["next_before_seq"]},
    )
    assert second.json()["items"][0]["seq"] < body["items"][-1]["seq"]
    created = await audit_events(client, auth, action="ticket.created")
    assert len(created) == 6 and all(e["channel"] == "api" for e in created)
    assert all(len(e["request_id"]) == 32 for e in created)


async def test_reading_the_audit_trail_is_audited(client, auth):
    await audit_events(client, auth)
    assert (await audit_events(client, auth, action="audit.read"))[0]["actor_kind"] == "user"


async def test_action_and_audit_commit_atomically(client, auth, db, runtime, monkeypatch):
    """If the audit write fails, the business change must not be committed."""

    async def boom(*args, **kwargs):
        raise RuntimeError("audit store unavailable")

    monkeypatch.setattr(runtime.trail, "write", boom)
    client._transport.raise_app_exceptions = False
    r = await client.post(
        "/api/v1/tickets", headers=auth("admin"), json={"subject": "s", "body": "b"}
    )
    assert r.status_code == 500
    assert r.json()["detail"] == "internal error" and "audit store" not in r.text
    from zentral.db.models import Ticket

    assert (await db.scalars(select(Ticket))).all() == []


@pytest.mark.skipif(not IS_POSTGRES, reason="database-level guard exists on PostgreSQL only")
@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE audit_events SET actor_id = 'x' WHERE seq = 1",
        "DELETE FROM audit_events WHERE seq = 1",
        "TRUNCATE audit_events",
    ],
)
async def test_database_refuses_to_rewrite_history(client, auth, db, statement):
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError

    await seed(client, auth, 1)
    with pytest.raises(DBAPIError, match="append-only"):
        await db.execute(text(statement))
    await db.rollback()
    assert (await verify(client, auth))["ok"] is True


async def test_audit_key_rotation_keeps_old_events_verifiable(client, auth, db, runtime):
    await seed(client, auth, 2)
    old_key = runtime.settings.audit_hmac_key.get_secret_value()
    new_key = "n" * 40

    # Rotated without declaring the old key: old events no longer verify.
    assert (await AuditTrail(new_key).verify(db)).first_bad_seq == 1

    # Rotated properly: old events verify under the retired key, new ones are
    # written with the new key and chain on from the old ones.
    runtime.trail = rotated = AuditTrail(new_key, (old_key,))
    client._transport.app.state.runtime.trail = rotated
    await seed(client, auth, 2)
    result = await rotated.verify(db)
    assert result.ok and result.checked >= 4
    # The retired key alone cannot produce events that pass as current ones…
    assert not (await AuditTrail(old_key).verify(db)).ok
    # …and an unrelated key verifies nothing.
    assert (await AuditTrail("x" * 40, ("y" * 40,)).verify(db)).first_bad_seq == 1


_RACE_COMMITS = 150


def _append_audit_events(database_url: str, start: Any, commits: int) -> None:
    """One writer process: commits audit events as fast as it can."""

    async def run() -> None:
        runtime = build_runtime(make_settings(database_url=database_url))
        try:
            start.wait()
            for i in range(commits):
                async with runtime.sessions() as session:
                    ctx = runtime.system_ctx(session, "race")
                    ctx.audit("test.race", "test", i)
                    await ctx.commit()
        finally:
            await runtime.aclose()

    asyncio.run(run())


@pytest.mark.skipif(IS_POSTGRES, reason="the SQLite file lock; PostgreSQL uses an advisory lock")
async def test_writers_in_separate_processes_keep_one_gap_free_chain(tmp_path):
    """The server and the worker are two processes on one SQLite database (scripts/e2e.sh).

    Both append to the chain at once; every event must still get its own sequence
    number, with no gaps, and the chain must verify.
    """
    database_url = f"sqlite+aiosqlite:///{tmp_path / 'race.db'}"
    runtime = build_runtime(make_settings(database_url=database_url))
    try:
        async with runtime.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

        spawn = multiprocessing.get_context("spawn")
        start = spawn.Event()
        writers = [
            spawn.Process(target=_append_audit_events, args=(database_url, start, _RACE_COMMITS))
            for _ in range(2)
        ]
        for writer in writers:
            writer.start()
        start.set()
        for writer in writers:
            await asyncio.to_thread(writer.join, 120)
        assert [writer.exitcode for writer in writers] == [0, 0]

        async with runtime.sessions() as session:
            seqs = list(
                (await session.scalars(select(AuditEvent.seq).order_by(AuditEvent.seq))).all()
            )
            assert seqs == list(range(1, 2 * _RACE_COMMITS + 1))
            result = await runtime.trail.verify(session)
            assert result.ok and result.checked == 2 * _RACE_COMMITS
    finally:
        await runtime.aclose()
