from fastapi import APIRouter, HTTPException, Query

from ..state import get_state

router = APIRouter(prefix="/api/history", tags=["history"])


@router.get("")
def list_history(limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0), source: str | None = None):
    return get_state().history.list(limit, offset, source)


@router.get("/stats")
def history_stats():
    return get_state().history.stats()


@router.delete("/{row_id}")
def delete_history(row_id: str):
    if not get_state().history.delete(row_id):
        raise HTTPException(404, "Not found")
    return {"deleted": row_id}


@router.delete("")
def clear_history():
    return {"deleted": get_state().history.clear()}
