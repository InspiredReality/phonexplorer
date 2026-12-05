from datetime import datetime

from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, JSON, LargeBinary, String, Text
from sqlalchemy.orm import relationship

from app.db import Base
from app.models.tag import reality_tags


class Reality(Base):
    __tablename__ = "realities"

    id          = Column(Integer, primary_key=True)
    name        = Column(String(100), nullable=False)
    description = Column(Text)
    image_path  = Column(String(500), nullable=True)
    width_m     = Column(Float, nullable=True)
    length_m    = Column(Float, nullable=True)
    meta        = Column(JSON, default=dict)
    created_at  = Column(DateTime, default=datetime.utcnow)
    updated_at  = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    org_obs = relationship(
        "app.models.org_ob.OrgOb",
        back_populates="reality",
        cascade="all, delete-orphan",
        lazy="selectin",
    )
    # Fully-qualified path: a second, unrelated Tag class (app.models.sticker.Tag)
    # is also registered on this declarative base, so the bare name "Tag" is ambiguous.
    tags = relationship(
        "app.models.tag.Tag",
        secondary=reality_tags,
        back_populates="realities",
        lazy="selectin",
    )


class RealityImage(Base):
    """Photo bytes for a Reality, kept in the database so they survive redeploys
    (the app's local disk is ephemeral)."""
    __tablename__ = "reality_images"

    reality_id   = Column(Integer, ForeignKey("realities.id", ondelete="CASCADE"), primary_key=True)
    content_type = Column(String(100), nullable=False)
    data         = Column(LargeBinary, nullable=False)
    updated_at   = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
