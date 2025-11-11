from flask import Flask, request, jsonify, render_template, send_from_directory, redirect, url_for
import uuid, os, subprocess, pathlib, json, threading, math, tempfile, hashlib

app = Flask(__name__)
UPLOAD = pathlib.Path("media")
UPLOAD.mkdir(exist_ok=True)

RESOLUTIONS = {
    "4k":  ("3840x2160", "8000k"),
    "2k":  ("2560x1440", "5000k"),
    "1080":("1920x1080", "3000k"),
    "720": ("1280x720", "2000k"),
    "480": ("854x480",  "1000k"),
    "360": ("640x360",  "500k")
}

def transcode(job_id: str, seg_len: int, title: str):
    src = UPLOAD/job_id/"original.mp4"
    out = UPLOAD/job_id
    manifest = {res:[] for res in RESOLUTIONS}

    print(f"[transcode] job={job_id} started (seglen={seg_len}, src={src})")

    # duration
    dur = float(subprocess.check_output(
        ["ffprobe","-v","error","-show_entries","format=duration","-of","csv=p=0",str(src)]
    ).strip())

    # poster (first frame)
    try:
        subprocess.run([
            "ffmpeg","-i",str(src),"-vframes","1","-vf","scale=320:-1",
            str(out/"poster.jpg")
        ], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except subprocess.CalledProcessError as e:
        print(f"[transcode][{job_id}] poster extraction failed: {e}")

    # meta
    meta = {"duration":round(dur,2), "title":title or "Untitled", "seglen": seg_len}
    (out/"meta.json").write_text(json.dumps(meta))

    for res,(size,bitrate) in RESOLUTIONS.items():
        rd = out/res; rd.mkdir(exist_ok=True)
        print(f"[transcode][{job_id}] transcoding resolution={res} size={size} bitrate={bitrate}")
        # produce segments with reset timestamps, generated PTS and audio track
        try:
            subprocess.run([
                "ffmpeg","-i",str(src),"-vf","scale="+size,
                "-c:v","libx264","-preset","fast","-b:v",bitrate,
                "-c:a","aac","-b:a","128k","-ac","2",
                "-fflags","+genpts",
                "-avoid_negative_ts","make_zero",
                "-reset_timestamps","1",
                "-movflags","frag_keyframe+empty_moov+default_base_moof",
                "-g",str(int(seg_len*30)),"-sc_threshold","0",
                "-f","segment","-segment_time",str(seg_len),
                "-segment_start_number","0",str(rd/"seg%03d.mp4")
            ], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        except subprocess.CalledProcessError as e:
            print(f"[transcode][{job_id}] ffmpeg failed for res={res}: returncode={e.returncode}")
            print(e.stderr.decode('utf-8', errors='ignore') if e.stderr else '')
        manifest[res] = sorted(f.name for f in rd.iterdir() if f.suffix==".mp4")
        print(f"[transcode][{job_id}] resolution={res} produced {len(manifest[res])} segments")

    (out/"index.json").write_text(json.dumps(manifest))
    print(f"[transcode] job={job_id} index.json written; manifest sizes: {{res: len(arr) for res,arr in manifest.items()}}")

@app.route("/")
def home():
    return render_template("upload.html")

@app.route("/upload", methods=["POST"])
def upload():
    f = request.files["file"]
    seg_len = int(request.form.get("seglen",2))
    title   = request.form.get("title","Untitled")
    # Save upload into a temporary file and compute its sha1 to detect duplicates
    tmp_dir = UPLOAD / "_tmp"
    tmp_dir.mkdir(exist_ok=True)
    # write stream to a temp file while computing hash
    h = hashlib.sha1()
    with tempfile.NamedTemporaryFile(delete=False, dir=str(tmp_dir), prefix="up_") as tf:
        tmp_path = pathlib.Path(tf.name)
        # read in chunks
        chunk = f.stream.read(8192)
        while chunk:
            tf.write(chunk)
            h.update(chunk)
            chunk = f.stream.read(8192)

    uploaded_hash = h.hexdigest()

    # check existing uploads for identical file (by sha1)
    for d in UPLOAD.iterdir():
        if not d.is_dir() or d.name == "_tmp":
            continue
        existing = d / "original.mp4"
        if existing.exists():
            # compute hash of existing file
            eh = hashlib.sha1()
            with open(existing, 'rb') as ef:
                ch = ef.read(8192)
                while ch:
                    eh.update(ch)
                    ch = ef.read(8192)
            if eh.hexdigest() == uploaded_hash:
                # duplicate found — remove temp and inform client
                try:
                    tmp_path.unlink()
                except Exception:
                    pass
                return jsonify({"error": "exists", "job": d.name, "message": f"An identical video already exists (job id: {d.name}). Redirecting to the existing job."}), 409

    # not a duplicate — move into a new job folder and start transcode
    job     = str(uuid.uuid4())
    path    = UPLOAD/job; path.mkdir()
    dest = path / "original.mp4"
    os.replace(str(tmp_path), str(dest))
    # Write a quick meta.json immediately so clients can poll for metadata
    # (ffprobe may also be run later by the transcode thread; this is a fast best-effort)
    try:
        dur = float(subprocess.check_output(
            ["ffprobe","-v","error","-show_entries","format=duration","-of","csv=p=0", str(dest)]
        ).strip())
    except Exception:
        dur = 0.0
    quick_meta = {"duration": round(dur, 2), "title": title or "Untitled", "seglen": seg_len}
    (path / "meta.json").write_text(json.dumps(quick_meta))
    threading.Thread(target=transcode, args=(job,seg_len,title)).start()
    return jsonify({"job":job})

@app.route("/jobs")               # list all videos for playlist
def jobs():
    lst=[]
    for d in UPLOAD.iterdir():
        if d.is_dir() and (d/"meta.json").exists():
            meta=json.loads((d/"meta.json").read_text())
            meta["id"]=d.name
            lst.append(meta)
    return jsonify(lst)

@app.route("/job/<job_id>/meta.json")
def meta(job_id):
    return send_from_directory(UPLOAD/job_id, "meta.json")


@app.route('/ping')
def ping():
    """Simple health endpoint to verify connectivity from other devices."""
    return jsonify({"status": "ok"})


@app.route("/job/<job_id>/poster.jpg")
def poster(job_id):
    """Serve the poster image generated during transcoding."""
    return send_from_directory(UPLOAD/job_id, "poster.jpg")

@app.route("/job/<job_id>/index.json")
def manifest(job_id):
    p = UPLOAD/job_id/"index.json"
    # Always return a fresh JSON payload (avoid send_from_directory which may return 304)
    if p.exists():
        try:
            data = json.loads(p.read_text())
        except Exception:
            data = {}
        resp = jsonify(data)
        # tell clients not to cache this response so polling receives the latest manifest
        resp.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
        resp.headers['Pragma'] = 'no-cache'
        resp.headers['Expires'] = '0'
        return resp
    # If index.json is not yet present (transcoding not finished or failed),
    # build a best-effort manifest by listing segment files per resolution.
    rd = UPLOAD/job_id
    manifest = {}
    for res in RESOLUTIONS:
        d = rd/res
        if d.exists() and d.is_dir():
            manifest[res] = sorted(f.name for f in d.iterdir() if f.suffix == ".mp4")
        else:
            manifest[res] = []
    resp = jsonify(manifest)
    resp.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
    resp.headers['Pragma'] = 'no-cache'
    resp.headers['Expires'] = '0'
    return resp

@app.route("/job/<job_id>/<res>/<path:filename>")
def segment(job_id,res,filename):
    return send_from_directory(UPLOAD/job_id/res, filename)

@app.route("/watch")
def watch():
    return render_template("watch.html")

if __name__=="__main__":
    # Bind to all interfaces so other devices on the local network can connect.
    # Print a helpful URL with the machine's local IP.
    import socket

    def get_local_ip():
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            # doesn't need to be reachable — used to determine the preferred outbound IP
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
        except Exception:
            ip = "127.0.0.1"
        finally:
            s.close()
        return ip

    local_ip = get_local_ip()
    # allow overriding the port via environment variable (use 8080 by default)
    port = int(os.environ.get("PORT", "8080"))
    print("* Development server listening on all interfaces (0.0.0.0)")
    print(f"* Open on this machine: http://127.0.0.1:{port}")
    print(f"* From other devices on your network: http://{local_ip}:{port}")
    print(f"* If you cannot connect from your phone, ensure Windows Firewall allows port {port} and both devices are on the same Wi-Fi/hotspot.")
    app.run(host="0.0.0.0", port=port, debug=True)