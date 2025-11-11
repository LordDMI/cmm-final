const uploadBtn = document.getElementById('uploadBtn');
const uploadProgress = document.getElementById('uploadProgress');
const segProgress = document.getElementById('segProgress');
const segLabel = document.getElementById('segLabel');
const log = document.getElementById('log');

// make the file-label keyboard-accessible: Enter/Space opens the file picker
const _fileInput = document.getElementById('inp');
const _fileLabel = document.querySelector('.custom-file-upload');
if (_fileLabel && _fileInput) {
    _fileLabel.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            _fileInput.click();
        }
    });
}

// show selected file name in the label
function _truncateName(name, max = 48) {
    if (!name) return '';
    if (name.length <= max) return name;
    const extIdx = name.lastIndexOf('.');
    const ext = extIdx > 0 ? name.slice(extIdx) : '';
    const core = name.slice(0, max - ext.length - 3);
    return core + '...' + ext;
}
if (_fileInput && _fileLabel) {
    _fileInput.addEventListener('change', (e) => {
        const f = e.target.files && e.target.files[0];
        if (f && f.name) {
            _fileLabel.textContent = _truncateName(f.name);
        } else {
            _fileLabel.textContent = 'Upload file';
        }
    });
}

// check for an in-progress segmentation job saved in localStorage
const existingJob = localStorage.getItem('seg_job');
if (existingJob) {
    // verify the job actually exists on the server before resuming polling.
    // If the job was removed or never existed, clear the localStorage marker so
    // the phone doesn't poll a non-existent job id forever (404 spam).
    (async() => {
        try {
            const r = await fetch('/job/' + existingJob + '/meta.json', { cache: 'no-store' });
            if (r.ok) {
                // resume polling so user returning to page sees spinner and cannot upload
                startSegPolling(existingJob);
            } else {
                // stale job id — clear and allow user to upload again
                localStorage.removeItem('seg_job');
                localStorage.removeItem('seg_status');
                console.warn('cleared stale seg_job:', existingJob);
            }
        } catch (e) {
            // network errors: keep the stored job around (maybe transient). We'll
            // attempt to resume polling when the user interacts or reloads.
            console.warn('network error while checking seg_job:', e);
        }
    })();
}

uploadBtn.addEventListener('click', () => go());

function setBar(el, pct) {
    const b = el.querySelector('.bar');
    if (b) b.style.width = pct + '%';
}

function showSegSpinner() {
    // replace progress bar with a spinner indicator
    // set a class so CSS can expand the progress container to show the spinner
    segProgress.classList.add('with-spinner');
    // ensure visible
    segProgress.style.display = '';
    // keep a small visual progress bar (bar exists) and show spinner above it so
    // numeric progress can still be updated by setBar()
    segProgress.innerHTML = '<div class="spinner" aria-hidden="true"></div><div class="bar"></div>';
    segLabel.textContent = 'segmenting — please wait';
}

function hideSegSpinner() {
    // restore original progress structure
    segProgress.innerHTML = '<div class="bar"></div>';
    segProgress.classList.remove('with-spinner');
    segProgress.style.display = 'none';
    segLabel.textContent = '';
}

function setUploadControlsDisabled(disabled) {
    const inp = document.getElementById('inp');
    const label = document.querySelector('.custom-file-upload');
    if (inp) inp.disabled = !!disabled;
    if (uploadBtn) uploadBtn.disabled = !!disabled;
    if (label) {
        if (disabled) label.classList.add('disabled');
        else label.classList.remove('disabled');
    }
    // disable nav buttons (Upload / Watch) while segmenting
    const navs = document.querySelectorAll('.nav-btn');
    navs.forEach(n => {
        if (disabled) {
            n.classList.add('disabled');
            n.setAttribute('aria-disabled', 'true');
        } else {
            n.classList.remove('disabled');
            n.removeAttribute('aria-disabled');
        }
    });
}

