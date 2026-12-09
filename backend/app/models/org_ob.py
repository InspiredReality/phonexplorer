from datetime import datetime

from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, JSON, LargeBinary, String, Text, UniqueConstraint
from sqlalchemy.orm import backref, relationship

from app.db import Base
from app.models.tag import org_ob_tags


class OrgOb(Base):
    __tablename__ = "org_obs"

    id          = Column(Integer, primary_key=True)
    reality_id  = Column(Integer, ForeignKey("realities.id"), nullable=False, index=True)
    parent_id   = Column(
        Integer,
        ForeignKey("org_obs.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    name        = Column(String(200), nullable=False)
    description = Column(Text)
    image_path  = Column(String(500), nullable=True)
    length_m    = Column(Float, nullable=True)
    width_m     = Column(Float, nullable=True)
    height_m    = Column(Float, nullable=True)
    # 3D-scene display fields (OrgObs page). x/y/z are nullable: unset means "auto-place".
    shape       = Column(String(32), nullable=False, default="sphere", server_default="sphere")
    color       = Column(String(7), nullable=False, default="#4488ff", server_default="#4488ff")
    x           = Column(Float, nullable=True)
    y           = Column(Float, nullable=True)
    z           = Column(Float, nullable=True)
    meta        = Column(JSON, default=dict)
    order_index = Column(Integer, default=0, nullable=False)
    created_at  = Column(DateTime, default=datetime.utcnow)
    updated_at  = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    children = relationship(
        "OrgOb",
        backref=backref("parent", remote_side=[id]),
        order_by="OrgOb.order_index",
        cascade="all, delete-orphan",
        lazy="selectin",
    )
    reality = relationship("Reality", back_populates="org_obs")
    # Fully-qualified path: see the note on Reality.tags about the ambiguous "Tag" name.
    tags = relationship(
        "app.models.tag.Tag",
        secondary=org_ob_tags,
        back_populates="org_obs",
        lazy="selectin",
    )


class OrgObLink(Base):
    """Many-to-many link between two OrgObs (independent of the parent/child hierarchy).
    A pair is stored once with source_id < target_id, so links are undirected."""
    __tablename__ = "org_ob_links"
    __table_args__ = (UniqueConstraint("source_id", "target_id", name="uq_org_ob_links_pair"),)

    id         = Column(Integer, primary_key=True)
    source_id  = Column(Integer, ForeignKey("org_obs.id", ondelete="CASCADE"), nullable=False, index=True)
    target_id  = Column(Integer, ForeignKey("org_obs.id", ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class OrgObImage(Base):
    """Photo bytes for an OrgOb, kept in the database so they survive redeploys
    (the app's local disk is ephemeral)."""
    __tablename__ = "org_ob_images"

    org_ob_id    = Column(Integer, ForeignKey("org_obs.id", ondelete="CASCADE"), primary_key=True)
    content_type = Column(String(100), nullable=False)
    data         = Column(LargeBinary, nullable=False)
    updated_at   = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
