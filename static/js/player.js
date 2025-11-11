const video = document.getElementById('v');
const qualSel = document.getElementById('qual');
const info = document.querySelector('#info b');
const listEl = document.getElementById('list');

let manifest, currentRes = '720',
    segIdx = 0,
    segLen = 2;
let jobs = []; // all videos
let jobId = JOB_ID; // current
let _pendingLoadId = 0; // incrementing id to ignore stale loadedmetadata handlers

/* ---------- playlist ---------- */
async function loadPlaylist() {
    jobs = await fetch("/jobs").then(r => r.json());
    renderList();
    if (!jobId && jobs.length) jobId = jobs[0].id;
    if (jobId) loadVideo(jobId);
}

function renderList() {
    listEl.innerHTML = '';
    jobs.forEach(j => {
        const li = document.createElement('li');
        li.innerHTML = `<img src="/job/${j.id}/poster.jpg">${j.title}<br><small>${j.duration}s</small>`;
        li.onclick = () => loadVideo(j.id);
        if (j.id === jobId) li.classList.add('active');
        listEl.appendChild(li);
    });
}
async function loadVideo(id) {
    jobId = id;
    segIdx = 0;
    // reset any previous state
    video.removeAttribute('src');
    renderList();
    const meta = await fetch(`/job/${id}/meta.json`).then(r => r.json());
    document.title = meta.title;
    manifest = await fetch(`/job/${id}/index.json`).then(r => r.json());
    segLen = meta.seglen || 2;
    initSequentialPlayer();
}
/* ---------- Simple sequential playback (one file at a time) ---------- */
function initSequentialPlayer() {
    segIdx = 0;
    currentRes = currentRes || '720';
    video.removeAttribute('src');
    video.pause();
    // load first segment
    const first = manifest[currentRes] && manifest[currentRes][segIdx];
    if (!first) return;
    // use central loadSegment to avoid races
    loadSegment(segIdx, true, 0);
    // ensure 'ended' listener is present
    try { video.removeEventListener('ended', onSegmentEnded); } catch (e) {}
    video.addEventListener('ended', onSegmentEnded);
}

function onLoadedMeta() {
    // legacy handler kept for compatibility (shouldn't be used with new loader)
    info.textContent = segIdx + 1;
    try { video.currentTime = 0; } catch (e) {}
    try { video.play().catch(() => {}); } catch (e) {}
}

// (progress UI removed) 

function onSegmentEnded() {
    const nextSeg = segIdx + 1;
    if (!manifest[currentRes]) return;
    if (nextSeg < manifest[currentRes].length) {
        // load next segment and auto-play
        loadSegment(nextSeg, true, 0);
        return;
    }

    // we're at the end of the known manifest — poll the server for new segments
    // (use a cache-busting query so phones/browsers don't return 304 cached content)
    const pollInterval = 1500;
    if (window._manifestPoller) return; // already polling
    window._manifestPoller = setInterval(async() => {
        try {
            const r = await fetch(`/job/${jobId}/index.json?_=${Date.now()}`, { cache: 'no-store' });
            if (!r.ok) return;
            const m = await r.json();
            // if the manifest grew, replace and continue
            const oldLen = (manifest[currentRes] || []).length;
            const newArr = (m && m[currentRes]) ? m[currentRes] : [];
            if (newArr.length > oldLen) {
                manifest = m; // update manifest
                clearInterval(window._manifestPoller);
                window._manifestPoller = null;
                // load the next segment that was just produced
                loadSegment(nextSeg, true, 0);
            }
        } catch (e) {
            // ignore transient errors
        }
    }, pollInterval);
}

// centralized segment loader that avoids race conditions
function loadSegment(targetSeg, playAfter = true, offset = 0) {
    if (!manifest[currentRes] || targetSeg < 0 || targetSeg >= manifest[currentRes].length) return;
    const file = manifest[currentRes][targetSeg];
    _pendingLoadId++;
    const myId = _pendingLoadId;

    // set src and start loading
    try { video.pause(); } catch (e) {}
    video.src = `/job/${jobId}/${currentRes}/${file}`;
    try { video.load(); } catch (e) {}

    // once metadata for THIS load arrives, apply the seek/play only if not stale
    const onMeta = function() {
        if (myId !== _pendingLoadId) return; // stale
        // set segIdx to this loaded segment
        segIdx = targetSeg;
        info.textContent = segIdx + 1;
        try {
            if (offset) video.currentTime = Math.max(0, Math.min(offset, video.duration || 0));
            else video.currentTime = 0;
        } catch (e) {}
        if (playAfter) video.play().catch(() => {});
    };
    video.addEventListener('loadedmetadata', onMeta, { once: true });
}
/* ---------- quality ---------- */
qualSel.onchange = () => {
    // Preserve global playback time, then switch quality and resume at that time
    const wasPlaying = !video.paused && !video.ended;
    const currentSeg = segIdx;
    const timeIntoSeg = video.currentTime || 0;
    const globalTime = currentSeg * segLen + timeIntoSeg;
    const newRes = qualSel.value;
    // compute target segment and offset in new resolution
    const targetSeg = Math.floor(globalTime / segLen);
    const offset = globalTime - targetSeg * segLen;
    // perform load via loadSegment to avoid race conditions
    currentRes = newRes;
    loadSegment(targetSeg, wasPlaying, offset);
};
/* ---------- kick-off ---------- */
loadPlaylist();
// no custom progress UI