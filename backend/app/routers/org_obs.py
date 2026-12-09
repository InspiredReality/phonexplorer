"""OrgObs router — GET/PUT/DELETE for individual OrgOb nodes, plus batch reorder."""
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.deps import get_db
from app.models.org_ob import OrgOb, OrgObImage, OrgObLink
from app.models.tag import Tag

router = APIRouter(prefix="/api/org-obs", tags=["org-obs"])

ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB


CUSTOM_PREFIX = "custom."


def custom_fields_of(meta: dict | None) -> dict:
    """User-defined fields live in meta under "custom.<name>"; anything else is core/internal."""
    return {k[len(CUSTOM_PREFIX):]: v for k, v in (meta or {}).items() if k.startswith(CUSTOM_PREFIX)}


def merge_custom_fields(meta: dict | None, fields: dict[str, str]) -> dict:
    """Replace every "custom.*" entry in meta with `fields`, leaving other keys untouched."""
    merged = {k: v for k, v in (meta or {}).items() if not k.startswith(CUSTOM_PREFIX)}
    for name, value in fields.items():
        name = name.strip()
        if name:
            merged[CUSTOM_PREFIX + name] = value
    return merged


# ── Schemas ───────────────────────────────────────────────────────────────────

class OrgObUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    description: str | None = None
    parent_id: int | None = None
    meta: dict[str, Any] | None = None
    order_index: int | None = None
    length_m: float | None = None
    width_m: float | None = None
    height_m: float | None = None
    shape: str | None = Field(default=None, max_length=32)
    color: str | None = Field(default=None, max_length=7)
    x: float | None = None
    y: float | None = None
    z: float | None = None
    # User-defined fields, stored in meta as "custom.<name>"; replaces the full set when sent.
    custom_fields: dict[str, str] | None = None
    tag_ids: list[int] | None = None


class LinkCreate(BaseModel):
    source_id: int
    target_id: int


class ReorderItem(BaseModel):
    id: int
    order_index: int


class ReorderRequest(BaseModel):
    items: list[ReorderItem]


# ── Helpers ───────────────────────────────────────────────────────────────────

def _org_ob_dict(org_ob: OrgOb, include_children: bool = False) -> dict:
    data: dict = {
        "id":             org_ob.id,
        "reality_id":     org_ob.reality_id,
        "parent_id":      org_ob.parent_id,
        "name":           org_ob.name,
        "description":    org_ob.description,
        "image_path":     org_ob.image_path,
        "length_m":       org_ob.length_m,
        "width_m":        org_ob.width_m,
        "height_m":       org_ob.height_m,
        "shape":          org_ob.shape,
        "color":          org_ob.color,
        "x":              org_ob.x,
        "y":              org_ob.y,
        "z":              org_ob.z,
        "custom_fields":  custom_fields_of(org_ob.meta),
        "tags":           [{"id": t.id, "name": t.name, "color": t.color} for t in org_ob.tags],
        "meta":           org_ob.meta or {},
        "order_index":    org_ob.order_index,
        "children_count": len(org_ob.children),
        "created_at":     org_ob.created_at.isoformat() if org_ob.created_at else None,
        "updated_at":     org_ob.updated_at.isoformat() if org_ob.updated_at else None,
    }
    if include_children:
        data["children"] = [_org_ob_dict(c) for c in org_ob.children]
    return data


async def _get_org_ob(org_ob_id: int, db: AsyncSession) -> OrgOb:
    # Session.get() doesn't apply the mapper's default selectin eager-load
    # for a self-referential relationship reliably in async mode, so it's
    # requested explicitly here. Two levels: immediate children (returned in
    # the response) plus their own children, needed to compute each child's
    # children_count.
    org_ob = await db.scalar(
        select(OrgOb)
        .options(selectinload(OrgOb.children).selectinload(OrgOb.children))
        .where(OrgOb.id == org_ob_id)
    )
    if not org_ob:
        raise HTTPException(status_code=404, detail="OrgOb not found")
    return org_ob


async def _is_descendant(candidate_parent_id: int, node_id: int, db: AsyncSession) -> bool:
    """Return True if candidate_parent_id is (or descends from) node_id — would create a cycle."""
    visited: set[int] = set()
    current_id: int | None = candidate_parent_id
    while current_id is not None:
        if current_id == node_id:
            return True
        if current_id in visited:
            break
        visited.add(current_id)
        current_id = await db.scalar(select(OrgOb.parent_id).where(OrgOb.id == current_id))
    return False


# ── Routes ────────────────────────────────────────────────────────────────────

@router.get("")
async def list_all_org_obs(db: AsyncSession = Depends(get_db)):
    """Every OrgOb across all realities, flat — used by the OrgObs 3D page."""
    rows = await db.execute(select(OrgOb).order_by(OrgOb.reality_id, OrgOb.id))
    return {"org_obs": [_org_ob_dict(o) for o in rows.scalars().all()]}


def _link_dict(link: OrgObLink) -> dict:
    return {"id": link.id, "source_id": link.source_id, "target_id": link.target_id}


# Declared before "/{org_ob_id}" so "links" is not read as an id.
@router.get("/links")
async def list_links(db: AsyncSession = Depends(get_db)):
    rows = await db.execute(select(OrgObLink).order_by(OrgObLink.id))
    return {"links": [_link_dict(l) for l in rows.scalars().all()]}


