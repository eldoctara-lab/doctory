/* دكتوري — النسخة الأولى
   سجّل المحاضرة → تفريغ + ملخص + أهم النقاط + كروت + أسئلة.
   كل الحساب بيتم بمفتاح الطالب المجاني من Google AI Studio، ومفيش سيرفر ولا قاعدة بيانات. */

const MODEL = 'gemini-2.5-flash';
const APP_VERSION = '0.1.0';
const LS_SETTINGS = 'doctory.settings.v1';
const LS_LECTURES = 'doctory.lectures.v1';
const IDB_NAME = 'doctory-audio';
const IDB_STORE = 'audio';

/* ---------------- helpers ---------------- */

const $app = document.getElementById('app');
const $toast = document.getElementById('toast');

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const LATIN_RUN = /[A-Za-z][A-Za-z0-9 .()\/\-–]*[A-Za-z0-9)]|[A-Za-z]/g;

// بيعزل المصطلح الإنجليزي جوه النص العربي عشان الاتجاه ما يلخبطش
function rich(text) {
    const s = String(text == null ? '' : text);
    let out = '';
    let last = 0;
    let m;
    LATIN_RUN.lastIndex = 0;
    while ((m = LATIN_RUN.exec(s)) !== null) {
        out += esc(s.slice(last, m.index)) + '<bdi>' + esc(m[0]) + '</bdi>';
        last = m.index + m[0].length;
    }
    out += esc(s.slice(last));
    return out;
}

function fmtClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(ss)}` : `${pad(m)}:${pad(ss)}`;
}

function fmtBytes(b) {
    if (b < 1024 * 1024) return `${Math.round(b / 1024)} ك.ب`;
    return `${(b / (1024 * 1024)).toFixed(1)} م.ب`;
}

function toast(msg, ms = 3200) {
    $toast.textContent = msg;
    $toast.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { $toast.hidden = true; }, ms);
}

function todayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return 'النهارده ' + d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    const y = new Date(now.getTime() - 86400000);
    if (d.toDateString() === y.toDateString()) return 'امبارح';
    return d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' });
}

/* ---------------- storage ---------------- */

const state = {
    settings: { apiKey: '', faculty: '', year: '', autoDeleteAudio: false },
    lectures: [],
    route: { name: 'home', id: null, tab: 'summary' },
    rec: null,
    ui: { cardIndex: 0, flipped: false, answers: {}, busyId: null, updateReady: false },
};

function loadSettings() {
    try {
        const raw = localStorage.getItem(LS_SETTINGS);
        if (raw) state.settings = { ...state.settings, ...JSON.parse(raw) };
    } catch (e) { /* ignore */ }
}

function saveSettings() {
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings)); } catch (e) { toast('مش قادر أحفظ الإعدادات على الجهاز'); }
}

function loadLectures() {
    try {
        const raw = localStorage.getItem(LS_LECTURES);
        state.lectures = raw ? JSON.parse(raw) : [];
    } catch (e) { state.lectures = []; }
    if (!state.lectures.length) state.lectures = [demoLecture()];
    state.lectures.sort((a, b) => b.createdAt - a.createdAt);
}

function saveLectures() {
    try {
        localStorage.setItem(LS_LECTURES, JSON.stringify(state.lectures));
    } catch (e) {
        toast('مساحة المتصفح اتملّت. امسح محاضرة قديمة من حسابي.');
    }
}

function idb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function idbPut(key, blob) {
    const db = await idb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(blob, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}

async function idbGet(key) {
    const db = await idb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const r = tx.objectStore(IDB_STORE).get(key);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => reject(r.error);
    });
}

async function idbDel(key) {
    const db = await idb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}

/* ---------------- demo lecture ---------------- */

function demoLecture() {
    return {
        id: 'demo-1',
        createdAt: Date.now() - 3600 * 1000 * 20,
        title: 'مقدمة في التخدير الموضعي',
        subject: 'Pharmacology 2',
        durationSec: 3480,
        status: 'ready',
        demo: true,
        bytes: 0,
        data: {
            title: 'مقدمة في التخدير الموضعي',
            summary: 'المحاضرة بتشرح الـ local anesthesia: إزاي بيمنع الإحساس في مكان صغير من الجسم من غير ما المريض يفقد الوعي، وإنه بيشتغل على الـ sodium channels في العصب فالإحساس ما بيوصلش للمخ. بعد كده بتقارن بين أنواعه: الـ topical اللي بيشتغل على الـ mucous membranes بس، والـ regional اللي بيتحقن جنب الـ nerve وبيخدّر مساحة أكبر، والفرق بينهم وبين الـ general anesthesia اللي بيغطي الجسم كله والوعي كمان.',
            key_points: [
                { term: 'Local anesthesia', explanation: 'بيمنع الإحساس في مكان صغير من الجسم، والمريض فاضل واعي.' },
                { term: 'Sodium channels', explanation: 'الدوا بيقفلها في العصب، فالإحساس ما بيوصلش للمخ.' },
                { term: 'Topical anesthesia', explanation: 'بيشتغل على الـ mucous membranes بس، ومن غير injection.' },
                { term: 'Regional (block) anesthesia', explanation: 'بيتحقن جنب الـ nerve، وبيخدّر مساحة أكبر من الجسم.' },
                { term: 'General anesthesia', explanation: 'بيغطي الجسم كله والوعي كمان، وده اللي بيفرقه عن الـ local.' },
            ],
            flashcards: [
                { q: 'إيه الفرق بين الـ topical anesthesia والـ regional anesthesia؟', a: 'الـ topical بيشتغل على الـ mucous membranes بس ومن غير حقن، أما الـ regional فبيتحقن جنب الـ nerve وبيخدّر مساحة أكبر.' },
                { q: 'الـ local anesthesia بيأثر على إيه في العصب؟', a: 'بيشتغل على الـ sodium channels، فبيمنع وصول الإحساس للمخ.' },
                { q: 'المريض بيفقد الوعي في الـ local anesthesia؟', a: 'لأ. الوعي فاضل زي ما هو، وده الفرق الأساسي عن الـ general.' },
                { q: 'امتى نستخدم الـ topical بدل الـ injection؟', a: 'لما نحتاج تخدير سطح بسيط زي الـ mucous membranes من غير حقن.' },
            ],
            questions: [
                { q: 'أنهي نوع تخدير بيغطي الجسم كله والوعي كمان؟', options: ['Topical anesthesia', 'Regional anesthesia', 'General anesthesia', 'Local infiltration'], answer_index: 2, why: 'الـ general anesthesia بيغطي الجسم كله وبيغطي الوعي، وده اللي بيفرقه عن الـ local.' },
                { q: 'الـ local anesthesia بيشتغل أساسًا على إيه؟', options: ['Sodium channels', 'Beta receptors', 'Muscarinic receptors', 'Calcium channels'], answer_index: 0, why: 'المحاضرة قالت إنه بيشتغل على الـ sodium channels في العصب.' },
                { q: 'الـ topical anesthesia بيتحقن؟', options: ['أيوه، تحت الجلد', 'لأ، بيشتغل على السطح بس', 'أيوه، في الوريد', 'أيوه، جنب العصب'], answer_index: 1, why: 'الـ topical بيشتغل على الـ mucous membranes من غير injection.' },
            ],
            transcript: '(نسخة تجريبية) ... المحاضرة بتتكلم عن الـ local anesthesia وأنواعه والفرق بينه وبين الـ general ...',
        },
    };
}

/* ---------------- Gemini ---------------- */

const PROMPT = `أنت مساعد مذاكرة لطالب جامعي مصري. هتستقبل تسجيل محاضرة، والمطلوب تحوّله لمادة مذاكرة.

قواعد اللغة (مهمة جدًا):
- الشرح كله بالعامية المصرية البسيطة، زي ما طالب بيشرح لزميله.
- المصطلح العلمي أو الإنجليزي يفضل إنجليزي زي ما هو جوه النص العربي (مثال: الـ local anesthesia بيمنع الإحساس عن طريق الـ sodium channels).
- ممنوع تعرّب المصطلحات، وممنوع تكتب شرح إنجليزي كامل.
- لو المحاضرة نفسها إنجليزي، افهمها واشرحها بنفس القاعدة.

قواعد المحتوى:
- اشتغل على اللي اتقال في التسجيل بس. متضيفش معلومات من بره، ولو حاجة مش مسموعة سيبها.
- أي مادة وأي كلية، متفتكرش إن المحاضرة طب أو صيدلة.
- الأرقام والأسماء اللي مش واضحة في التسجيل، اكتبها وحط جنبها (راجعها).

