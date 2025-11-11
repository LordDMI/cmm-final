const uploadBtn = document.getElementById('uploadBtn');
const uploadProgress = document.getElementById('uploadProgress');
const segProgress = document.getElementById('segProgress');
const segLabel = document.getElementById('segLabel');
const log = document.getElementById('log');

// check for an in-progress segmentation job saved in localStorage
const existingJob = localStorage.getItem('seg_job');
if (existingJob) {
    // resume polling so user returning to page sees spinner and cannot upload
    startSegPolling(existingJob);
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

    // wait for meta.json (transcode starting)
    let meta = null;
    while (!meta) {
        try {
            const r = await fetch('/job/' + job + '/meta.json');
            if (r.ok) meta = await r.json();
        } catch (e) {}
        if (!meta) await new Promise(r => setTimeout(r, 1000));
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