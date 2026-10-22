"""Read chapter-global regions from legacy images or normalized storage strips.

Dataset/parity tools pass a read-only COPY of app.db and the storage root. No
source files are rewritten. Storage cuts do not become annotation boundaries.
"""
import math
from collections import OrderedDict
from pathlib import Path

from PIL import Image

MAX_RGB_BYTES = 64 * 1024 * 1024


def pixel(value):
    if not math.isfinite(value):
        raise ValueError("non-finite image coordinate")
    return math.floor(value + 0.5)


class ChapterImage:
    def __init__(self, db, storage, chapter_id):
        self.storage = Path(storage)
        columns = {r[1] for r in db.execute("PRAGMA table_info(chapters)")}
        fields = "raw_image_asset_id"
        if "raw_image_revision" in columns:
            fields += ",raw_image_width,raw_image_height,raw_image_revision"
        row = db.execute(f"SELECT {fields} FROM chapters WHERE id=?", (chapter_id,)).fetchone()
        if row is None:
            raise ValueError(f"chapter {chapter_id} does not exist")
        self.cache = OrderedDict()
        self.cache_bytes = 0
        self.legacy = None
        if len(row) > 1 and row[3]:
            self.width, self.height, self.revision = row[1:]
            rows = db.execute(
                "SELECT s.strip_index,a.rel_path,s.width,s.height,s.offset_y FROM chapter_image_strips s "
                "LEFT JOIN assets a ON a.id=s.asset_id WHERE s.chapter_id=? ORDER BY s.strip_index",
                (chapter_id,),
            ).fetchall()
            cursor = 0
            self.parts = []
            for position, (index, rel, w, h, y) in enumerate(rows):
                if index != position or not rel or w != self.width or h <= 0 or h > 8000 or y != cursor:
                    raise ValueError(f"chapter {chapter_id} has invalid strip geometry")
                cursor += h
                self.parts.append((rel, w, h, y))
            if not self.parts or cursor != self.height:
                raise ValueError(f"chapter {chapter_id} has incomplete image strips")
        else:
            asset = db.execute("SELECT rel_path FROM assets WHERE id=?", (row[0],)).fetchone()
            if asset is None:
                raise ValueError(f"chapter {chapter_id} has no raw image")
            self.legacy = Image.open(self.storage / asset[0])
            self.width, self.height = self.legacy.size
            self.revision = row[0]
            self.parts = []
        self.size = (self.width, self.height)

    def _part(self, index):
        if index in self.cache:
            self.cache.move_to_end(index)
            return self.cache[index]
        rel, w, h, _ = self.parts[index]
        size = w * h * 3
        if size > MAX_RGB_BYTES:
            raise ValueError("decoded image strip exceeds 64 MiB")
        with Image.open(self.storage / rel) as src:
            if src.size != (w, h):
                raise ValueError(f"strip {rel} dimensions changed")
            img = src.convert("RGB")
        while self.cache and self.cache_bytes + size > MAX_RGB_BYTES:
            _, old = self.cache.popitem(last=False)
            self.cache_bytes -= old.width * old.height * 3
            old.close()
        self.cache[index] = img
        self.cache_bytes += size
        return img

    def read_region(self, box):
        left, top, right, bottom = map(pixel, box)
        left, top = max(0, left), max(0, top)
        right, bottom = min(self.width, right), min(self.height, bottom)
        if right <= left or bottom <= top:
            raise ValueError("empty chapter region")
        if (right - left) * (bottom - top) * 3 > MAX_RGB_BYTES:
            raise ValueError("requested chapter crop exceeds 64 MiB; use a smaller region")
        if self.legacy is not None:
            return self.legacy.crop((left, top, right, bottom)).convert("RGB")
        out = Image.new("RGB", (right - left, bottom - top))
        copied = 0
        for index, (_, _, height, y) in enumerate(self.parts):
            start, end = max(top, y), min(bottom, y + height)
            if end <= start:
                continue
            part = self._part(index)
            region = part.crop((left, start - y, right, end - y))
            out.paste(region, (0, start - top))
            region.close()
            copied += end - start
        if copied != bottom - top:
            out.close()
            raise ValueError("incomplete chapter region")
        return out

    def close(self):
        if self.legacy is not None:
            self.legacy.close()
        for img in self.cache.values():
            img.close()
        self.cache.clear()
        self.cache_bytes = 0

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()