المخرجات:
- title: عنوان قصير للمحاضرة بالعربي.
- summary: ملخص من 4 لـ 8 سطور بنفس أسلوب الشرح.
- key_points: من 6 لـ 12 نقطة، كل نقطة term (المصطلح الإنجليزي) و explanation (شرح بالمصري).
- flashcards: من 8 لـ 16 كارت، سؤال وجواب، السؤال بالمصري والمصطلح إنجليزي.
- questions: من 6 لـ 12 سؤال اختيار من متعدد، كل سؤال 4 اختيارات، answer_index رقم الاختيار الصح من صفر، و why شرح قصير ليه ده الصح.
- transcript: نص المحاضرة منظم في فقرات، بالمصري اللي اتقال، والمصطلحات إنجليزي.`;

const SCHEMA = {
    type: 'OBJECT',
    properties: {
        title: { type: 'STRING' },
        summary: { type: 'STRING' },
        key_points: {
            type: 'ARRAY',
            items: { type: 'OBJECT', properties: { term: { type: 'STRING' }, explanation: { type: 'STRING' } }, required: ['term', 'explanation'] },
        },
        flashcards: {
            type: 'ARRAY',
            items: { type: 'OBJECT', properties: { q: { type: 'STRING' }, a: { type: 'STRING' } }, required: ['q', 'a'] },
        },
        questions: {
            type: 'ARRAY',
            items: {
                type: 'OBJECT',
                properties: {
                    q: { type: 'STRING' },
                    options: { type: 'ARRAY', items: { type: 'STRING' } },
                    answer_index: { type: 'INTEGER' },
                    why: { type: 'STRING' },
                },
                required: ['q', 'options', 'answer_index', 'why'],
            },
        },
        transcript: { type: 'STRING' },
    },
    required: ['title', 'summary', 'key_points', 'flashcards', 'questions', 'transcript'],
};

function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
        fr.onerror = () => reject(fr.error);
        fr.readAsDataURL(blob);
    });
}

function apiError(status, body) {
    let detail = '';
    try { detail = (JSON.parse(body).error || {}).message || ''; } catch (e) { /* ignore */ }
    if (status === 400 && /API key/i.test(detail)) return 'المفتاح مش صح. راجع المفتاح من Google AI Studio.';
    if (status === 400) return 'الطلب اترفض: ' + (detail || 'جرّب تاني.');
    if (status === 403) return 'المفتاح مش مفعّل على Gemini API. افتح Google AI Studio وفعّل المفتاح.';
    if (status === 413) return 'التسجيل كبير على الرفعة الواحدة. سجّل المحاضرة على أجزاء أقصر.';
    if (status === 429) return 'وصلت لحد الاستخدام المجاني دلوقتي. استنى دقيقة وجرّب تاني.';
    if (status >= 500) return 'سيرفر Gemini مش متاح دلوقتي. جرّب بعد شوية.';
    return 'حصل خطأ (' + status + '). ' + (detail || '');
}

async function analyzeAudio(blob, key) {
    const data = await blobToBase64(blob);
    const mime = blob.type || 'audio/webm';
    const body = {
        contents: [{ role: 'user', parts: [{ text: PROMPT }, { inline_data: { mime_type: mime, data } }] }],
        generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 8192,
            responseMimeType: 'application/json',
            responseSchema: SCHEMA,
            thinkingConfig: { thinkingBudget: 0 },
        },
    };
    const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${encodeURIComponent(key)}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    );
    if (!res.ok) {
        const text = await res.text();
        throw new Error(apiError(res.status, text));
    }
    const json = await res.json();
    const cand = (json.candidates || [])[0] || {};
    const parts = ((cand.content || {}).parts) || [];
    const raw = parts.map((p) => p.text || '').join('');
    if (!raw) throw new Error('Gemini رجّع رد فاضي. جرّب تاني.');
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { throw new Error('الرد مش مفهوم. جرّب تاني.'); }
    return parsed;
}

/* ---------------- recording ---------------- */

function pickMime() {
    const cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    for (const m of cands) {
        if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
    }
    return '';
}

async function startRecording() {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        const mime = pickMime();
        const rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 24000 } : { audioBitsPerSecond: 24000 });
        const chunks = [];
        rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onstop = async () => {
            stream.getTracks().forEach((t) => t.stop());
            stopMeter();
            const type = (rec.mimeType || mime || 'audio/webm').split(';')[0];
            const blob = new Blob(chunks, { type });
            const secs = Math.round((Date.now() - state.rec.startedAt) / 1000);
            state.rec = null;
            if (!blob.size) { toast('التسجيل فاضي. جرّب تاني.'); render(); return; }
            const id = uid();
            await idbPut(id, blob).catch(() => {});
            const lecture = {
                id,
                createdAt: Date.now(),
                title: 'محاضرة ' + todayLabel(Date.now()),
                subject: state.settings.faculty ? state.settings.faculty : '',
                durationSec: secs,
                status: 'new',
                bytes: blob.size,
                data: null,
                error: '',
            };
            state.lectures.unshift(lecture);
            saveLectures();
            state.route = { name: 'lecture', id, tab: 'summary' };
            location.hash = '#/lecture/' + id;
            render();
            processLecture(id);
        };
        state.rec = { rec, stream, startedAt: Date.now(), paused: false };
        rec.start(1000);
        startMeter(stream);
        state.route = { name: 'record', id: null, tab: 'summary' };
        render();
    } catch (err) {
        const msg = String(err && err.name);
        if (msg === 'NotAllowedError' || msg === 'SecurityError') {
            toast('الميكروفون مقفول. افتح صلاحية الميكروفون للموقع، أو ارفع ملف صوت من المكتبة.');
        } else if (msg === 'NotFoundError') {
            toast('مفيش ميكروفون. ارفع ملف صوت بدل التسجيل.');
        } else {
            toast('مش قادر أبدأ التسجيل. ارفع ملف صوت بدل كده.');
        }
    }
}

let meter = null;
function startMeter(stream) {
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const src = ctx.createMediaStreamSource(stream);
        const an = ctx.createAnalyser();
        an.fftSize = 256;
        src.connect(an);
        const buf = new Uint8Array(an.frequencyBinCount);
        meter = { ctx, an, buf, raf: 0 };
        const tick = () => {
            if (!meter) return;
            an.getByteFrequencyData(buf);
            const bars = document.querySelectorAll('.wave i');
            bars.forEach((b, i) => {
                const v = buf[Math.floor(i * buf.length / bars.length)] || 0;
                b.style.height = Math.max(4, Math.round(v / 255 * 38)) + 'px';
            });
            meter.raf = requestAnimationFrame(tick);
        };
        tick();
    } catch (e) { /* meter is optional */ }
}

function stopMeter() {
    if (!meter) return;
    cancelAnimationFrame(meter.raf);
    try { meter.ctx.close(); } catch (e) { /* ignore */ }
    meter = null;
}

async function processLecture(id) {
    const lec = state.lectures.find((l) => l.id === id);
    if (!lec) return;
    if (!state.settings.apiKey) {
        lec.status = 'needs-key';
        saveLectures();
        render();
        return;
    }
    lec.status = 'processing';
    lec.error = '';
    saveLectures();
    render();
    try {
        const blob = await idbGet(id);
        if (!blob) throw new Error('ملف التسجيل مش موجود على الجهاز.');
        const data = await analyzeAudio(blob, state.settings.apiKey);
        lec.data = data;
        lec.title = data.title || lec.title;
        lec.status = 'ready';
        if (state.settings.autoDeleteAudio) await idbDel(id);
        saveLectures();
        render();
        toast('المحاضرة جاهزة');
    } catch (err) {
        lec.status = 'error';
        lec.error = (err && err.message) || 'حصل خطأ.';
        saveLectures();
        render();
    }
}

async function processFile(file) {
    if (!file) return;
    const id = uid();
    await idbPut(id, file).catch(() => {});
    const lecture = {
        id,
        createdAt: Date.now(),
        title: file.name.replace(/\.[^.]+$/, '') || 'محاضرة من ملف',
        subject: state.settings.faculty || '',
        durationSec: 0,
        status: 'new',
        bytes: file.size,
        data: null,
        error: '',
    };
    state.lectures.unshift(lecture);
    saveLectures();
    state.route = { name: 'lecture', id, tab: 'summary' };
    location.hash = '#/lecture/' + id;
    render();
    processLecture(id);
}

/* ---------------- views ---------------- */

const ICONS = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11.2 12 4l8 7.2V20h-5.6v-5.4h-4.8V20H4z"/></svg>',
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.6" r="3.1"/><path d="M5.6 19.4c1.3-3.3 3.6-4.9 6.4-4.9s5.1 1.6 6.4 4.9"/></svg>',
};

function topbar(title, backTo) {
    const back = backTo
        ? `<button class="ghost-btn" data-action="nav" data-to="${backTo}">‹ رجوع</button>`
        : `<div class="brand"><span class="mark">د</span>دكتوري</div>`;
    return `<div class="topbar">${back}<span class="small muted">${esc(title || '')}</span></div>`;
}

function bottomNav(active) {
    return `<nav class="bottom-nav">
        <button class="${active === 'home' ? 'active' : ''}" data-action="nav" data-to="home">${ICONS.home}<span>النهارده</span></button>
        <button class="${active === 'settings' ? 'active' : ''}" data-action="nav" data-to="settings">${ICONS.user}<span>حسابي</span></button>
    </nav>`;
}

function updateBanner() {
    if (!state.ui.updateReady) return '';
    return `<div class="update-bar"><span>في تحديث جديد جاهز</span><button class="btn small" data-action="apply-update">حدّث</button></div>`;
}

function statusPill(lec) {
    if (lec.demo) return '<span class="pill grey">نسخة تجريبية</span>';
    if (lec.status === 'ready') return '<span class="pill">جاهزة</span>';
    if (lec.status === 'processing') return '<span class="pill amber">بيتفّرغ…</span>';
    if (lec.status === 'needs-key') return '<span class="pill amber">محتاجة مفتاح</span>';
    if (lec.status === 'error') return '<span class="pill red">في مشكلة</span>';
    return '<span class="pill grey">لسه</span>';
}

function viewHome() {
    const recent = state.lectures.filter((l) => l.status === 'ready').slice(0, 4);
    const list = recent.map((l) => `
        <button class="card lecture-item" data-action="open" data-id="${l.id}">
            <span class="col">
                <span class="name">${rich(l.title)}</span>
                <span class="small muted">${rich(l.subject || 'محاضرة')} · ${l.durationSec ? fmtClock(l.durationSec) : todayLabel(l.createdAt)}</span>
            </span>
            ${statusPill(l)}
        </button>`).join('');

    return `
    ${topbar('')}
    <div class="screen">
        ${updateBanner()}
        <h1 class="title">إزاي المذاكرة النهارده؟</h1>
        <p class="sub">سجّل المحاضرة، وارجع تلاقي ملخص وأهم نقاط وكروت وأسئلة.</p>

        <button class="record-card" data-action="record">
            <span class="col">
                <strong>سجّل محاضرة</strong>
                <span>الشاشة ممكن تتقفل والتسجيل شغال</span>
            </span>
            <span class="mic"><i></i></span>
        </button>

        <label class="card row" style="cursor:pointer">
            <span class="col">
                <span class="bold" style="font-size:13.5px">أو ارفع ملف صوت</span>
                <span class="small muted">من مسجّل الصوت في الموبايل</span>
            </span>
            <span class="btn small ghost">اختار ملف</span>
            <input type="file" accept="audio/*" data-action="pick-file" style="display:none" />
        </label>

        ${state.settings.apiKey ? '' : `
        <div class="card sand">
            <div class="row">
                <div class="col">
                    <span class="bold" style="font-size:13.5px">اربط مفتاحك المجاني</span>
                    <span class="small muted">من Google AI Studio، في خطوتين، وبلا حد.</span>
                </div>
                <button class="btn small" data-action="nav" data-to="settings">اربط</button>
            </div>
        </div>`}

        <div class="row" style="margin-top:6px">
            <span class="bold" style="font-size:13.5px">آخر محاضراتك</span>
            <span class="small muted">${state.lectures.length} محاضرة</span>
        </div>
        ${list || '<div class="empty">لسه مفيش محاضرات. اضغط «سجّل محاضرة» وابدأ.</div>'}
    </div>
    ${bottomNav('home')}`;
}

function viewRecord() {
    const secs = state.rec ? Math.floor((Date.now() - state.rec.startedAt) / 1000) : 0;
    return `
    ${topbar('تسجيل محاضرة', 'home')}
    <div class="screen">
        <div class="rec-wrap">
            <div class="row" style="gap:8px;align-items:center"><span class="rec-dot"></span><span class="small muted">بيسجّل</span></div>
            <div class="timer" id="timer">${fmtClock(secs)}</div>
            <div class="wave">${Array.from({ length: 28 }).map(() => '<i style="height:4px"></i>').join('')}</div>
            <button class="big-stop" data-action="stop"><i></i></button>
            <p class="small muted" style="text-align:center;margin:0">اضغط المربع لما المحاضرة تخلص.<br>الصوت بيتحفظ على جهازك.</p>
        </div>
    </div>`;
}

function viewLecture(lec) {
    const tab = state.route.tab || 'summary';
    const d = lec.data || {};
    const tabs = [
        ['summary', 'ملخص'],
        ['points', 'أهم النقاط'],
        ['cards', 'كروت'],
        ['questions', 'أسئلة'],
        ['transcript', 'النص'],
    ];

    let body = '';
    if (lec.status === 'needs-key') {
        body = `<div class="card sand">
            <div class="col" style="gap:8px">
                <span class="bold">المحاضرة متسجلة، بس محتاجة مفتاحك</span>
                <span class="small muted">اربط مفتاحك المجاني من Google AI Studio مرة واحدة، وهنفرّغ المحاضرة على طول.</span>
                <button class="btn" data-action="nav" data-to="settings">اربط مفتاحي</button>
            </div>
        </div>`;
    } else if (lec.status === 'processing') {
        body = `<div class="card sand"><div class="row"><span class="bold">بيفرّغ ويحلّل المحاضرة…</span><span class="spinner"></span></div>
            <p class="small muted" style="margin:8px 0 0">ممكن ياخد من دقيقة لـ ٣ دقايق حسب طول المحاضرة.</p>
            <div class="progress" style="margin-top:12px"><i style="width:60%"></i></div></div>`;
    } else if (lec.status === 'error') {
        body = `<div class="card" style="border-color:#F0C9C4;background:var(--red-soft)">
            <div class="col" style="gap:8px">
                <span class="bold" style="color:var(--red)">مشكلة</span>
                <span class="small" style="color:var(--red)">${esc(lec.error || '')}</span>
                <button class="btn" data-action="retry" data-id="${lec.id}">جرّب تاني</button>
            </div>
        </div>`;
    } else if (tab === 'summary') {
        body = `<div class="card sand summary">${rich(d.summary || '')}</div>
            <div class="card row">
                <span class="col"><span class="bold" style="font-size:13px">من المحاضرة دي</span><span class="small muted">جاهزة للمذاكرة</span></span>
                <span class="row" style="gap:8px">
                    <span class="pill">${(d.flashcards || []).length} كارت</span>
                    <span class="pill amber">${(d.questions || []).length} سؤال</span>
                </span>
            </div>`;
    } else if (tab === 'points') {
        body = (d.key_points || []).map((p) => `
            <div class="point">
                <span class="dot"></span>
                <span class="col" style="gap:2px">
                    <span class="term">${rich(p.term)}</span>
                    <span class="exp">${rich(p.explanation)}</span>
                </span>
            </div>`).join('');
    } else if (tab === 'cards') {
        const cards = d.flashcards || [];
        if (!cards.length) body = '<div class="empty">مفيش كروت في المحاضرة دي.</div>';
        else {
            const i = Math.min(state.ui.cardIndex, cards.length - 1);
            const c = cards[i];
            body = `
            <div class="flashcard">
                <div class="counter"><span>${i + 1} من ${cards.length}</span><span>${state.ui.flipped ? 'الإجابة' : 'سؤال'}</span></div>
                <div class="${state.ui.flipped ? 'a' : 'q'}">${rich(state.ui.flipped ? c.a : c.q)}</div>
                <button class="flip" data-action="flip">${state.ui.flipped ? 'ارجع للسؤال' : 'اقلب الكارت وشوف الإجابة'}</button>
            </div>
            <div class="row">
                <button class="btn ghost small" data-action="card-prev" ${i === 0 ? 'disabled' : ''}>السابق</button>
                <button class="btn small" data-action="card-next" ${i === cards.length - 1 ? 'disabled' : ''}>اللي بعده</button>
            </div>`;
        }
    } else if (tab === 'questions') {
        const qs = d.questions || [];
        body = qs.map((q, qi) => {
            const picked = state.ui.answers[qi];
            const answered = picked !== undefined;
            return `<div class="card">
                <div class="bold" style="font-size:14px;line-height:1.8;margin-bottom:10px">${qi + 1}. ${rich(q.q)}</div>
                <div class="col" style="gap:8px">
                    ${(q.options || []).map((opt, oi) => {
                        let cls = 'option';
                        if (answered) {
                            if (oi === q.answer_index) cls += ' right';
                            else if (oi === picked) cls += ' wrong';
                        }
                        return `<button class="${cls}" data-action="answer" data-q="${qi}" data-o="${oi}">
                            <span class="letter">${['أ', 'ب', 'ج', 'د'][oi] || oi + 1}</span>
                            <span>${rich(opt)}</span>
                        </button>`;
                    }).join('')}
                </div>
                ${answered ? `<div class="why" style="margin-top:10px">${rich(q.why || '')}</div>` : ''}
            </div>`;
        }).join('') || '<div class="empty">مفيش أسئلة في المحاضرة دي.</div>';
    } else {
        body = `<div class="card transcript">${rich(d.transcript || '')}</div>`;
    }

    return `
    ${topbar('', 'home')}
    <div class="screen">
        <div class="lecture-head">
            <h2>${rich(lec.title)}</h2>
            <span class="small muted">${rich(lec.subject || 'محاضرة')} · ${lec.durationSec ? fmtClock(lec.durationSec) : todayLabel(lec.createdAt)}${lec.bytes ? ' · ' + fmtBytes(lec.bytes) : ''}</span>
        </div>
        <div class="tabs">
            ${tabs.map(([k, label]) => `<button class="tab ${tab === k ? 'active' : ''}" data-action="tab" data-tab="${k}">${label}</button>`).join('')}
        </div>
        ${body}
    </div>`;
}

function viewSettings() {
    const s = state.settings;
    return `
    ${topbar('حسابي', 'home')}
    <div class="screen">
        <div class="card">
            <div class="row" style="margin-bottom:6px">
                <span class="bold" style="font-size:13.5px">مفتاحك</span>
                ${s.apiKey ? '<span class="pill">مربوط</span>' : '<span class="pill amber">مش مربوط</span>'}
            </div>
            <div class="field">
                <input id="key" type="password" inputmode="text" autocomplete="off" placeholder="الصق المفتاح هنا" value="${esc(s.apiKey)}" />
            </div>
            <p class="hint">هاته من <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio</a> مجانًا: اضغط Create API key، وانسخه والصقه هنا. المفتاح بيتحفظ على جهازك بس ومش بيتبعت لحد غير جوجل.</p>
            <button class="btn" data-action="save-key" style="margin-top:10px">احفظ المفتاح</button>
        </div>

        <div class="card">
            <div class="field">
                <label for="faculty">الكلية</label>
                <select id="faculty">
                    ${['', 'صيدلة', 'طب', 'أسنان', 'علاج طبيعي', 'تمريض', 'هندسة', 'حاسبات ومعلومات', 'علوم', 'تجارة', 'حقوق', 'آداب', 'زراعة', 'تربية'].map((f) => `<option value="${f}" ${s.faculty === f ? 'selected' : ''}>${f || 'اختار الكلية'}</option>`).join('')}
                </select>
            </div>
            <div class="field" style="margin-top:10px">
                <label for="year">الفرقة</label>
                <select id="year">
                    ${['', 'الأولى', 'التانية', 'التالتة', 'الرابعة', 'الخامسة', 'السادسة'].map((y) => `<option value="${y}" ${s.year === y ? 'selected' : ''}>${y || 'اختار الفرقة'}</option>`).join('')}
                </select>
            </div>
            <button class="btn ghost small" data-action="save-profile" style="margin-top:12px">احفظ</button>
        </div>

        <div class="card">
            <div class="row">
                <div class="col">
                    <span class="bold" style="font-size:13px">امسح الصوت بعد التحليل</span>
                    <span class="small muted">توفير مساحة على الجهاز</span>
                </div>
                <input type="checkbox" id="autodel" ${s.autoDeleteAudio ? 'checked' : ''} style="width:22px;height:22px;accent-color:#0E7C6B" />
            </div>
        </div>

        <div class="card">
            <div class="row">
                <span class="col"><span class="bold" style="font-size:13px">النسخة</span><span class="small muted">${APP_VERSION}</span></span>
                <button class="btn small ghost" data-action="check-update">دوّر على تحديث</button>
            </div>
        </div>

        <button class="btn danger" data-action="wipe">امسح كل البيانات من الجهاز</button>
        <p class="hint" style="text-align:center">التطبيق مجاني بالكامل، ومفيش اشتراك شهري. المحاضرات والصوت على جهازك، مش على سيرفر.</p>
    </div>
    ${bottomNav('settings')}`;
}

/* ---------------- render ---------------- */

function render() {
    const r = state.route;
    let html = '';
    if (r.name === 'record' && state.rec) html = viewRecord();
    else if (r.name === 'settings') html = viewSettings();
    else if (r.name === 'lecture') {
        const lec = state.lectures.find((l) => l.id === r.id);
        html = lec ? viewLecture(lec) : viewHome();
    } else html = viewHome();
    $app.innerHTML = html;

    if (state.rec) {
        const t = document.getElementById('timer');
        if (t) t.textContent = fmtClock((Date.now() - state.rec.startedAt) / 1000);
    }
}

/* ---------------- actions ---------------- */

document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const a = btn.dataset.action;

    if (a === 'nav') {
        const to = btn.dataset.to;
        if (to === 'home') { state.route = { name: 'home', id: null, tab: 'summary' }; location.hash = '#/'; }
        else { state.route = { name: to, id: null, tab: 'summary' }; location.hash = '#/' + to; }
        render();
    } else if (a === 'record') {
        await startRecording();
    } else if (a === 'stop') {
        if (state.rec) state.rec.rec.stop();
    } else if (a === 'open') {
        const id = btn.dataset.id;
        state.route = { name: 'lecture', id, tab: 'summary' };
        state.ui.cardIndex = 0; state.ui.flipped = false; state.ui.answers = {};
        location.hash = '#/lecture/' + id;
        render();
    } else if (a === 'tab') {
        state.route.tab = btn.dataset.tab;
        history.replaceState(null, '', '#/lecture/' + state.route.id + '/' + state.route.tab);
        render();
    } else if (a === 'flip') {
        state.ui.flipped = !state.ui.flipped;
        render();
    } else if (a === 'card-next' || a === 'card-prev') {
        state.ui.cardIndex += (a === 'card-next' ? 1 : -1);
        state.ui.flipped = false;
        render();
    } else if (a === 'answer') {
        const qi = Number(btn.dataset.q);
        if (state.ui.answers[qi] !== undefined) return;
        state.ui.answers[qi] = Number(btn.dataset.o);
        render();
    } else if (a === 'retry') {
        processLecture(btn.dataset.id);
    } else if (a === 'save-key') {
        const v = (document.getElementById('key') || {}).value || '';
        state.settings.apiKey = v.trim();
        saveSettings();
        toast(state.settings.apiKey ? 'المفتاح اتحفظ على جهازك' : 'المفتاح اتفضى');
        const pending = state.lectures.find((l) => l.status === 'needs-key');
        if (state.settings.apiKey && pending) { processLecture(pending.id); }
    } else if (a === 'save-profile') {
        state.settings.faculty = (document.getElementById('faculty') || {}).value || '';
        state.settings.year = (document.getElementById('year') || {}).value || '';
        saveSettings();
        toast('اتحفظ');
    } else if (a === 'check-update') {
        await checkForUpdate(true);
    } else if (a === 'apply-update') {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        setTimeout(() => location.reload(), 400);
    } else if (a === 'wipe') {
        if (!confirm('هتمسح كل المحاضرات والمفتاح من الجهاز. متأكد؟')) return;
        localStorage.removeItem(LS_LECTURES);
        localStorage.removeItem(LS_SETTINGS);
        state.settings = { apiKey: '', faculty: '', year: '', autoDeleteAudio: false };
        state.lectures = [];
        loadLectures();
        saveLectures();
        state.route = { name: 'home', id: null, tab: 'summary' };
        render();
        toast('اتمسح');
    }
});

document.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.action === 'pick-file' && t.files && t.files[0]) {
        processFile(t.files[0]);
    } else if (t.id === 'autodel') {
        state.settings.autoDeleteAudio = !!t.checked;
        saveSettings();
    }
});

/* ---------------- service worker / updates ---------------- */

let swReg = null;

async function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    try {
        swReg = await navigator.serviceWorker.register('./sw.js');
        swReg.addEventListener('updatefound', () => {
            const nw = swReg.installing;
            if (!nw) return;
            nw.addEventListener('statechange', () => {
                if (nw.state === 'installed' && navigator.serviceWorker.controller) {
                    state.ui.updateReady = true;
                    render();
                }
            });
        });
        navigator.serviceWorker.addEventListener('controllerchange', () => location.reload());
    } catch (e) { /* offline support is optional */ }
}

async function checkForUpdate(manual) {
    if (!swReg) { if (manual) toast('التحديث الذاتي مش متاح في المتصفح ده'); return; }
    try {
        await swReg.update();
        if (manual) toast('بنحاول نجيب أحدث نسخة…');
    } catch (e) {
        if (manual) toast('مش قادر أوصل للسيرفر دلوقتي');
    }
}

/* ---------------- boot ---------------- */

function routeFromHash() {
    const h = location.hash.replace(/^#\/?/, '');
    const parts = h.split('/').filter(Boolean);
    if (parts[0] === 'lecture' && parts[1]) {
        const tab = ['summary', 'points', 'cards', 'questions', 'transcript'].includes(parts[2]) ? parts[2] : 'summary';
        return { name: 'lecture', id: parts[1], tab };
    }
    if (parts[0] === 'settings') return { name: 'settings', id: null, tab: 'summary' };
    if (parts[0] === 'record') return { name: 'record', id: null, tab: 'summary' };
    return { name: 'home', id: null, tab: 'summary' };
}

window.addEventListener('hashchange', () => {
    state.route = routeFromHash();
    state.ui.cardIndex = 0; state.ui.flipped = false; state.ui.answers = {};
    render();
});

function boot() {
    loadSettings();
    loadLectures();
    state.route = routeFromHash();
    render();
    registerSW();
    setInterval(() => { if (state.rec) render(); }, 1000);
    setInterval(() => checkForUpdate(false), 30 * 60 * 1000);
}

boot();
