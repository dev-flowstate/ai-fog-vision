import json

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel

from ..lab.service import CATEGORIES
from ..security import require_admin
from ..state import get_state
from .common import parse_options

router = APIRouter(prefix="/api/lab", tags=["vision-lab"], dependencies=[Depends(require_admin)])


class DatasetIn(BaseModel):
    name: str


class CategoriesIn(BaseModel):
    categories: list[str]


def _cats(raw: str) -> list[str]:
    return [c.strip() for c in raw.split(",") if c.strip()]


@router.get("/categories")
def categories():
    return {"categories": CATEGORIES}


@router.get("/datasets")
def list_datasets():
    return get_state().lab.list_datasets()


@router.post("/datasets")
def create_dataset(body: DatasetIn):
    return get_state().lab.create_dataset(body.name)


@router.get("/datasets/{ds_id}")
def get_dataset(ds_id: str):
    return get_state().lab.get_dataset(ds_id)


@router.delete("/datasets/{ds_id}")
def delete_dataset(ds_id: str):
    get_state().lab.delete_dataset(ds_id)
    return {"deleted": ds_id}


@router.post("/datasets/{ds_id}/items")
def add_items(ds_id: str, files: list[UploadFile] = File(...), categories: str = Form("")):
    lab, cats = get_state().lab, _cats(categories)
    added, errors = [], []
    for f in files:
        try:
            added.append(lab.add_item(ds_id, f.filename or "", f.file.read(), cats))
        except HTTPException as exc:
            if exc.status_code == 404:
                raise
            errors.append({"filename": f.filename, "error": exc.detail})
    return {"added": added, "errors": errors}


@router.post("/datasets/{ds_id}/synthetic")
def synthetic(ds_id: str, scenes: int = Form(4), seed: int = Form(42)):
    return get_state().lab.generate_synthetic(ds_id, scenes, seed)


@router.put("/items/{item_id}/categories")
def set_categories(item_id: str, body: CategoriesIn):
    return get_state().lab.set_categories(item_id, body.categories)


@router.post("/items/{item_id}/ground-truth")
def ground_truth(item_id: str, kind: str = Form(...), file: UploadFile = File(...)):
    return get_state().lab.attach_ground_truth(item_id, kind, file.file.read())


@router.delete("/items/{item_id}")
def delete_item(item_id: str):
    get_state().lab.delete_item(item_id)
    return {"deleted": item_id}


@router.post("/datasets/{ds_id}/runs")
def start_run(ds_id: str, label: str = Form(""), options: str | None = Form(None)):
    return get_state().lab.start_run(ds_id, label, parse_options(options))


@router.get("/runs")
def list_runs(dataset_id: str | None = None):
    return get_state().lab.list_runs(dataset_id)


@router.get("/runs/{run_id}")
def get_run(run_id: str):
    return get_state().lab.get_run(run_id)


@router.delete("/runs/{run_id}")
def cancel_run(run_id: str):
    get_state().jobs.cancel(run_id)
    return {"cancelled": run_id}


@router.get("/runs/{run_id}/report.json")
def report_json(run_id: str):
    run = get_state().lab.get_run(run_id)
    return PlainTextResponse(json.dumps(run, indent=2, default=str), media_type="application/json",
                             headers={"Content-Disposition": f'attachment; filename="vision-lab-{run_id[:8]}.json"'})


@router.get("/runs/{run_id}/report.csv")
def report_csv(run_id: str):
    return PlainTextResponse(get_state().lab.report_csv(run_id), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="vision-lab-{run_id[:8]}.csv"'})


@router.get("/runs/{run_id}/files/{name}")
def run_file(run_id: str, name: str):
    path = get_state().lab.run_file(run_id, name)
    if path is None:
        raise HTTPException(404, "File not found")
    return FileResponse(path, media_type="image/jpeg")


@router.get("/compare")
def compare(base: str, target: str):
    return get_state().lab.compare(base, target)
