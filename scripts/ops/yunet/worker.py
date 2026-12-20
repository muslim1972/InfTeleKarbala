"""D248. Read immutable private uploads, report only the face count."""
import logging
from pathlib import Path
import re
import sys
import time

sys.path.insert(0, "/opt/deps")
import cv2 as cv
import numpy as np
import psycopg

ROOT = Path("/images")
BEAT = Path("/tmp/ready")
cv.setNumThreads(1)
cv.ocl.setUseOpenCL(False)
detector = cv.FaceDetectorYN.create("/opt/yunet.onnx", "", (256, 256), 0.8)


def count_faces(data):
    if not 0 < len(data) <= 524288:
        return -1
    img = cv.imdecode(np.frombuffer(data, np.uint8), cv.IMREAD_COLOR)
    if img is None:
        return -1
    h, w = img.shape[:2]
    scale = 256 / max(w, h)
    x, y = round(w * scale), round(h * scale)
    if min(x, y) < 1:
        return -1
    frame = np.zeros((256, 256, 3), np.uint8)
    frame[:y, :x] = cv.resize(img, (x, y))
    faces = detector.detect(frame)[1]
    return 0 if faces is None else len(faces)


def check(name, version):
    if not re.fullmatch(r"snapshot_[0-9]+_[a-z0-9]+[.](jpg|webp|png)", name):
        return -1
    if not re.fullmatch("[a-f0-9-]{36}", version):
        return -1
    path = ROOT / name / version
    if path.parent.is_symlink() or path.is_symlink():
        return -1
    for delay in (0, 0.025, 0.075):
        if delay:
            time.sleep(delay)
        try:
            with path.open("rb") as stream:
                return count_faces(stream.read(524289))
        except OSError:
            continue
        except cv.error:
            return -1
    return -1


def run():
    with psycopg.connect(host="supabase-db", dbname="postgres", user="itpc_yunet",
                         passfile="/opt/pgpass", connect_timeout=3, autocommit=True,
                         application_name="yunet-d248", tcp_user_timeout=5000,
                         keepalives_idle=10, keepalives_interval=3, keepalives_count=2) as db:
        db.execute("LISTEN d248_upload")
        while True:
            rows = db.execute("""
                SELECT object_id, object_key, version FROM attendance_private.face_jobs
                 WHERE faces IS NULL AND queued_at > now() - interval '4 minutes'
                 ORDER BY queued_at LIMIT 16
            """).fetchall()
            BEAT.touch()
            if not rows:
                for _ in db.notifies(timeout=2, stop_after=1):
                    break
                continue
            for oid, name, version in rows:
                faces = check(name, version)
                db.execute("""
                    UPDATE attendance_private.face_jobs SET faces=%s
                    WHERE object_id=%s AND version=%s AND faces IS NULL
                """, (faces, oid, version))


if __name__ == "__main__":
    if count_faces(cv.imencode(".png", np.zeros((225, 300, 3), np.uint8))[1]) != 0:
        raise RuntimeError("YuNet warm-up failed")
    while True:
        try:
            run()
        except (OSError, psycopg.Error) as error:
            BEAT.unlink(missing_ok=True)
            logging.warning("Retrying worker connection: %s", type(error).__name__)
            time.sleep(2)
