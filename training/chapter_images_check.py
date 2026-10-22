"""Offline fixture: storage seams must not change Python training crop pixels."""
import sqlite3
import tempfile
from pathlib import Path

from PIL import Image

from chapter_images import ChapterImage


def main():
    with tempfile.TemporaryDirectory(prefix="chapter-image-check-") as temp:
        root = Path(temp)
        db = sqlite3.connect(":memory:")
        db.executescript("""
            CREATE TABLE chapters(id INTEGER,raw_image_asset_id TEXT,raw_image_width INTEGER,
              raw_image_height INTEGER,raw_image_revision TEXT);
            CREATE TABLE assets(id TEXT,rel_path TEXT);
            CREATE TABLE chapter_image_strips(chapter_id INTEGER,asset_id TEXT,width INTEGER,
              height INTEGER,offset_y INTEGER,strip_index INTEGER);
            INSERT INTO chapters VALUES(1,'old',NULL,NULL,NULL),(2,NULL,11,12,'new');
            INSERT INTO assets VALUES('old','old.png'),('a','a.png'),('b','b.png');
            INSERT INTO chapter_image_strips VALUES(2,'a',11,5,0,0),(2,'b',11,7,5,1);
        """)
        image = Image.new("RGB", (11, 12))
        image.putdata([(x * 7, y * 13, x + y) for y in range(12) for x in range(11)])
        image.save(root / "old.png")
        image.crop((0, 0, 11, 5)).save(root / "a.png")
        image.crop((0, 5, 11, 12)).save(root / "b.png")
        with ChapterImage(db, root, 1) as legacy, ChapterImage(db, root, 2) as segmented:
            assert legacy.size == segmented.size == image.size
            assert legacy.revision == "old" and segmented.revision == "new"
            for box in [(2, 1, 9, 4), (2, 3, 9, 8), (-3, -2, 5, 8), (0, 0, 11, 12), (0, 5, 11, 12)]:
                with legacy.read_region(box) as a, segmented.read_region(box) as b:
                    assert a.size == b.size and a.tobytes() == b.tobytes(), box
            try:
                segmented.read_region((0, 12, 11, 14))
                raise AssertionError("empty region was accepted")
            except ValueError:
                pass
        db.execute("UPDATE chapter_image_strips SET offset_y=6 WHERE strip_index=1")
        try:
            ChapterImage(db, root, 2)
            raise AssertionError("gap was accepted")
        except ValueError:
            pass
        db.execute("UPDATE chapter_image_strips SET offset_y=5,strip_index=3 WHERE asset_id='b'")
        try:
            ChapterImage(db, root, 2)
            raise AssertionError("missing strip index was accepted")
        except ValueError:
            pass
        db.execute("UPDATE chapter_image_strips SET strip_index=1 WHERE asset_id='b'")
        db.execute("UPDATE assets SET rel_path='missing.png' WHERE id='b'")
        with ChapterImage(db, root, 2) as missing:
            try:
                missing.read_region((0, 4, 11, 7))
                raise AssertionError("missing file was silently filled")
            except FileNotFoundError:
                pass
        db.execute("INSERT INTO chapters VALUES(3,NULL,800,40000,'large')")
        db.executemany("INSERT INTO chapter_image_strips VALUES(3,'a',800,8000,?,?)",
                       [(i * 8000, i) for i in range(5)])
        with ChapterImage(db, root, 3) as large:
            try:
                large.read_region((0, 0, 800, 40000))
                raise AssertionError("oversized output was allocated")
            except ValueError as error:
                assert "64 MiB" in str(error)
        db.close()
    print("chapter_images_check.py OK")


if __name__ == "__main__":
    main()