@router.post("/links", status_code=201)
async def create_link(body: LinkCreate, db: AsyncSession = Depends(get_db)):
    if body.source_id == body.target_id:
        raise HTTPException(status_code=400, detail="Cannot link an OrgOb to itself")
    a, b = sorted((body.source_id, body.target_id))
    found = (await db.execute(select(OrgOb.id).where(OrgOb.id.in_([a, b])))).scalars().all()
    if len(found) != 2:
        raise HTTPException(status_code=404, detail="OrgOb not found")
    existing = await db.scalar(
        select(OrgObLink).where(OrgObLink.source_id == a, OrgObLink.target_id == b)
    )
    if existing:
        raise HTTPException(status_code=409, detail="These OrgObs are already linked")
    link = OrgObLink(source_id=a, target_id=b)
    db.add(link)
    await db.commit()
    await db.refresh(link)
    return {"link": _link_dict(link)}


@router.delete("/links/{link_id}")
async def delete_link(link_id: int, db: AsyncSession = Depends(get_db)):
    link = await db.get(OrgObLink, link_id)
    if not link:
        raise HTTPException(status_code=404, detail="Link not found")
    await db.delete(link)
    await db.commit()
    return {"message": "Link deleted"}


@router.post("/reorder")
async def reorder_org_obs(body: ReorderRequest, db: AsyncSession = Depends(get_db)):
    ids = [item.id for item in body.items]
    rows = await db.execute(select(OrgOb).where(OrgOb.id.in_(ids)))
    ob_map = {o.id: o for o in rows.scalars().all()}
    for item in body.items:
        if item.id in ob_map:
            ob_map[item.id].order_index = item.order_index
    await db.commit()
    return {"message": "Reordered"}


@router.get("/{org_ob_id}")
async def get_org_ob(org_ob_id: int, db: AsyncSession = Depends(get_db)):
    org_ob = await _get_org_ob(org_ob_id, db)
    return {"org_ob": _org_ob_dict(org_ob, include_children=True)}


@router.put("/{org_ob_id}")
async def update_org_ob(org_ob_id: int, body: OrgObUpdate, db: AsyncSession = Depends(get_db)):
    org_ob = await _get_org_ob(org_ob_id, db)

    if body.name is not None:
        org_ob.name = body.name
    if body.description is not None:
        org_ob.description = body.description
    if body.meta is not None:
        org_ob.meta = body.meta
    if body.order_index is not None:
        org_ob.order_index = body.order_index

    # Dimensions are nullable, so an explicit null clears them; omitted keys are left alone.
    for dim in ("length_m", "width_m", "height_m", "x", "y", "z"):
        if dim in body.model_fields_set:
            setattr(org_ob, dim, getattr(body, dim))

    if body.shape is not None:
        org_ob.shape = body.shape
    if body.color is not None:
        org_ob.color = body.color

    if body.custom_fields is not None:
        org_ob.meta = merge_custom_fields(org_ob.meta, body.custom_fields)

    if body.tag_ids is not None:
        tags = (await db.execute(select(Tag).where(Tag.id.in_(body.tag_ids)))).scalars().all()
        org_ob.tags = list(tags)

    # An explicit null moves the node to the top level; an omitted key leaves it where it is.
    if "parent_id" in body.model_fields_set and body.parent_id != org_ob.parent_id:
        if body.parent_id is not None:
            if await _is_descendant(body.parent_id, org_ob.id, db):
                raise HTTPException(
                    status_code=400, detail="Cannot set a descendant as parent (would create cycle)"
                )
            new_parent = await db.scalar(
                select(OrgOb).where(OrgOb.id == body.parent_id, OrgOb.reality_id == org_ob.reality_id)
            )
            if not new_parent:
                raise HTTPException(status_code=404, detail="Parent OrgOb not found in same Reality")
        # Land at the end of the new level.
        org_ob.order_index = await db.scalar(
            select(func.count(OrgOb.id)).where(
                OrgOb.reality_id == org_ob.reality_id,
                OrgOb.parent_id.is_(None) if body.parent_id is None else OrgOb.parent_id == body.parent_id,
            )
        ) or 0
        org_ob.parent_id = body.parent_id

    await db.commit()
    await db.refresh(org_ob)
    return {"org_ob": _org_ob_dict(org_ob, include_children=True)}


@router.get("/{org_ob_id}/image")
async def get_org_ob_image(org_ob_id: int, db: AsyncSession = Depends(get_db)):
    img = await db.get(OrgObImage, org_ob_id)
    if not img:
        raise HTTPException(status_code=404, detail="No image")
    # The URL carries a version query, so a changed photo always has a new URL.
    return Response(
        content=img.data,
        media_type=img.content_type,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.post("/{org_ob_id}/image")
async def upload_org_ob_image(
    org_ob_id: int,
    image: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
):
    org_ob = await _get_org_ob(org_ob_id, db)

    if image.content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="Unsupported image type")

    data = await image.read()
    if len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image too large (max 10 MB)")

    # image_path is the URL the photo is served from; the timestamp busts caches on re-upload.
    existing = await db.get(OrgObImage, org_ob_id)
    if existing:
        existing.content_type, existing.data = image.content_type, data
    else:
        db.add(OrgObImage(org_ob_id=org_ob_id, content_type=image.content_type, data=data))
    org_ob.image_path = f"/api/org-obs/{org_ob_id}/image?v={int(time.time())}"
    await db.commit()
    await db.refresh(org_ob)
    return {"org_ob": _org_ob_dict(org_ob, include_children=True)}


@router.delete("/{org_ob_id}")
async def delete_org_ob(org_ob_id: int, db: AsyncSession = Depends(get_db)):
    org_ob = await _get_org_ob(org_ob_id, db)
    if org_ob.image_path:
        try:
            Path(f"uploads/{org_ob.image_path}").unlink(missing_ok=True)
        except Exception:
            pass
    await db.delete(org_ob)
    await db.commit()
    return {"message": "OrgOb deleted"}