async function go() {
    const f = document.getElementById('inp').files[0];
    if (!f) return alert('choose file');
    uploadBtn.disabled = true;
    const fd = new FormData();
    fd.append('file', f);
    fd.append('title', document.getElementById('title').value || 'Untitled');
    fd.append('seglen', document.getElementById('seglen').value);

    log.textContent = 'starting upload...';

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/upload');

    xhr.upload.onprogress = function(e) {
        if (e.lengthComputable) {
            const pct = Math.round(e.loaded / e.total * 100);
            uploadProgress.style.display = 'block';
            setBar(uploadProgress, pct);
            log.textContent = `uploading… ${pct}%`;
        }
    };

    xhr.onload = function() {
        if (xhr.status === 200) {
            try {
                const j = JSON.parse(xhr.responseText);
                log.textContent = 'uploaded — job ' + j.job + ' — waiting for transcoding';
                // start polling segmentation progress using existing endpoints (no server changes)
                startSegPolling(j.job);
            } catch (e) {
                log.textContent = 'upload completed but invalid response';
                uploadBtn.disabled = false;
            }
        } else {
            // try to show server-provided message (for duplicate detection or other errors)
            try {
                const err = JSON.parse(xhr.responseText);
                if (err && err.message) log.textContent = err.message;
                else log.textContent = 'upload failed: ' + xhr.status;

                // if server indicates the file already exists, redirect to the existing watch page
                if (err && err.error === 'exists' && err.job) {
                    // short delay so the user sees the message
                    setTimeout(() => location.href = '/watch?id=' + err.job, 700);
                    return;
                }
            } catch (e) {
                log.textContent = 'upload failed: ' + xhr.status;
            }
            uploadBtn.disabled = false;
        }
    };

    xhr.onerror = function() {
        log.textContent = 'upload error';
        uploadBtn.disabled = false;
    };
    xhr.send(fd);
}

async function startSegPolling(job) {
    // mark job in localStorage so returning users can't upload again
    localStorage.setItem('seg_job', job);
    localStorage.setItem('seg_status', 'running');

    // reveal segmentation spinner and disable upload controls
    setUploadControlsDisabled(true);
    showSegSpinner();

    // wait for meta.json (transcode starting). Add a short attempt limit so
    // we don't poll forever if the job id is invalid or was removed.
    let meta = null;
    let attempts = 0;
    const maxAttempts = 12; // ~12 seconds of retries
    while (!meta && attempts < maxAttempts) {
        try {
            const r = await fetch('/job/' + job + '/meta.json', { cache: 'no-store' });
            if (r.ok) meta = await r.json();
            else if (r.status === 404) {
                // job genuinely missing — abort polling and clear saved state
                segLabel.textContent = 'segmentation job not found; you may retry upload.';
                hideSegSpinner();
                setUploadControlsDisabled(false);
                localStorage.removeItem('seg_job');
                localStorage.removeItem('seg_status');
                return;
            }
        } catch (e) {
            // ignore transient network errors
        }
        if (!meta) {
            attempts++;
            await new Promise(r => setTimeout(r, 1000));
        }
    }
    if (!meta) {
        // timed out waiting for meta.json — give up and let the user retry
        segLabel.textContent = 'could not reach server for job metadata; try again.';
        hideSegSpinner();
        setUploadControlsDisabled(false);
        localStorage.removeItem('seg_job');
        localStorage.removeItem('seg_status');
        return;
    }

    const expected = Math.max(1, Math.ceil((meta.duration || 0) / (meta.seglen || 2)));
    segLabel.textContent = `transcoding — 0 / ${expected} segments`;

    const resKey = '720'; // pick a resolution to measure progress (server produces these)

    const iv = setInterval(async() => {
        try {
            const r = await fetch('/job/' + job + '/index.json');
            if (!r.ok) return;
            const m = await r.json();
            const arr = (m && m[resKey]) ? m[resKey] : [];
            const count = arr.length;
            const pct = Math.min(100, Math.round(count / expected * 100));
            // if still showing spinner, update label only; else update bar
            const bar = segProgress.querySelector('.bar');
            if (bar) setBar(segProgress, pct);
            segLabel.textContent = `transcoding — ${count} / ${expected} segments (${pct}%)`;
            // when complete, clear state and redirect to watch
            if (count >= expected) {
                clearInterval(iv);
                // clear local progress marker
                localStorage.removeItem('seg_job');
                localStorage.removeItem('seg_status');
                segLabel.textContent = 'transcoding complete — redirecting…';
                // restore UI briefly before redirect
                hideSegSpinner();
                setUploadControlsDisabled(false);
                // small delay to let final files settle
                setTimeout(() => location.href = '/watch?id=' + job, 600);
            }
        } catch (e) { /* ignore transient errors */ }
    }, 1500);
}