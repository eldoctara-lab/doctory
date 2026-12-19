/* دكتوري — النسخة الأولى
   سجّل المحاضرة → تفريغ + ملخص + أهم النقاط + كروت + أسئلة.
   التفريغ والتحليل بيعدّوا على سيرفرنا الصغير (Cloudflare Worker) — مفيش أي إعدادات للطالب. */

const API_BASE = 'https://doctory-proxy.eldoctara.workers.dev';
const TTS_VOICE = 'Puck';
const DAILY_LIMIT = 3;
// Zone بتاع Monetag (Vignette Banner) على موقع دكتوري في حساب محمد.
// السكربت بيظهر الإعلان جوه الصفحة نفسها، مش في تاب جديد.
const AD_ZONE = '12444721';
const AD_VIGNETTE_SRC = 'https://n6wxm.com/vignette.min.js';
const APP_VERSION = '0.41.51';
const SHARING_PAUSED = 'المشاركة مقفولة مؤقتًا لحد ما يبقى فيه تحقق من عضوية الكلية والفرقة.';

// لستة الإضافات الجديدة: الاسم وتاريخ الإضافة. الشارة «جديد» بتفضل ظاهرة أسبوع بس وبعدين تختفي لوحدها.
const NEW_FEATURES = {
    slides: '2026-12-08',
    ask: '2026-12-08',
    comfort: '2026-12-08',
    chat: '2026-12-08',
};
const NEW_FOR_DAYS = 7;
function isNew(key) {
    const d = NEW_FEATURES[key];
    if (!d) return false;
    const t = new Date(d + 'T00:00:00').getTime();
    if (!t) return false;
    const age = Date.now() - t;
    return age >= 0 && age < NEW_FOR_DAYS * 24 * 60 * 60 * 1000;
}
const newBadge = (key) => (isNew(key) ? '<span class="badge-new">جديد</span>' : '');
const LS_SETTINGS = 'doctory.settings.v1';
const LS_PLAN = 'doctory.plan.v1';
const LS_SRS = 'doctory.srs.v1';
const LS_MISTAKES = 'doctory.mistakes.v1';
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

const LATIN_RUN = /[A-Za-z][A-Za-z0-9 .()\/\-–—‑+±,':%µ°αβγ]*[A-Za-z0-9)]|[A-Za-z]/g;

// القديم كان بيضيف علامات اتجاه جوه النص نفسه. نعزل المصطلحات في العرض بس.
const BIDI_FORMAT = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const ARABIC_LETTER = '(?=\\p{L})\\p{Script=Arabic}';
const STUCK_SCRIPTS = new RegExp(`(${ARABIC_LETTER})(?=[A-Za-z])|([A-Za-z])(?=${ARABIC_LETTER})`, 'gu');
function cleanStudyText(text) {
    return String(text ?? '')
        .replace(BIDI_FORMAT, '')
        .replace(STUCK_SCRIPTS, '$1$2 ')
        .replace(/(بيتحقن|يتحقن|بتتحقن|فيفتح|بيفتح|يفتح)جنب/gu, '$1 جنب');
}

// بيعزل المصطلح الإنجليزي جوه النص العربي عشان الاتجاه ما يلخبطش
function rich(text) {
    const s = cleanStudyText(text);
    // سطر إنجليزي بالكامل: نعزله كوحدة واحدة عشان الأرقام والشرطات ما تتقلبش جوه العربي
    if (/[A-Za-z]/.test(s) && !/[\u0600-\u06FF]/.test(s)) {
        return '<bdi dir="ltr">' + esc(s) + '</bdi>';
    }
    let out = '';
    let last = 0;
    let m;
    LATIN_RUN.lastIndex = 0;
    while ((m = LATIN_RUN.exec(s)) !== null) {
        const raw = m[0];
        if (s[m.index - 1] === '(' && raw.endsWith(')') && !raw.slice(0, -1).includes('(')) {
            const term = raw.slice(0, -1);
            out += esc(s.slice(last, m.index - 1));
            out += '<bdi dir="ltr" class="w' + (raw.length <= 28 ? ' term-short' : '') + '" data-w="' + esc(term) + '">(' + esc(term) + ')</bdi>';
            last = m.index + raw.length;
            continue;
        }
        const trailMatch = raw.match(/[\s.()\/\-–:،,]+$/);
        const trail = trailMatch ? trailMatch[0] : '';
        const core = trail ? raw.slice(0, raw.length - trail.length) : raw;
        out += esc(s.slice(last, m.index));
        if (core) {
            out += '<bdi dir="ltr" class="w' + (core.length <= 28 ? ' term-short' : '') + '" data-w="' + esc(core) + '">' + esc(core) + '</bdi>';
        }
        out += esc(trail);
        last = m.index + raw.length;
    }
    out += esc(s.slice(last));
    // «الـ» لازم تفضل ملزوقة بالكلمة اللي بعدها، مش تنزل لوحدها آخر السطر
    return out.replace(/\u0627\u0644\u0640 /g, '\u0627\u0644\u0640\u00A0');
}

function fmtElapsed(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m + ':' + String(s).padStart(2, '0');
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
    try { document.body.classList.add('toast-on'); } catch (e) { /* ignore */ }
    clearTimeout(toast._t);
    toast._t = setTimeout(() => {
        $toast.hidden = true;
        try { document.body.classList.remove('toast-on'); } catch (e) { /* ignore */ }
    }, ms);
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
    quota: null,
    settings: { faculty: '', year: '', name: '', autoDeleteAudio: false, warm: false },
    lectures: [],
    route: { name: 'home', id: null, tab: 'summary' },
    rec: null,
    plan: { examDate: '', done: {}, ep: null },
    srs: {},
    mistakes: {},
    review: null,
    term: null,
    exam: { loading: false, error: '', result: null, name: '' },
    calc: { cw: '', cwMax: '', weight: '30', pass: '50', target: '85' },
    ad: { busy: false, nonce: '', left: 0, error: '' },
    video: { busy: false, pct: 0, stage: '', url: '', err: '' },
    shareConfirm: null,
    shared: { loading: false, items: null, error: '', college: '', year: '', subject: '', editing: false, loadedFor: '', viewed: {} },
    ui: { cardIndex: 0, flipped: false, answers: {}, busyId: null, updateReady: false, asking: false, askPrefill: '', search: '', dashPeriod: 'week', mixed: { on: false, i: 0, picked: null, score: 0, done: false, order: [], missed: [] }, bank: { on: false, i: 0, picked: null, done: false, order: [], right: 0, mastered: 0, remaining: 0 }, quiz: { on: false, i: 0, score: 0, picked: null, done: false }, group: { subject: '', loading: false, items: [], i: 0, picked: null, done: false, error: '', score: 0 }, oral: { on: false, i: 0, rec: null, chunks: [], busy: false, result: null }, needYear: false, yearAfter: null },
};

function loadSettings() {
    try {
        const raw = localStorage.getItem(LS_SETTINGS);
        if (raw) {
            state.settings = { ...state.settings, ...JSON.parse(raw) };
            state.settings.year = normYear(state.settings.year);
        }
    } catch (e) { /* ignore */ }
}

function saveSettings() {
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings)); } catch (e) { toast('مش قادر أحفظ الإعدادات على الجهاز'); }
}

function loadPlan() {
    try {
        const raw = localStorage.getItem(LS_PLAN);
        const p = raw ? JSON.parse(raw) : null;
        if (p && typeof p === 'object') state.plan = { examDate: p.examDate || '', done: p.done || {}, ep: (p.ep && typeof p.ep === 'object') ? { d: Number(p.ep.d) || 0, m: Number(p.ep.m) || 0, y: Number(p.ep.y) || 0 } : null };
    } catch (e) { /* ignore */ }
}

function savePlan() {
    try { localStorage.setItem(LS_PLAN, JSON.stringify(state.plan)); } catch (e) { /* ignore */ }
}

/* ---------------- التكرار المتباعد ---------------- */

function loadSrs() {
    try {
        const raw = localStorage.getItem(LS_SRS);
        const p = raw ? JSON.parse(raw) : null;
        if (p && typeof p === 'object') state.srs = p;
    } catch (e) { /* ignore */ }
}

function saveSrs() {
    try { localStorage.setItem(LS_SRS, JSON.stringify(state.srs)); } catch (e) { toast('مش قادر أحفظ المراجعة على الجهاز'); }
}

function todayISO() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function srsAddDays(iso, n) {
    const d = new Date(iso + 'T00:00:00');
    d.setDate(d.getDate() + n);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function srsDaysBetween(a, b) {
    return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
}

function srsKey(lecId, i) { return lecId + ':c' + i; }

function srsEntry(lecId, i) { return state.srs[srsKey(lecId, i)] || null; }

function srsRate(lecId, i, grade) {
    const k = srsKey(lecId, i);
    const cur = state.srs[k] || { iv: 0, n: 0 };
    let iv;
    let n;
    if (grade === 'hard') { iv = 1; n = 0; }
    else if (grade === 'mid') { iv = cur.n === 0 ? 2 : Math.max(2, Math.round((cur.iv || 2) * 1.8)); n = cur.n + 1; }
    else { iv = cur.n === 0 ? 4 : Math.max(3, Math.round((cur.iv || 4) * 2.5)); n = cur.n + 1; }
    // قبل الامتحان مفيش فايدة من فاصل أطول من الأيام الباقية: الكارت لازم يرجع قبل الامتحان
    const left = planDaysLeft();
    if (left !== null && left >= 0 && iv > left) iv = Math.max(1, left);
    state.srs[k] = { iv, n, due: srsAddDays(todayISO(), iv), last: Date.now() };
    saveSrs();
    return state.srs[k];
}

function srsAllCards() {
    const out = [];
    state.lectures.filter((l) => l.status === 'ready').forEach((l) => {
        ((l.data || {}).flashcards || []).forEach((c, i) => out.push({ lec: l.id, title: l.title || 'محاضرة', i, card: c }));
    });
    return out;
}

function weakLectureIds() {
    const byLec = {};
    mistakeStats().items.forEach((x) => { byLec[x.lecId] = (byLec[x.lecId] || 0) + 1; });
    return Object.keys(byLec)
        .filter((id) => state.lectures.some((l) => l.id === id && l.status === 'ready'))
        .sort((a, b) => byLec[b] - byLec[a])
        .slice(0, 5);
}

function mixedPool() {
    const out = [];
    state.lectures.filter((l) => l.status === 'ready').forEach((l) => {
        ((l.data || {}).questions || []).forEach((q, i) => {
            if (!q || !String(q.q || '').trim()) return;
            if (!Array.isArray(q.options) || q.options.length < 2) return;
            if (!q.options[Number(q.answer_index)]) return;
            out.push({ lecId: l.id, qi: i, lec: l, q });
        });
    });
    return out;
}

function mixedShuffle(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
}

function viewMixed() {
    const m = state.ui.mixed || { on: false };
    const pool = mixedPool();
    const weakIds = weakLectureIds();
    const weakPool = weakIds.length ? pool.filter((x) => weakIds.includes(x.lecId)) : [];
    let body;
    if (m.on && !m.done && m.order.length) {
        const it = m.order[m.i] || {};
        const found = lectureQuestion(it.lecId, it.qi);
        const q = found.q;
        if (!q) {
            body = `<div class="card"><p>السؤال ده مش موجود في المحاضرة دلوقتي.</p>
                <button class="btn" data-action="mixed-next" style="width:100%">اللي بعده</button></div>`;
        } else {
            const picked = m.picked;
            const answered = picked !== null && picked !== undefined;
            body = `<div class="card">
                <div class="row" style="justify-content:space-between;margin-bottom:8px">
                    <span class="small muted">سؤال ${m.i + 1} من ${m.order.length}</span>
                    <span class="small muted" id="mx-time" style="font-variant-numeric:tabular-nums">${fmtElapsed(Date.now() - (m.startedAt || Date.now()))}</span>
                    <span class="small muted mx-lec">${rich(lecTitle(found.lec))}</span>
                </div>
                <div class="bold" dir="${dirOf(q.q)}" style="font-size:14.5px;line-height:1.8;margin-bottom:10px">${rich(q.q)}</div>
                <div class="col" style="gap:8px">
                    ${(q.options || []).map((opt, oi) => {
                        let cls = 'option';
                        if (answered) {
                            if (oi === Number(q.answer_index)) cls += ' right';
                            else if (oi === Number(picked)) cls += ' wrong';
                        }
                        return `<button class="${cls}" data-action="mixed-pick" data-o="${oi}" ${answered ? 'disabled' : ''}>
                            <span class="letter">${['أ', 'ب', 'ج', 'د'][oi] || oi + 1}</span>
                            <span>${rich(opt)}</span>
                        </button>`;
                    }).join('')}
                </div>
                ${answered ? `<div class="why" dir="auto" style="margin-top:10px">${rich(q.why || '')}${q.why_ar ? '<div class="small muted" style="margin-top:8px;line-height:1.9">' + rich(q.why_ar) + '</div>' : ''}</div>
                    <button class="btn" data-action="mixed-next" style="width:100%;margin-top:12px">${m.i + 1 >= m.order.length ? 'شوف النتيجة' : 'اللي بعده'}</button>` : ''}
            </div>`;
        }
    } else if (m.on && m.done) {
        const total = m.order.length;
        const pct = total ? Math.round((m.score / total) * 100) : 0;
        const msg = pct >= 80 ? 'تمام، انت جاهز للمواضيع دي.' : (pct >= 50 ? 'نص ونص. راجع الغلط قبل الامتحان.' : 'لسه محتاج تراجع. ابدأ من الملخصات تاني.');
        const byLec = {};
        m.missed.forEach((x) => { byLec[x.lecId] = (byLec[x.lecId] || 0) + 1; });
        const weak = Object.keys(byLec).map((lecId) => {
            const lec = state.lectures.find((l) => l.id === lecId);
            return { title: lec ? lecTitle(lec) : 'محاضرة', n: byLec[lecId] };
        }).sort((a, b) => b.n - a.n).slice(0, 3);
        const weakCard = weak.length ? `<div class="card">
            <span class="bold" style="font-size:14px">أضعف محاضرات في الامتحان ده</span>
            <div class="col" style="gap:8px;margin-top:10px">
                ${weak.map((w) => `<div class="row" style="justify-content:space-between;align-items:center">
                    <span style="font-size:13.5px">${rich(w.title)}</span>
                    <span class="small muted">${nAr(w.n, 'miss')}</span>
                </div>`).join('')}
            </div>
        </div>` : '';
        body = `<div class="card sand"><div class="col" style="gap:8px;align-items:center;text-align:center">
            <span class="small muted">${m.weak ? 'نتيجة امتحان أضعف محاضراتك' : 'نتيجة الامتحان الشامل'}</span>
            <span class="title" style="margin:0">${m.score} من ${total}</span>
            <span class="small muted">${pct}% · ${msg}</span>
            ${m.elapsedMs ? `<span class="small muted">الوقت ${fmtElapsed(m.elapsedMs)} · ${nAr(Math.round(m.elapsedMs / 1000 / Math.max(1, total)), 'sec')} للسؤال في المتوسط</span>` : ''}
            <div class="row" style="gap:8px;width:100%;margin-top:6px">
                <span class="col" style="flex:1;align-items:center;gap:2px"><span class="bold" style="font-size:17px;color:#0E7C6B">${m.score}</span><span class="small muted">صح</span></span>
                <span class="col" style="flex:1;align-items:center;gap:2px"><span class="bold" style="font-size:17px;color:#B4443A">${total - m.score}</span><span class="small muted">غلط</span></span>
                <span class="col" style="flex:1;align-items:center;gap:2px"><span class="bold" style="font-size:17px">${pct}%</span><span class="small muted">النسبة</span></span>
            </div>
            <div class="row" style="gap:8px;width:100%;margin-top:6px">
                ${m.missed.length ? `<button class="btn" data-action="nav" data-to="bank" style="flex:1">راجع غلطك (${m.missed.length})</button>` : ''}
                <button class="btn ghost" data-action="mixed-start" data-n="10"${m.weak ? ' data-mode="weak"' : ''} style="flex:1">امتحان تاني</button>
            </div>
        </div></div>
        ${weakCard}
        ${m.missed.length ? `<div class="card"><h3>اللي غلطت فيه</h3>${m.missed.map((x) => {
            const f = lectureQuestion(x.lecId, x.qi);
            if (!f.q) return '';
            return `<details class="exam-mistake" style="margin:10px 0"><summary dir="${dirOf(f.q.q)}">${rich(f.q.q)}</summary>
                <div class="small muted" style="margin-top:6px">${rich(lecTitle(f.lec))}</div>
                <div class="small" style="line-height:1.9;margin-top:6px">الإجابة الصح: ${rich((f.q.options || [])[f.q.answer_index] || '')}</div>
                ${f.q.why ? `<div class="small muted" style="margin-top:6px;line-height:1.9">${rich(f.q.why)}</div>` : ''}
            </details>`;
        }).join('')}</div>` : ''}`;
    } else if (!pool.length) {
        body = `<div class="card sand"><p class="bold">مفيش أسئلة كفاية</p>
            <p class="small muted">لما يبقى عندك محاضرة جاهزة بأسئلة، تقدر تمتحن نفسك في كل حاجة مع بعض.</p>
            <button class="btn" data-action="nav" data-to="library">روح للمكتبة</button></div>`;
    } else {
        const lecCount = state.lectures.filter((l) => l.status === 'ready' && ((l.data || {}).questions || []).length).length;
        body = `<div class="card sand">
            <div class="col" style="gap:10px">
                <span class="bold" style="font-size:15px">امتحان على كل المحاضرات</span>
                <span class="small muted">${nAr(pool.length, 'q')} من ${nAr(lecCount, 'lec')}، بترتيب عشوائي. أي غلطة بتروح على بنك الأخطاء لوحدها.</span>
                <button class="btn" data-action="mixed-start" data-n="10">${pool.length > 10 ? 'امتحان سريع (10 أسئلة)' : 'ابدأ (' + qCountAr(pool.length) + ')'}</button>
                ${pool.length > 10 ? `<button class="btn ghost" data-action="mixed-start" data-n="0">كل الأسئلة (${pool.length})</button>` : ''}
                ${weakPool.length >= 4 ? `<button class="btn ghost" data-action="mixed-start" data-n="10" data-mode="weak">امتحان على أضعف محاضراتك (${qCountAr(Math.min(10, weakPool.length))})</button>` : ''}
            </div>
        </div>`;
    }
    return `${topbar('امتحان شامل', 'home')}<div class="screen"><h1 class="title">امتحان شامل</h1>${body}</div>${bottomNav('home')}`;
}

function viewBank() {
    const { items, due } = mistakeStats();
    const b = state.ui.bank || { on: false };
    let body;
    if (b.on && !b.done && b.order.length) {
        const item = mistakeItemByKey(b.order[b.i] || '');
        const q = item ? item.q : null;
        if (!q) {
            body = `<div class="card"><p>السؤال ده مش موجود في المحاضرة دلوقتي.</p>
                <button class="btn" data-action="bank-next" style="width:100%">اللي بعده</button></div>`;
        } else {
            const picked = b.picked;
            const answered = picked !== null && picked !== undefined;
            body = `<div class="card">
                <div class="row" style="justify-content:space-between;margin-bottom:8px">
                    <span class="small muted">سؤال ${b.i + 1} من ${b.order.length}</span>
                    <span class="small muted">${rich(lecTitle(item.lec))}</span>
                </div>
                <div class="bold" dir="${dirOf(q.q)}" style="font-size:14.5px;line-height:1.8;margin-bottom:10px">${rich(q.q)}</div>
                <div class="col" style="gap:8px">
                    ${(q.options || []).map((opt, oi) => {
                        let cls = 'option';
                        if (answered) {
                            if (oi === Number(q.answer_index)) cls += ' right';
                            else if (oi === Number(picked)) cls += ' wrong';
                        }
                        return `<button class="${cls}" data-action="bank-pick" data-o="${oi}" ${answered ? 'disabled' : ''}>
                            <span class="letter">${['أ', 'ب', 'ج', 'د'][oi] || oi + 1}</span>
                            <span>${rich(opt)}</span>
                        </button>`;
                    }).join('')}
                </div>
                ${answered ? `<div class="why" dir="auto" style="margin-top:10px">${rich(q.why || '')}${q.why_ar ? '<div class="small muted" style="margin-top:8px;line-height:1.9">' + rich(q.why_ar) + '</div>' : ''}</div>
                    <button class="btn" data-action="bank-next" style="width:100%;margin-top:12px">${b.i + 1 >= b.order.length ? 'خلصت' : 'اللي بعده'}</button>` : ''}
            </div>`;
        }
    } else if (b.on && b.done) {
        body = `<div class="card sand"><div class="col" style="gap:8px;align-items:center;text-align:center">
            <span class="small muted">خلصت مراجعة غلطك</span>
            <span class="title" style="margin:0">${b.right} صح من ${b.order.length}</span>
            <span class="small muted">${b.mastered ? 'خلّصت ' + nAr(b.mastered, 'q') + ' من البنك. ' : ''}${b.remaining ? 'فاضل ' + b.remaining + ' في البنك — محتاجين مرة كمان صح عشان يخرجوا.' : 'البنك فضي دلوقتي.'}</span>
            ${todayReview().cardsDue ? `<button class="btn" data-action="today-start" style="margin-top:6px">راجع كروتك (${todayReview().cardsDue})</button>` : ''}
            <button class="btn ghost" data-action="bank-close" style="margin-top:6px">تمام</button>
        </div></div>`;
    } else if (!items.length) {
        body = `<div class="card sand"><p class="bold">البنك فاضي</p>
            <p class="small muted">أي سؤال تغلط فيه في أي محاضرة بيتحفظ هنا لوحده. تحلّه صح مرتين، يخرج من البنك.</p>
            <button class="btn" data-action="nav" data-to="library">روح للمكتبة</button></div>`;
    } else {
        const groups = {};
        const order = [];
        items.forEach((x) => {
            if (!groups[x.lecId]) { groups[x.lecId] = []; order.push(x.lecId); }
            groups[x.lecId].push(x);
        });
        const list = order.map((lecId) => {
            const g = groups[lecId];
            return `<div class="card">
                <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
                    <span class="bold" style="font-size:14px">${rich(lecTitle(g[0].lec))}</span>
                    <span class="small muted">${g.length}</span>
                </div>
                ${g.map((x) => `<details class="exam-mistake" style="margin:8px 0"><summary dir="${dirOf(x.q.q)}">${rich(x.q.q)}</summary>
                    <div class="small" style="line-height:1.9;margin-top:8px">الإجابة الصح: ${rich((x.q.options || [])[x.q.answer_index] || '')}</div>
                    ${x.q.why ? `<div class="small muted" style="margin-top:6px;line-height:1.9">${rich(x.q.why)}</div>` : ''}
                    <div class="row" style="justify-content:space-between;align-items:center;margin-top:8px">
                        <span class="small muted">غلطت فيها ${nAr(Number(x.m.n) || 1, 'time')}</span>
                        <button class="ghost-btn" data-action="bank-drop" data-key="${x.key}">شيلها من البنك</button>
                    </div>
                </details>`).join('')}
            </div>`;
        }).join('');
        body = `<div class="card sand">
            <div class="col" style="gap:10px">
                <span class="bold" style="font-size:15px">${nAr(items.length, 'q')} في بنك الأخطاء</span>
                <span class="small muted">${due.length ? 'مستحق النهارده: ' + nAr(due.length, 'card') + '. ' : ''}بنبدأ بالمستحق، وكل سؤال تحلّه صح مرتين يخرج من البنك.</span>
                <button class="btn" data-action="bank-start">ذاكر غلطك (${due.length || items.length})</button>
                <button class="btn ghost" data-action="nav" data-to="cram">اقراها ورقة قبل الامتحان</button>
            </div>
        </div>${list}`;
    }
    return `${topbar('بنك الأخطاء', 'home')}<div class="screen"><h1 class="title">بنك الأخطاء</h1>${body}</div>${bottomNav('home')}`;
}

function viewCram() {
    const items = mistakeItems();
    const left = planDaysLeft();
    let when = 'ورقة واحدة بكل اللي غلطت فيه، تقراها قبل ما تدخل الامتحان.';
    if (left !== null && left >= 0) {
        if (left === 0) when = 'الامتحان النهارده. اقرا الورقة دي مرة أخيرة وادخل.';
        else if (left === 1) when = 'الامتحان بكرة. اقرا الورقة دي مرة أخيرة وادخل.';
        else when = 'فاضل ' + daysAr(left) + ' للامتحان. اقرا الورقة دي مرة كل يوم.';
    }
    const head = `${topbar('ورقة آخر ليلة', state.ui.cramBack || 'plan')}<div class="screen"><h1 class="title">ورقة آخر ليلة</h1>`;
    const counts = {};
    items.forEach((x) => { counts[x.lecId] = (counts[x.lecId] || 0) + 1; });
    const lecs = readyLectures().filter((l) => l.data && (((l.data.key_points || []).length) || counts[l.id]));
    lecs.sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0));
    if (!lecs.length) {
        const short = left === null || left < 0 ? 'لسه مفيش حاجة تراجعها.'
            : left === 0 ? 'الامتحان النهارده.'
            : left === 1 ? 'الامتحان بكرة.'
            : 'فاضل ' + daysAr(left) + ' للامتحان.';
        return `${head}<p class="sub">${short}</p>
        <div class="card sand"><p class="bold">الورقة فاضية</p>
            <p class="small muted">الورقة دي بتتكوّن لوحدها: نقاط كل محاضرة جاهزة، وكل سؤال تغلط فيه بيتحفظ هنا بالإجابة الصح والسبب.</p>
            <button class="btn" data-action="nav" data-to="library">روح للمكتبة</button></div></div>${bottomNav('home')}`;
    }
    const groups = {};
    items.forEach((x) => { if (!groups[x.lecId]) groups[x.lecId] = []; groups[x.lecId].push(x); });
    const list = lecs.map((l) => {
        const g = groups[l.id] || [];
        const pts = l.data.key_points || [];
        const rows = g.map((x) => {
            const ans = (x.q.options || [])[Number(x.q.answer_index)] || '';
            return `<div class="cram-item">
                <div class="cram-q" dir="${dirOf(x.q.q)}">${rich(x.q.q)}</div>
                <div class="cram-a"><span class="cram-tick">✓</span><span>${rich(ans)}</span></div>
                ${x.q.why ? `<div class="cram-why" dir="auto">${rich(x.q.why)}</div>` : ''}
                ${x.q.why_ar ? `<div class="cram-why" dir="rtl">${rich(x.q.why_ar)}</div>` : ''}
            </div>`;
        }).join('');
        const ptRows = pts.map((p) => `<div class="cram-pt">
            <b dir="${dirOf(stripArGloss(p.term))}">${rich(stripArGloss(p.term))}</b>
            <span dir="${dirOf(stripArGloss(p.explanation))}">${rich(stripArGloss(p.explanation))}</span>
            ${p.ar ? `<span class="cram-pt-ar" dir="rtl">${rich(p.ar)}</span>` : ''}
        </div>`).join('');
        return `<div class="card">
            <div class="cram-head">
                <button class="cram-title-btn" data-action="open" data-id="${esc(l.id)}">
                    <span class="cram-title">${rich(lecTitle(l))}</span>
                    <span class="small muted">${g.length ? nAr(g.length, 'miss') : ''} ›</span>
                </button>
                <button class="cram-test" data-action="open-at" data-id="${esc(l.id)}" data-tab="questions">اختبرني</button>
            </div>
            ${rows}
            ${pts.length ? `<details class="cram-points"><summary>أهم النقط (${pts.length})</summary>${ptRows}</details>` : ''}
        </div>`;
    }).join('');
    return `${head}<p class="sub">${when}</p>
    <div class="card sand"><div class="row" style="justify-content:space-between;align-items:center">
        <span class="small muted">${nAr(items.length, 'miss')} · ${nAr(lecs.length, 'lec')}</span>
        <button class="ghost-btn" data-action="nav" data-to="bank">بنك الأخطاء</button>
    </div></div>${list}</div>${bottomNav('home')}`;
}

function viewReview() {
    const r = state.review;
    let body;
    if (!r) {
        const { due, fresh } = srsOverview();
        const dLeft = planDaysLeft();
        const examNote = (dLeft !== null && dLeft >= 0 && dLeft <= 2)
            ? `<p class="small" style="color:#0E7C6B;margin:4px 0 8px">${dLeft === 0 ? 'الامتحان النهارده' : 'الامتحان بكرة'} — الكروت هتتراجع كل يوم لحد الامتحان.</p>`
            : '';
        body = `<div class="card sand"><p>${nAr(due.length, 'card')} مستحق · ${nAr(fresh.length, 'card')} لسه ماتراجعش</p>
            <p class="small muted">هنبدأ بالكروت المستحقة، وبعدها نكمّل لحد 10 كروت لو فيه جديد.</p>
            ${examNote}
            ${(due.length || fresh.length) ? '<button class="btn" data-action="review-start">ابدأ المراجعة</button>' : '<div class="small muted">مفيش كروت مستحقة أو جديدة دلوقتي. تقدر تراجع أي محاضرة من المكتبة.</div>'}</div>`;
    } else if (r.index >= r.items.length) {
        const dueMistakes = mistakeStats().due.length;
        body = `<div class="card sand"><strong>خلصت المراجعة</strong><p role="status">راجعت ${r.index} من ${nAr(r.items.length, 'card')}.</p>
            ${dueMistakes ? `<button class="btn" data-action="bank-start" style="width:100%">كمّل في غلطك (${dueMistakes})</button>` : ''}
            <button class="btn ghost" data-action="nav" data-to="plan" style="margin-top:${dueMistakes ? '8px' : '0'}">ارجع لخطة المذاكرة</button></div>`;
    } else {
        const x = r.items[r.index];
        const wk = srsWeekStats();
        body = `<div class="flashcard">
                <div class="counter"><span>${r.index + 1} من ${r.items.length}</span><span>${srsEntry(x.lec, x.i) ? 'مستحق' : 'جديد'}</span></div>
                <p class="small muted">${rich(x.title)}${x.lec === 'demo-1' ? ' · مثال تجريبي' : ''}</p>
                <div class="q" dir="${dirOf(x.card.q)}">${rich(x.card.q)}</div>
                ${r.revealed ? `<div class="a" dir="${dirOf(x.card.a)}" style="margin-top:12px">${rich(x.card.a)}${x.card.a_ar ? '<p class="small" dir="rtl">' + rich(x.card.a_ar) + '</p>' : ''}</div>` : ''}
                <button class="flip" data-action="review-reveal" aria-expanded="${r.revealed}">${r.revealed ? 'اخفي الإجابة' : 'شوف الإجابة'}</button>
            </div>
            ${r.revealed ? `<p class="small muted" style="text-align:center">كانت سهلة ولا محتاجة تراجعها قريب؟</p>
                <div class="row" style="gap:6px">${[['hard','صعب'],['mid','متوسط'],['easy','سهل']].map(([grade,label]) => `<button class="btn small ghost" style="flex:1" data-action="review-rate" data-g="${grade}">${label}</button>`).join('')}</div>` : ''}
            <div class="review-week">
                <span class="rw-h">الأسبوع ده</span>
                <span class="rw-n"><b>${wk.reviewed}</b> راجعته</span>
                <span class="rw-n"><b>${wk.dueTomorrow}</b> بكرة</span>
                <span class="rw-n"><b>${wk.fresh}</b> جديد</span>
            </div>`;
    }
    return `${topbar('مراجعة متباعدة', 'plan')}<div class="screen review-screen"><h1 class="title">مراجعة الكروت</h1>${body}</div>${bottomNav('home')}`;
}

function srsWeekStats() {
    const weekAgo = Date.now() - 7 * 86400000;
    const tomorrow = srsAddDays(todayISO(), 1);
    let reviewed = 0;
    let dueTomorrow = 0;
    Object.keys(state.srs).forEach((k) => {
        const e = state.srs[k] || {};
        if (Number(e.last) >= weekAgo) reviewed += 1;
        if (e.due === tomorrow) dueTomorrow += 1;
    });
    return { reviewed, dueTomorrow, fresh: srsOverview().fresh.length };
}

function srsOverview() {
    const t = todayISO();
    const all = srsAllCards();
    const due = [];
    const fresh = [];
    all.forEach((x) => {
        const e = state.srs[srsKey(x.lec, x.i)];
        if (!e) fresh.push(x);
        else if (e.due && e.due <= t) due.push({ ...x, e });
    });
    due.sort((a, b) => String(a.e.due).localeCompare(String(b.e.due)));
    return { all, due, fresh };
}

/* ---------------- بنك الأخطاء ---------------- */

function loadMistakes() {
    try {
        const raw = localStorage.getItem(LS_MISTAKES);
        const p = raw ? JSON.parse(raw) : null;
        if (p && typeof p === 'object') state.mistakes = p;
    } catch (e) { /* ignore */ }
}

function saveMistakes() {
    try { localStorage.setItem(LS_MISTAKES, JSON.stringify(state.mistakes)); }
    catch (e) { toast('مش قادر أحفظ بنك الأخطاء على الجهاز'); }
}

function mistakeKey(lecId, qi) { return lecId + ':q' + qi; }

function lectureQuestion(lecId, qi) {
    const lec = state.lectures.find((l) => l.id === lecId);
    const qs = (lec && lec.data && lec.data.questions) || [];
    return { lec: lec || null, q: qs[qi] || null };
}

function mistakeAdd(lecId, qi) {
    const { lec, q } = lectureQuestion(lecId, qi);
    if (!lec || !q) return;
    const k = mistakeKey(lecId, qi);
    const cur = state.mistakes[k] || { n: 0, right: 0, first: Date.now() };
    cur.n = (Number(cur.n) || 0) + 1;
    cur.right = 0;
    cur.last = Date.now();
    cur.due = srsAddDays(todayISO(), 1);
    state.mistakes[k] = cur;
    saveMistakes();
}

function mistakeHit(lecId, qi) {
    const k = mistakeKey(lecId, qi);
    const cur = state.mistakes[k];
    if (!cur) return null;
    const right = (Number(cur.right) || 0) + 1;
    if (right >= 2) { delete state.mistakes[k]; saveMistakes(); return 'mastered'; }
    cur.right = right;
    cur.last = Date.now();
    cur.due = srsAddDays(todayISO(), 1);
    state.mistakes[k] = cur;
    saveMistakes();
    return 'kept';
}

function mistakeDrop(lecId, qi) {
    const k = mistakeKey(lecId, qi);
    if (state.mistakes[k]) { delete state.mistakes[k]; saveMistakes(); }
}

function examQKey(q) {
    const t = String((q && q.q) || '').trim().toLowerCase().replace(/\s+/g, ' ');
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
    return 'exam:' + h.toString(36);
}

function examMistakeAdd(q, label) {
    if (!q || !String(q.q || '').trim() || !Array.isArray(q.options)) return;
    const k = examQKey(q);
    const cur = state.mistakes[k] || { n: 0, right: 0, first: Date.now() };
    cur.n = (Number(cur.n) || 0) + 1;
    cur.right = 0;
    cur.last = Date.now();
    cur.due = srsAddDays(todayISO(), 1);
    cur.snap = {
        q: String(q.q),
        options: q.options.slice(),
        answer_index: Number(q.answer_index),
        why: String(q.why || ''),
        label: label || 'امتحان قديم',
    };
    state.mistakes[k] = cur;
    saveMistakes();
}

function mistakeItemByKey(k) {
    const m = state.mistakes[k];
    if (!m) return null;
    if (k.indexOf('exam:') === 0) {
        const sn = m.snap;
        if (!sn || !sn.q || !Array.isArray(sn.options)) return null;
        return {
            key: k, lecId: 'exam', qi: -1, m,
            lec: { id: 'exam', titleAr: sn.label || 'امتحان قديم' },
            q: { q: sn.q, options: sn.options, answer_index: sn.answer_index, why: sn.why },
        };
    }
    const cut = k.lastIndexOf(':q');
    if (cut < 1) return null;
    const lecId = k.slice(0, cut);
    const qi = Number(k.slice(cut + 2));
    if (!Number.isFinite(qi)) return null;
    const { lec, q } = lectureQuestion(lecId, qi);
    if (!lec || !q) return null;
    return { key: k, lecId, qi, lec, q, m };
}

function mistakeHitKey(k) {
    const cur = state.mistakes[k];
    if (!cur) return null;
    const right = (Number(cur.right) || 0) + 1;
    if (right >= 2) { delete state.mistakes[k]; saveMistakes(); return 'mastered'; }
    cur.right = right;
    cur.last = Date.now();
    cur.due = srsAddDays(todayISO(), 1);
    state.mistakes[k] = cur;
    saveMistakes();
    return 'kept';
}

function mistakeDropKey(k) {
    if (state.mistakes[k]) { delete state.mistakes[k]; saveMistakes(); }
}

function mistakeItems() {
    const out = [];
    Object.keys(state.mistakes).forEach((k) => {
        const item = mistakeItemByKey(k);
        if (item) out.push(item);
    });
    out.sort((a, b) => {
        const da = String(a.m.due || '');
        const db = String(b.m.due || '');
        if (da !== db) return da.localeCompare(db);
        return (Number(b.m.n) || 0) - (Number(a.m.n) || 0);
    });
    return out;
}

function examOrLectureMiss(item) {
    if (item.lecId === 'exam') examMistakeAdd(item.q, item.lec.titleAr || 'امتحان قديم');
    else mistakeAdd(item.lecId, item.qi);
}

function startBankSession(onlyLec) {
    const { items, due } = mistakeStats();
    const pool = onlyLec ? items.filter((x) => x.lecId === onlyLec) : items;
    if (!pool.length) { toast('مفيش أسئلة غلط في البنك.'); return false; }
    const dueSet = {};
    (onlyLec ? pool : due).forEach((x) => { dueSet[x.key] = 1; });
    const ordered = pool.filter((x) => dueSet[x.key]).concat(pool.filter((x) => !dueSet[x.key]));
    state.ui.bank = { on: true, i: 0, picked: null, done: false, right: 0, mastered: 0, remaining: 0, order: ordered.map((x) => x.key) };
    if (!state.route || state.route.name !== 'bank') {
        state.route = { name: 'bank', id: null, tab: 'summary' };
        location.hash = '#/bank';
    }
    render();
    return true;
}

function todayReview() {
    const s = srsOverview();
    const mk = mistakeStats();
    return { cardsDue: s.due.length, cardsFresh: s.fresh.length, mistakesDue: mk.due.length };
}

function startCardReview() {
    const { due, fresh } = srsOverview();
    if (!due.length && !fresh.length) return false;
    state.review = { items: due.concat(fresh.slice(0, Math.max(0, 10 - due.length))), index: 0, revealed: false };
    if (!state.route || state.route.name !== 'review') {
        state.route = { name: 'review', id: null, tab: 'summary' };
        location.hash = '#/review';
    }
    render();
    return true;
}

function mistakeStats() {
    const t = todayISO();
    const items = mistakeItems();
    return { items, due: items.filter((x) => String(x.m.due || '') <= t) };
}

function mistakeCount(lecId) {
    return mistakeItems().filter((x) => x.lecId === lecId).length;
}

/* ---------------- تنبيه المحاضرة المنسية ---------------- */

const STALE_DAYS = 7;

function touchLecture(id) {
    const l = state.lectures.find((x) => x.id === id);
    if (!l) return;
    l.lastOpen = Date.now();
    saveLectures();
}

function staleLectures(days) {
    const d = days || STALE_DAYS;
    const now = Date.now();
    return state.lectures.filter((l) => l.status === 'ready')
        .map((l) => ({ lec: l, last: Number(l.lastOpen || l.createdAt || 0) }))
        .filter((x) => x.last && now - x.last >= d * 86400000)
        .sort((a, b) => a.last - b.last);
}

function daysAr(n) {
    if (n === 1) return 'يوم';
    if (n === 2) return 'يومين';
    if (n >= 3 && n <= 10) return n + ' أيام';
    return n + ' يوم';
}

// جمع عربي بالمصري: 1 → «واحد»، 2 → «اتنين»، 3-10 → «N + جمع»، 11+ → «N + مفرد»
const AR_FORMS = {
    q: ['سؤال واحد', 'سؤالين', 'أسئلة', 'سؤال'],
    lec: ['محاضرة واحدة', 'محاضرتين', 'محاضرات', 'محاضرة'],
    card: ['كارت واحد', 'كارتين', 'كروت', 'كارت'],
    pt: ['نقطة واحدة', 'نقطتين', 'نقط', 'نقطة'],
    miss: ['غلطة واحدة', 'غلطتين', 'غلطات', 'غلطة'],
    task: ['مهمة واحدة', 'مهمتين', 'مهام', 'مهمة'],
    res: ['نتيجة واحدة', 'نتيجتين', 'نتايج', 'نتيجة'],
    time: ['مرة واحدة', 'مرتين', 'مرات', 'مرة'],
    sec: ['ثانية واحدة', 'ثانيتين', 'ثواني', 'ثانية'],
    min: ['دقيقة واحدة', 'دقيقتين', 'دقايق', 'دقيقة'],
    // صيغ مختصرة للشرايب الضيقة: «كارت» / «كارتين» / «3 كروت»
    cardS: ['كارت', 'كارتين', 'كروت', 'كارت'],
    missS: ['غلطة', 'غلطتين', 'غلطات', 'غلطة'],
    // ليبلز الكروت في الرئيسية: الرقم بيتكتب فوق، فالنص لازم يطابق الجمع
    lecTile: ['محاضرة جاهزة', 'محاضرتين جاهزة', 'محاضرات جاهزة', 'محاضرة جاهزة'],
    cardTile: ['كارت مراجعة', 'كارتين مراجعة', 'كروت مراجعة', 'كارت مراجعة'],
    qTile: ['سؤال', 'سؤالين', 'أسئلة', 'سؤال'],
    dayTile: ['يوم واحد للامتحان', 'يومين للامتحان', 'أيام للامتحان', 'يوم للامتحان']
};

function nAr(v, key) {
    const f = AR_FORMS[key] || AR_FORMS.q;
    const num = Number(v) || 0;
    if (num === 1) return f[0];
    if (num === 2) return f[1];
    if (num >= 3 && num <= 10) return num + ' ' + f[2];
    return num + ' ' + f[3];
}

function nLabel(v, key) {
    const f = AR_FORMS[key] || AR_FORMS.q;
    const num = Number(v) || 0;
    if (num === 1) return f[0];
    if (num === 2) return f[1];
    if (num >= 3 && num <= 10) return f[2];
    return f[3];
}

function qCountAr(n) { return nAr(n, 'q'); }
function lecCountAr(n) { return nAr(n, 'lec'); }

function planTasks() {
    const out = [];
    state.lectures.filter((l) => l.status === 'ready').forEach((l) => {
        const d = l.data || {};
        (d.key_points || []).forEach((p, i) => out.push({
            key: l.id + ':p' + i,
            lecture: l.title,
            kind: 'نقطة',
            text: (p.term || '') + ' — ' + (p.explanation || ''),
        }));
        (d.flashcards || []).forEach((c, i) => out.push({
            key: l.id + ':c' + i,
            lecture: l.title,
            kind: 'كارت',
            text: (c.q || '') + ' ← ' + (c.a || ''),
        }));
    });
    return out;
}

function planDaysLeft() {
    if (!state.plan.examDate) return null;
    const t = new Date();
    t.setHours(0, 0, 0, 0);
    const ex = new Date(state.plan.examDate + 'T00:00:00');
    if (isNaN(ex.getTime())) return null;
    return Math.round((ex - t) / 86400000);
}

/* ---------- الرئيسية: مصدر واحد لكل الأرقام ---------- */
function readyLectures() {
    return (state.lectures || []).filter((l) => l && l.status === 'ready');
}
function lecCounts(l) {
    const d = (l && l.data) || {};
    return {
        pts: Array.isArray(d.key_points) ? d.key_points.length : 0,
        cards: Array.isArray(d.flashcards) ? d.flashcards.length : 0,
        qs: Array.isArray(d.questions) ? d.questions.length : 0,
    };
}
function lecTitle(l) {
    const d = (l && l.data) || {};
    const ar = String((l && l.titleAr) || d.title_ar || '').trim();
    return ar || String((l && l.title) || 'محاضرة');
}
function greeting() {
    const h = new Date().getHours();
    if (h < 5) return 'لسه صاحي';
    if (h < 12) return 'صباح الخير';
    if (h < 17) return 'نهارك سعيد';
    return 'مساء الخير';
}
function dashPeriodRange(p) {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (p === 'week') return start - 6 * 86400000;
    if (p === 'month') return start - 29 * 86400000;
    return start;
}
function dashPeriodLabel(p) {
    if (p === 'day') return 'النهارده';
    if (p === 'month') return 'آخر 30 يوم';
    return 'آخر 7 أيام';
}
function dashStats(period) {
    const ready = readyLectures();
    const from = dashPeriodRange(period);
    const inP = ready.filter((l) => Number(l.createdAt || 0) >= from);
    const total = (list) => list.reduce((n, l) => {
        const c = lecCounts(l);
        return { lec: n.lec + 1, cards: n.cards + c.cards, qs: n.qs + c.qs };
    }, { lec: 0, cards: 0, qs: 0 });
    const tasks = planTasks();
    const done = tasks.filter((t) => state.plan.done[t.key]).length;
    return {
        all: total(ready),
        per: total(inP),
        tasks: tasks.length,
        done,
        pct: tasks.length ? Math.round((done / tasks.length) * 100) : 0,
        days: planDaysLeft(),
    };
}

/* عنوان عربي قصير للمحاضرات القديمة: مرة واحدة لكل محاضرة */
const LS_RETITLE = 'doctory.retitle.v1';
let retitleRan = false;
function retitleTried() {
    try { return JSON.parse(localStorage.getItem(LS_RETITLE) || '{}') || {}; } catch (e) { return {}; }
}
function retitleMark(id) {
    const t = retitleTried();
    t[id] = 1;
    try { localStorage.setItem(LS_RETITLE, JSON.stringify(t)); } catch (e) { /* ignore */ }
}
async function backfillTitles() {
    if (retitleRan) return;
    retitleRan = true;
    const tried = retitleTried();
    const todo = readyLectures().filter((l) => !l.demo && !l.titleAr && !tried[l.id] && ((l.data && (l.data.summary || (l.data.key_points || []).length))));
    for (const l of todo.slice(0, 8)) {
        try {
            const out = await callApi('/retitle', {
                title: String(l.title || ''),
                summary: String((l.data || {}).summary || '').slice(0, 900),
                points: ((l.data || {}).key_points || []).slice(0, 6).map((p) => String((p.term || '') + ': ' + (p.explanation || '')).slice(0, 160)),
            });
            const t = String((out && out.title_ar) || '').trim();
            retitleMark(l.id);
            if (t) {
                l.titleAr = t;
                saveLectures();
                if (state.route.name === 'home' || state.route.name === 'library') render();
            }
        } catch (e) {
            break;
        }
    }
}

function loadLectures() {
    try {
        const raw = localStorage.getItem(LS_LECTURES);
        state.lectures = raw ? JSON.parse(raw) : [];
    } catch (e) { state.lectures = []; }
    // لو الصفحة اتقفلت أو اتعملها reload والمحاضرة لسه "بتتفّرغ"، منسيبها معلقة للأبد:
    // بنحوّلها لحالة فيها زرار «جرّب تاني»، والتسجيل نفسه محفوظ على الجهاز.
    // Existing installs may have saved the older demo. Keep the user's review history and timestamps.
    const sample = state.lectures.find((l) => l?.demo && l.id === 'demo-1');
    if (sample) {
        const updated = demoLecture();
        sample.titleAr = updated.titleAr;
        sample.data = updated.data;
    }
    let recovered = false;
    state.lectures.forEach((l) => {
        if (l && l.status === 'processing') {
            // لو فيه أجزاء خلصت قبل ما الصفحة تتقفل، بنكمّل من اللي بعدها بدل ما نبدأ من الأول.
            if (l.up && l.up.part > 0 && l.up.part < l.up.parts) {
                l.status = 'paused';
                l.error = 'الرفع وقف عند الجزء ' + l.up.part + ' من ' + l.up.parts + '. التسجيل محفوظ على جهازك — دوس «كمّل الرفع» وهيكمّل من الجزء ' + (l.up.part + 1) + '.';
            } else {
                l.status = 'error';
                l.error = 'التفريغ وقف في النص (يمكن الصفحة اتقفلت أو النت قطع). التسجيل محفوظ على جهازك — دوس «جرّب تاني».';
            }
            recovered = true;
        }
    });
    if (recovered) saveLectures();
    state.lectures.filter((l) => l && l.status === 'queued' && l.qjob).forEach((l) => pollQueue(l));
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
        titleAr: 'محاضرة تجريبية: التخدير الموضعي',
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
                { q: 'إيه الفرق بين النوعين دول؟\nالتخدير السطحي (topical anesthesia)\nوالتخدير الناحي (regional anesthesia)', a: 'التخدير السطحي بيتحط على السطح من غير حقن.\nفي التخدير الناحي، المخدّر بيتحقن جنب العصب عشان يخدّر مساحة أكبر.' },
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

/* ---------------- backend ---------------- */

const PROMPT = `أنت مساعد مذاكرة لطالب جامعي مصري. هتستقبل نص محاضرة مفروغ من تسجيل، والمطلوب تحوّله لمادة مذاكرة.

قواعد اللغة (مهمة جدًا):
- الشرح كله بالعامية المصرية البسيطة، زي ما طالب بيشرح لزميله.
- المصطلح العلمي أو الإنجليزي يفضل إنجليزي زي ما هو جوه النص العربي (مثال: الـ local anesthesia بيمنع الإحساس عن طريق الـ sodium channels).
- ممنوع تعرّب المصطلحات، وممنوع تكتب شرح إنجليزي كامل.
- لو النص فيه كلام إنجليزي، سيبه إنجليزي زي ما هو.

قواعد المحتوى:
- اشتغل على اللي في النص بس. متضيفش معلومات من بره.
- أي مادة وأي كلية، متفتكرش إن المحاضرة طب أو صيدلة.
- الأرقام والأسماء اللي مش واضحة، اكتبها وحط جنبها (راجعها).

المخرجات (JSON بس، من غير أي كلام حواليه):
- title: عنوان قصير بالعربي.
- summary: ملخص من 4 لـ 8 سطور بنفس أسلوب الشرح.
- key_points: من 6 لـ 12 نقطة، كل نقطة term (المصطلح الإنجليزي) و explanation (شرح بالمصري).
- flashcards: من 8 لـ 16 كارت، q و a.
- questions: من 6 لـ 12 سؤال، q و options (4) و answer_index (رقم من صفر) و why.
- transcript: النص منظم في فقرات، بالمصري اللي اتقال، والمصطلحات إنجليزي.`;

const DEVICE_KEY = 'doctory.device.v1';

function deviceId() {
    let id = '';
    try { id = localStorage.getItem(DEVICE_KEY) || ''; } catch (e) { /* ignore */ }
    if (!id) {
        id = 'd' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-6);
        try { localStorage.setItem(DEVICE_KEY, id); } catch (e) { /* ignore */ }
    }
    return id;
}

function apiError(status, detail) {
    if (status === 429) return detail || 'وصلت لحد الاستخدام النهارده. الحد بيرجع بكرة.';
    if (status === 413) return 'التسجيل كبير. سجّل المحاضرة على أجزاء أقصر.';
    if (status === 503) return 'الخدمة مشغولة دلوقتي. جرّب بعد شوية.';
    if (status >= 500) return 'الخدمة مش متاحة دلوقتي. جرّب بعد شوية.';
    return detail || ('حصل خطأ (' + status + '). جرّب تاني.');
}

async function callApi(path, body, mime) {
    const headers = mime
        ? { 'Content-Type': 'application/octet-stream', 'X-Device': deviceId(), 'X-Mime': mime }
        : { 'Content-Type': 'application/json' };
    const opts = {
        method: 'POST',
        headers,
        cache: 'no-store',
        body: mime ? body : JSON.stringify(Object.assign({ device: deviceId() }, body)),
    };
    let res;
    try {
        res = await fetch(API_BASE + path, opts);
    } catch (e1) {
        await new Promise((r) => setTimeout(r, 1200));
        try {
            res = await fetch(API_BASE + path, opts);
        } catch (e2) {
            const nm = (e2 && e2.name) || 'خطأ';
            throw new Error('مش قادر أوصل للسيرفر. اتأكد من النت وجرّب تاني. (' + nm + ')');
        }
    }
    let json = null;
    try { json = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok) throw new Error(apiError(res.status, json && json.error));
    if (!json) throw new Error('الخدمة مش متاحة دلوقتي. جرّب بعد شوية.');
    return json;
}


/* الطالب بيتفرج على إعلان، والسيرفر هو اللي بيزود المحاضرة — مش المتصفح. */
function loadMonetagZone() {
    if (!AD_ZONE) return;
    const old = document.getElementById('monetag-zone');
    if (old) old.remove();
    const sc = document.createElement('script');
    sc.id = 'monetag-zone';
    sc.src = AD_VIGNETTE_SRC;
    sc.dataset.zone = AD_ZONE;
    document.body.appendChild(sc);
}

async function watchAdForBonus() {
    if (state.ad.busy) return;
    state.ad = { busy: true, nonce: '', left: 0, error: '' };
    render();
    try {
        const res = await fetch(API_BASE + '/ad-start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ device: deviceId() }),
        });
        const out = await res.json().catch(() => null);
        if (!res.ok || !out || !out.nonce) {
            state.ad = { busy: false, nonce: '', left: 0, error: (out && out.error) || 'مش قادر أفتح إعلان دلوقتي.' };
            render();
            return;
        }
        const wait = Math.max(5, Number(out.wait) || 15);
        state.ad = { busy: false, nonce: out.nonce, left: wait, error: '', loading: true };
        render();
        // بنستنى الإعلان يظهر جوه الصفحة الأول. لو مظهرش، مش بنزود محاضرة.
        const before = document.querySelectorAll('iframe').length;
        loadMonetagZone();
        const asked = Date.now();
        const probe = setInterval(() => {
            if (document.querySelectorAll('iframe').length > before) {
                clearInterval(probe);
                state.ad.loading = false;
                render();
                startAdCountdown(wait);
            } else if (Date.now() - asked > 9000) {
                clearInterval(probe);
                state.ad = { busy: false, nonce: '', left: 0, error: 'مفيش إعلان متاح دلوقتي. جرّب تاني بعد شوية.' };
                render();
            }
        }, 500);
    } catch (e) {
        state.ad = { busy: false, nonce: '', left: 0, error: 'مش قادر أفتح إعلان دلوقتي. جرّب تاني.' };
        render();
    }
}

function startAdCountdown(wait) {
    const started = Date.now();
    const tick = setInterval(() => {
        const left = Math.max(0, wait - Math.floor((Date.now() - started) / 1000));
        state.ad.left = left;
        if (left === 0) {
            clearInterval(tick);
            claimAdBonus();
        } else if (document.getElementById('ad-left')) {
            document.getElementById('ad-left').textContent = String(left);
        }
    }, 1000);
}

async function claimAdBonus() {
    const nonce = state.ad.nonce;
    if (!nonce) return;
    try {
        const res = await fetch(API_BASE + '/bonus', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ device: deviceId(), nonce }),
        });
        const out = await res.json().catch(() => null);
        if (!res.ok || !out || out.error) {
            state.ad = { busy: false, nonce: '', left: 0, error: (out && out.error) || 'مش قادر أتأكد من الإعلان.' };
            render();
            return;
        }
        state.ad = { busy: false, nonce: '', left: 0, error: '' };
        toast('اتفتحتلك محاضرة زيادة');
        await refreshQuota();
        render();
    } catch (e) {
        state.ad = { busy: false, nonce: '', left: 0, error: 'مش قادر أتأكد من الإعلان. جرّب تاني.' };
        render();
    }
}

async function getQuota() {
    try {
        const res = await fetch(API_BASE + '/quota?device=' + encodeURIComponent(deviceId()));
        if (!res.ok) return null;
        const q = await res.json();
        return q && typeof q.used === 'number' ? q : null;
    } catch (e) { return null; }
}

async function refreshQuota() {
    const q = await getQuota();
    if (!q) return;
    state.quota = q;
    // A quota response must not replace inputs on an unrelated screen.
    if (state.route.name === 'home' || (state.route.name === 'settings' && !$app.contains(document.activeElement))) render();
}

function uploadDock() {
    const u = state.upload;
    if (!u || !u.busy) return '';
    return `<div class="up-dock">
        <div class="row" style="justify-content:space-between;align-items:center">
            <span class="small bold">${esc(u.stage || 'بيرفع الصوت')}${u.parts ? ' · جزء ' + (u.part || 1) + ' من ' + u.parts : ''}</span>
            <span class="small muted">${u.pct || 0}%</span>
        </div>
        <div class="progress" style="margin-top:6px"><i style="width:${Math.max(3, Math.min(100, u.pct || 3))}%"></i></div>
        <div class="small muted" style="margin-top:6px">الرفع شغال في الخلفية — تقدر تتنقل في التطبيق عادي.</div>
    </div>`;
}

function renderUpload() {
    const u = state.upload || { pct: 0, stage: '' };
    const bar = document.getElementById('up-bar');
    const txt = document.getElementById('up-txt');
    if (bar) bar.style.width = Math.max(3, Math.min(100, u.pct || 0)) + '%';
    if (txt) txt.textContent = (u.stage || '') + (u.parts ? ' · جزء ' + (u.part || 1) + ' من ' + u.parts : '') + (u.pct ? ' · ' + u.pct + '%' : '');
}

/* رفع بالقطع مع نسبة تقدّم حقيقية */
let uploadDur = 0;

function xhrUpload(blob, mime, sid, onProgress, jobId, partNo) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', API_BASE + '/transcribe', true);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.setRequestHeader('X-Device', deviceId());
        xhr.setRequestHeader('X-Mime', mime);
        if (sid) xhr.setRequestHeader('X-Sid', sid);
        if (jobId) xhr.setRequestHeader('X-Job', jobId);
        if (partNo) xhr.setRequestHeader('X-Part', String(partNo));
        xhr.setRequestHeader('X-Dur', String(uploadDur || 0));
        xhr.timeout = 150000; // أقصى وقت للجزء الواحد — بعد كده بنقول للطالب بصراحة بدل ما يفضل معلق
        xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
        xhr.onload = () => {
            let j = null;
            try { j = JSON.parse(xhr.responseText); } catch (e) { j = null; }
            if (xhr.status >= 200 && xhr.status < 300 && j) resolve(j);
            else if (xhr.status === 413) reject(new Error('الجزء اللي بيرفع كبير على السيرفر. جرّب ملف أصغر.'));
            else if (j && j.error) reject(new Error(j.error));
            else reject(new Error(apiError(xhr.status, null)));
        };
        xhr.onerror = () => reject(new Error('الرفع قطع. اتأكد من النت وجرّب تاني.'));
        xhr.ontimeout = () => reject(new Error('الرفع بطيء أوي والنت قطع في النص. جرّب على واي فاي، أو سجّل المحاضرة من التطبيق بدل رفع ملف كبير.'));
        xhr.send(blob);
    });
}

function wavBlob(audioBuffer) {
    const ch = audioBuffer.getChannelData(0);
    const len = ch.length;
    const ab = new ArrayBuffer(44 + len * 2);
    const v = new DataView(ab);
    const wr = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
    wr(0, 'RIFF'); v.setUint32(4, 36 + len * 2, true); wr(8, 'WAVE'); wr(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    wr(36, 'data'); v.setUint32(40, len * 2, true);
    let o = 44;
    for (let i = 0; i < len; i++) {
        const x = Math.max(-1, Math.min(1, ch[i]));
        v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true);
        o += 2;
    }
    return new Blob([ab], { type: 'audio/wav' });
}

async function sliceToWav(buf, start, dur) {
    const rate = 16000;
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(dur * rate)), rate);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start(0, start, dur);
    const rendered = await off.startRendering();
    return wavBlob(rendered);
}

/* الملفات الكبيرة: بنقسّمها ٥ دقايق ونفرّغها جزء ورا جزء */
async function transcribeInParts(blob, lec) {
    if (lec && lec.durationSec && lec.durationSec > MAX_AUDIO_SEC) {
        lec.status = 'error';
        lec.error = 'المحاضرة أطول من ' + fmtLimit() + '. قسّمها لجزئين وارفع كل جزء لوحده.';
        saveLectures();
        render();
        return;
    }
    const fileHash = await sha256Hex(blob);
    const cachedText = await cacheGet('tr:' + fileHash);
    if (cachedText && cachedText.length > 40) {
        lec.rawText = cachedText;
        const data = await analyzeText(cachedText);
        data.transcript = cachedText;
        lec.data = data;
        lec.status = 'ready';
        saveLectures();
        render();
        toast('الملف ده اتفرّغ قبل كده — استخدمنا التفريغ المحفوظ.');
        return;
    }
    uploadDur = (lec && lec.durationSec) || 0;
    state.upload = { busy: true, pct: 2, stage: 'بجهّز الصوت', parts: 0, part: 0 };
    render();
    let buf = null;
    try {
        const ab = await blob.arrayBuffer();
        const Ctx = window.AudioContext || window.webkitAudioContext;
        const ctx = new Ctx();
        buf = await ctx.decodeAudioData(ab);
        try { await ctx.close(); } catch (e) { /* ignore */ }
    } catch (e) {
        throw new Error('مش قادر أقرأ الملف ده على الموبايل (ممكن يكون كبير أوي أو صيغة مش مدعومة). سجّل المحاضرة من التطبيق، أو قسّم الملف جزئين.');
    }
    const SLICE = 60; // دقيقة للجزء: أسرع وأثبت على النت البطيء
    const parts = Math.max(1, Math.ceil(buf.duration / SLICE));
    // استكمال: لو الأجزاء اللي فاتت محفوظة على المحاضرة، بنبدأ من اللي بعدها.
    const saved = (lec && lec.up && lec.up.parts === parts && lec.up.part > 0) ? lec.up : null;
    const jobId = (saved && saved.job) || ('job-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    let text = saved ? (saved.text || '') : '';
    let sid = saved ? (saved.sid || '') : '';
    const firstPart = saved ? Math.min(saved.part, parts) : 0;
    state.upload = { busy: true, pct: Math.round((firstPart / parts) * 100), stage: firstPart ? 'بيكمّل من الجزء ' + (firstPart + 1) : 'بفرّغ الصوت', parts, part: firstPart + 1 };
    render();
    for (let i = firstPart; i < parts; i++) {
        const start = i * SLICE;
        const dur = Math.min(SLICE, buf.duration - start);
        const wav = await sliceToWav(buf, start, dur);
        state.upload.part = i + 1;
        renderUpload();
        const onPr = (pr) => {
            state.upload.pct = Math.round(((i + pr) / parts) * 100);
            renderUpload();
        };
        let out = null;
        try {
            out = await xhrUpload(wav, 'audio/wav', sid, onPr, jobId, i);
        } catch (e1) {
            // محاولة تانية للجزء نفسه قبل ما نقول للطالب إن الرفع فشل
            state.upload.stage = 'بيعيد الجزء ' + (i + 1);
            renderUpload();
            await new Promise((r) => setTimeout(r, 2000));
            out = await xhrUpload(wav, 'audio/wav', sid, onPr, jobId, i);
        }
        if (out.queued) {
            if (lec) { lec.qjob = out.jobId || jobId; lec.up = { sid, job: jobId, part: i, parts, text, at: Date.now() }; saveLectures(); }
            const qe = new Error('queued');
            qe.queued = true;
            qe.jobId = out.jobId || jobId;
            qe.jobKey = out.jobKey || '';
            if (lec && out.jobKey) { lec.qkey = out.jobKey; saveLectures(); }
            throw qe;
        }
        if (out.sid) sid = out.sid;
        if (out.text) text += (text ? '\n' : '') + out.text.trim();
        // بنحفظ بعد كل جزء: لو الصفحة اتقفلت هنا، بنكمّل من اللي بعده.
        if (lec) {
            lec.up = { sid, job: jobId, part: i + 1, parts, text, at: Date.now() };
            saveLectures();
        }
    }
    if (lec) { lec.up = null; saveLectures(); }
    return text;
}

async function transcribe(blob, lec) {
    const MAX_ONE = 18 * 1024 * 1024;
    if (blob.size > 150 * 1024 * 1024) {
        throw new Error('الملف كبير أوي (أكتر من 150 ميجا). قسّمه جزئين أو سجّل من التطبيق.');
    }
    let text = '';
    if (blob.size > MAX_ONE) {
        text = await transcribeInParts(blob, lec);
    } else {
        state.upload = { busy: true, pct: 0, stage: 'بيرفع الصوت', parts: 0, part: 0 };
        render();
        const out = await xhrUpload(blob, blob.type || 'audio/webm', '', (pr) => {
            state.upload.pct = Math.round(pr * 100);
            renderUpload();
        });
        if (out && out.queued) {
            const qe = new Error(out.message || 'طلبك في الطابور، جاهز خلال ساعات.');
            qe.queued = true;
            qe.jobId = out.jobId || out.queueId || '';
            qe.jobKey = out.jobKey || '';
            if (lec && out.jobKey) { lec.qkey = out.jobKey; saveLectures(); }
            throw qe;
        }
        text = out.text || '';
    }
    if (!text) throw new Error('التفريغ رجع فاضي. جرّب تسجيل أوضح.');
    return text;
}

const queueTimers = {};
async function pollQueue(lec) {
    if (!lec || !lec.qjob) return;
    if (queueTimers[lec.id]) return;
    const tick = async () => {
        let st = null;
        try {
            const r = await fetch(API_BASE + '/queue?id=' + encodeURIComponent(lec.qjob) + (lec.qkey ? '&k=' + encodeURIComponent(lec.qkey) : ''));
            st = await r.json();
        } catch (e) { st = null; }
        if (st && st.state === 'ready' && st.text) {
            clearInterval(queueTimers[lec.id]);
            delete queueTimers[lec.id];
            lec.qparts = null;
            lec.qstate = '';
            try {
                state.upload = { busy: true, pct: 97, stage: 'بيحلّل المحاضرة', parts: 0, part: 0 };
                render();
                const data = await analyzeText(st.text);
                if (!data.transcript) data.transcript = st.text;
                lec.data = data;
                lec.title = data.title || lec.title;
                lec.status = 'ready';
                lec.up = null;
                saveLectures();
                render();
                toast('محاضرتك خرجت من الطابور وجهزت');
            } catch (e) {
                lec.status = 'error';
                lec.error = (e && e.message) || 'حصل خطأ بعد الطابور.';
                saveLectures();
                render();
            } finally {
                state.upload = { busy: false, pct: 0, stage: '', parts: 0, part: 0 };
                render();
            }
            return;
        }
        if (st && st.state === 'failed') {
            clearInterval(queueTimers[lec.id]);
            delete queueTimers[lec.id];
            lec.qstate = 'failed';
            lec.qmsg = 'التفريغ مقدرش يكمل بعد ٣ محاولات. الصوت محفوظ عندنا — اضغط «جرّب تاني» وهنحاول تاني من غير ما ترفع تاني.';
            saveLectures();
            render();
            return;
        }
        if (st && typeof st.done === 'number' && st.parts) {
            lec.qdone = st.done;
            lec.qparts = st.parts;
            saveLectures();
            if (state.route.name === 'lecture' && state.route.id === lec.id) render();
        }
    };
    await tick();
    if (!lec.qjob) return;
    queueTimers[lec.id] = setInterval(tick, 30000);
}

const MAX_RECORD_MIN = 15;
const MAX_AUDIO_SEC = MAX_RECORD_MIN * 60;

function fmtLimit() { return nAr(MAX_RECORD_MIN, 'min'); }

async function sha256Hex(input) {
    try {
        const data = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(await input.arrayBuffer());
        const buf = await crypto.subtle.digest('SHA-256', data);
        return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { return ''; }
}

/* كاش على الجهاز: نفس الملف أو نفس النص مايتحلّلش مرتين ولا ياخد من الحد اليومي */
async function cacheGet(key) {
    if (!key) return null;
    try {
        const raw = await idbGet('cache:' + key);
        if (!raw) return null;
        const obj = JSON.parse(await raw.text());
        if (!obj || !obj.t || Date.now() - obj.t > 30 * 86400000) return null;
        return obj.v;
    } catch (e) { return null; }
}

async function cachePut(key, value) {
    if (!key) return;
    try { await idbPut('cache:' + key, new Blob([JSON.stringify({ t: Date.now(), v: value })], { type: 'application/json' })); } catch (e) { /* ignore */ }
}

async function analyzeText(transcript, slides) {
    let payload = String(transcript || '');
    if (slides && slides.length) {
        const block = '\n\n[سلايدات المحاضرة من ملف الـPDF — استخدمها مع النص في الملخص والكروت والأسئلة]\n'
            + slides.map((p) => '[سلايد ' + p.n + '] ' + String(p.text || '')).join('\n');
        payload = (payload + block).slice(0, 118000);
    }
    const ck = await sha256Hex(payload);
    const hit = await cacheGet('an:' + ck);
    if (hit && hit.summary) return hit;
    const out = await callApi('/analyze', { transcript: payload });
    if (out && out.queued) {
        const qe = new Error(out.message || 'طلبك في الطابور، جاهز خلال ساعات.');
        qe.queued = true;
        qe.queueId = out.queueId || '';
        throw qe;
    }
    const d = out.data;
    if (d && d.summary) cachePut('an:' + ck, d);
    if (!d || !d.summary) throw new Error('الصوت مش واضح كفاية. سجّل تاني في مكان أهدى أو قرّب الموبايل من الدكتور.');
    return d;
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
                year: normYear(state.settings.year),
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
        state.rec.limitTimer = setTimeout(() => {
            try {
                if (state.rec && state.rec.rec && state.rec.rec.state !== 'inactive') {
                    toast('وصلت لحد ' + fmtLimit() + ' — بنحفظ التسجيل دلوقتي.');
                    state.rec.rec.stop();
                }
            } catch (e) { /* ignore */ }
        }, MAX_AUDIO_SEC * 1000);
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

let wakeLock = null;
async function keepAwake(on) {
    try {
        if (on) {
            if ('wakeLock' in navigator && !wakeLock) {
                wakeLock = await navigator.wakeLock.request('screen');
                wakeLock.addEventListener('release', () => { wakeLock = null; });
            }
        } else if (wakeLock) {
            await wakeLock.release();
            wakeLock = null;
        }
    } catch (e) { /* مش كل المتصفحات بتدعمها */ }
}

async function processLecture(id, opts) {
    const resume = !!(opts && opts.resume);
    const lec = state.lectures.find((l) => l.id === id);
    if (!lec) return;
    if (!resume) lec.up = null;
    lec.status = 'processing';
    lec.error = '';
    state.upload = { busy: true, pct: resume && lec.up ? Math.round((lec.up.part / Math.max(1, lec.up.parts)) * 100) : 0, stage: resume ? 'بيكمّل الرفع' : 'بجهّز الملف', parts: (lec.up && lec.up.parts) || 0, part: (lec.up && lec.up.part) || 0 };
    saveLectures();
    render();
    await keepAwake(true);
    try {
        const blob = await idbGet(id);
        if (!blob) throw new Error('ملف التسجيل مش موجود على الجهاز.');
        let text = await transcribe(blob, lec);
        // تصحيح المصطلحات: بنرجّع الإنجليزي اللي التفريغ كتبه بحروف عربي.
        state.upload = { busy: true, pct: 95, stage: 'بيصحّح المصطلحات', parts: 0, part: 0 };
        render();
        try {
            const fx = await callApi('/fixterms', { text });
            if (fx && fx.text && fx.text !== text) { lec.rawText = text; text = fx.text; }
        } catch (e) { /* التصحيح مش أساسي: لو وقع بنكمّل بالنص الأصلي */ }
        state.upload = { busy: true, pct: 96, stage: 'بيحلّل المحاضرة', parts: 0, part: 0 };
        render();
        const data = await analyzeText(text);
        if (!data.transcript) data.transcript = text;
        lec.data = data;
        lec.title = data.title || lec.title;
        lec.status = 'ready';
        if (state.settings.autoDeleteAudio) await idbDel(id);
        saveLectures();
        render();
        toast('المحاضرة جاهزة');
        refreshQuota();
    } catch (err) {
        if (err && err.queued) {
            lec.status = 'queued';
            lec.qjob = err.jobId || lec.qjob || '';
            lec.qmsg = err.message || 'طلبك في الطابور، جاهز خلال ساعات.';
            lec.error = '';
            saveLectures();
            if (lec.qjob) pollQueue(lec); else render();
            return;
        }
        // لو الأجزاء اللي خلصت متسجلة، الحالة بتبقى «رفع ناقص» عشان يكمّل من مكانه.
        if (lec.up && lec.up.part > 0 && lec.up.part < lec.up.parts) {
            lec.status = 'paused';
            lec.error = 'الرفع وقف عند الجزء ' + lec.up.part + ' من ' + lec.up.parts + '. ' + ((err && err.message) || '');
        } else {
            lec.status = 'error';
            lec.error = (err && err.message) || 'حصل خطأ.';
        }
        saveLectures();
        render();
    } finally {
        state.upload = { busy: false, pct: 0, stage: '', parts: 0, part: 0 };
        await keepAwake(false);
        render();
    }
}

function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    return new Promise((resolve, reject) => {
        const sc = document.createElement('script');
        sc.src = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
        sc.onload = () => {
            if (!window.pdfjsLib) { reject(new Error('قارئ الـ PDF مش اتحمّل.')); return; }
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
            resolve(window.pdfjsLib);
        };
        sc.onerror = () => reject(new Error('مش قادر أحمّل قارئ الـ PDF. اتأكد من النت وجرّب تاني.'));
        document.head.appendChild(sc);
    });
}

async function processPdf(file) {
    if (!file) return;
    if (needYear()) { askYear('pdf', file); return; }
    const id = uid();
    const lecture = {
        id,
        createdAt: Date.now(),
        title: file.name.replace(/\.[^.]+$/, '') || 'ملف',
        subject: state.settings.faculty || '',
        year: normYear(state.settings.year),
        durationSec: 0,
        status: 'processing',
        bytes: file.size,
        data: null,
        error: '',
        kind: 'pdf',
    };
    state.lectures.unshift(lecture);
    saveLectures();
    state.route = { name: 'lecture', id, tab: 'summary' };
    location.hash = '#/lecture/' + id;
    render();
    try {
        const pdfjs = await loadPdfJs();
        const buf = await file.arrayBuffer();
        try { await idbPut(id + '.pdf', new Blob([buf], { type: 'application/pdf' })); lecture.hasPdf = true; } catch (e) { /* ignore */ }
        const doc = await pdfjs.getDocument({ data: buf }).promise;
        const pages = Math.min(doc.numPages, 40);
        let out = '';
        const pageList = [];
        for (let i = 1; i <= pages; i++) {
            const page = await doc.getPage(i);
            const tc = await page.getTextContent();
            const ptxt = tc.items.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
            out += ptxt + '\n';
            const firstLine = (ptxt.split(/[.!?\n]/)[0] || '').slice(0, 90).trim();
            pageList.push({ n: i, title: firstLine || ('Slide ' + i), text: ptxt });
        }
        out = out.replace(/\s+/g, ' ').trim();
        if (out.length < 80) throw new Error('الملف ده مش فيه نص كفاية (غالبًا صور ممسوحة). ارفع PDF فيه نص، أو سجّل المحاضرة بالصوت.');
        await callApi('/use', {});
        const data = await analyzeText(out.slice(0, 80000), pageList);
        data.transcript = out;
        data.pages = pageList;
        lecture.data = data;
        lecture.title = data.title || lecture.title;
        lecture.status = 'ready';
        saveLectures();
        render();
        toast('الملف اتشرح');
        refreshQuota();
    } catch (err) {
        lecture.status = 'error';
        lecture.error = (err && err.message) || 'حصل خطأ.';
        saveLectures();
        render();
    }
}

async function processFile(file) {
    if (!file) return;
    if (needYear()) { askYear('file', file); return; }
    const id = uid();
    await idbPut(id, file).catch(() => {});
    const lecture = {
        id,
        createdAt: Date.now(),
        title: file.name.replace(/\.[^.]+$/, '') || 'محاضرة من ملف',
        subject: state.settings.faculty || '',
        year: normYear(state.settings.year),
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
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.2c2.6-.9 5.2-.9 8 0v14c-2.8-.9-5.4-.9-8 0z"/><path d="M20 5.2c-2.6-.9-5.2-.9-8 0v14c2.8-.9 5.4-.9 8 0z"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.4"/><path d="m16 16 4 4"/></svg>',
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
        <button class="${active === 'library' ? 'active' : ''}" data-action="nav" data-to="library">${ICONS.book}<span>المكتبة</span></button>
        <button class="${active === 'search' ? 'active' : ''}" data-action="nav" data-to="search">${ICONS.search}<span>بحث</span></button>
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
    if (lec.status === 'paused') return '<span class="pill amber">رفع ناقص</span>';
    if (lec.status === 'queued') return '<span class="pill amber">في الطابور</span>';
    if (lec.status === 'needs-key') return '<span class="pill grey">مستنية</span>';
    if (lec.status === 'error') return '<span class="pill red">في مشكلة</span>';
    return '<span class="pill grey">لسه</span>';
}

function viewHome() {
    const ready = readyLectures().slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const period = state.ui.dashPeriod || 'week';
    const st = dashStats(period);
    const name = String(state.settings.name || '').trim();
    const initial = name ? name.slice(0, 1) : 'د';
    const from = dashPeriodRange(period);
    const stale = staleLectures(STALE_DAYS);
    const staleIds = stale.map((x) => x.lec.id);
    const recent = ready.filter((l) => Number(l.createdAt || 0) >= from && staleIds.indexOf(l.id) === -1).slice(0, 4);
    const rows = recent.map((l) => {
        const c = lecCounts(l);
        return `<button class="dh-row" data-action="open" data-id="${l.id}">
            <span class="dh-row-ic">${c.pts}</span>
            <span class="dh-row-col">
                <span class="dh-row-t">${rich(lecTitle(l))}</span>
                <span class="dh-row-m">${nAr(c.pts, 'pt')} · ${nAr(c.cards, 'card')} · ${nAr(c.qs, 'q')}</span>
            </span>
            <span class="dh-chev">›</span>
        </button>`;
    }).join('');

    const C = 263.9;
    const pct = st.pct;
    const off = C * (1 - Math.min(100, Math.max(0, pct)) / 100);
    let heroSub;
    if (!st.tasks) heroSub = 'لسه مفيش مهام. سجّل محاضرة والخطة هتتعمل لوحدها.';
    else if (!st.done) heroSub = 'فاضل ' + nAr(st.tasks, 'task') + ' في الخطة. خلّص واحدة والرقم بيتحرك.';
    else heroSub = 'خلصت ' + st.done + ' من ' + nAr(st.tasks, 'task') + (st.days === null ? '' : ' · فاضل ' + daysAr(st.days) + ' للامتحان');
    const srsOv = srsOverview();
    const todayN = todayReview();
    const todayTotal = todayN.cardsDue + todayN.mistakesDue;
    const todayLabel = todayTotal
        ? 'مراجعة النهارده · ' + [todayN.cardsDue ? nAr(todayN.cardsDue, 'cardS') : '', todayN.mistakesDue ? nAr(todayN.mistakesDue, 'missS') : ''].filter(Boolean).join(' + ')
        : (todayN.cardsFresh ? 'ابدأ مراجعة الكروت' : '');
    const srsChip = todayLabel ? `<button class="dh-chip" data-action="today-start">${todayLabel}</button>` : '';
    const mk = mistakeStats();
    const mixedChip = mixedPool().length >= 4 ? '<button class="dh-chip" data-action="nav" data-to="mixed">امتحان شامل</button>' : '';
    const bankChip = `<button class="dh-chip" data-action="nav" data-to="bank">${mk.items.length ? 'بنك الأخطاء · ' + mk.items.length : 'بنك الأخطاء'}</button>`;
    const daysToExam = planDaysLeft();
    const cramChip = (mk.items.length && daysToExam !== null && daysToExam >= 0 && daysToExam <= 3)
        ? '<button class="dh-chip" data-action="nav" data-to="cram">ورقة آخر ليلة</button>' : '';
    const staleRows = stale.slice(0, 3).map((x) => {
        const days = Math.floor((Date.now() - x.last) / 86400000);
        return `
        <button class="dh-row" data-action="open" data-id="${x.lec.id}">
            <span class="dh-row-col">
                <span class="dh-row-t">${rich(lecTitle(x.lec))}<span class="dh-age">${daysAr(days)}</span></span>
            </span>
            <span class="dh-chev">›</span>
        </button>`;
    }).join('');
    const staleCard = stale.length ? `<div class="dh-cap"><span>ماتفتحتش من ${daysAr(STALE_DAYS)}</span><span>${stale.length}</span></div>${staleRows}` : '';

    const quotaLine = state.quota
        ? 'استخدامك النهارده: ' + state.quota.used + ' من ' + nAr(state.quota.limit, 'lec')
        : 'الحد المجاني بيتحسب أول ما تفرّغ محاضرة';

    return `
    <div class="screen dash">
        ${updateBanner()}
        <div class="dh-wrap">
            <div class="dh-head">
                <div>
                    <span class="dh-hello">${greeting()}${name ? '' : ' يا دكتور'}</span>
                    ${name ? `<span class="dh-name">${esc(name)}</span>` : ''}
                </div>
                <div class="dh-ava">${esc(initial)}</div>
            </div>

            <button class="dh-record" data-action="record">
                <span class="dh-rec-ic"><i></i></span>
                <span class="dh-rec-col">
                    <span class="dh-rec-t">سجّل محاضرة</span>
                    <span class="dh-rec-s">الشاشة ممكن تتقفل والتسجيل شغال</span>
                </span>
                <span class="dh-chev">›</span>
            </button>

            ${needYear() ? `<button class="dh-year" data-action="ask-year">
                <span class="dh-year-t">اختار فرقتك</span>
                <span class="dh-year-s">عشان فرقتك تبقى محفوظة مع محاضراتك، مرة واحدة بس</span>
                <span class="dh-chev">›</span>
            </button>` : ''}

            <div class="dh-hero">
                <div class="dh-ring">
                    <svg viewBox="0 0 100 100" aria-hidden="true">
                        <circle class="dh-ring-bg" cx="50" cy="50" r="42"></circle>
                        <circle class="dh-ring-fg" cx="50" cy="50" r="42" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"></circle>
                    </svg>
                    <span class="dh-ring-num">${pct}%</span>
                </div>
                <div class="dh-hero-col">
                    <span class="dh-hero-h">مهام الخطة</span>
                    <span class="dh-hero-s">${heroSub}</span>
                </div>
            </div>

            <div class="dh-cap"><span>أرقامك</span><span>${dashPeriodLabel(period)}</span></div>
            <div class="dh-grid">
                <div class="dh-tile t1"><span class="dh-n">${st.per.lec}</span><span class="dh-l">${nLabel(st.per.lec, 'lecTile')}</span></div>
                <div class="dh-tile t2"><span class="dh-n">${st.per.cards}</span><span class="dh-l">${nLabel(st.per.cards, 'cardTile')}</span></div>
                <div class="dh-tile t3"><span class="dh-n">${st.per.qs}</span><span class="dh-l">${nLabel(st.per.qs, 'qTile')}</span></div>
                <div class="dh-tile t4"><span class="dh-n">${st.days === null ? '—' : st.days}</span><span class="dh-l">${st.days === null ? 'حدّد تاريخ الامتحان' : nLabel(st.days, 'dayTile')}</span></div>
            </div>

            <div class="dh-chips">
                <button class="dh-chip" data-action="nav" data-to="plan">خطة المذاكرة</button>
                ${srsChip}
                ${cramChip}
                ${mixedChip}
                ${bankChip}
                <button class="dh-chip" data-action="nav" data-to="calc">حاسبة الفاينل</button>
                <button class="dh-chip" data-action="nav" data-to="exam">امتحان قديم</button>
            </div>

            ${staleCard}

            <div class="dh-cap"><span>آخر المحاضرات</span><button class="dh-more" data-action="nav" data-to="library">المكتبة</button></div>
            ${rows || `<div class="dh-empty">${ready.length ? 'المحاضرات اللي في الفترة دي كلها محتاجة فتح — شوف اللي فوق.' : 'لسه مفيش محاضرات في الفترة دي. اضغط «سجّل محاضرة» وابدأ.'}</div>`}

            <div class="dh-up">
                <button class="dh-up-btn" data-action="record">ارفع ملف صوت</button>
                <label class="dh-up-btn" style="position:relative;cursor:pointer">ارفع PDF
                    <input type="file" accept="application/pdf,.pdf" data-action="pick-pdf" aria-label="اختار PDF" style="position:absolute;width:1px;height:1px;opacity:0;overflow:hidden" />
                </label>
                <label class="dh-up-btn" style="position:relative;cursor:pointer">ملف صوت من الجهاز
                    <input type="file" accept="audio/*" data-action="pick-file" aria-label="اختار ملف صوت" style="position:absolute;width:1px;height:1px;opacity:0;overflow:hidden" />
                </label>
            </div>

            <div class="dh-quota">${quotaLine}</div>
            ${state.quota && state.quota.used >= state.quota.limit ? `<button class="dh-ad" data-action="watch-ad">اتفرج على إعلان وخد محاضرة كمان</button>` : ''}
        </div>

        <div class="dh-tabs">
            <button class="${period === 'day' ? 'on' : ''}" data-action="dash-period" data-p="day">النهارده</button>
            <button class="${period === 'week' ? 'on' : ''}" data-action="dash-period" data-p="week">الأسبوع</button>
            <button class="${period === 'month' ? 'on' : ''}" data-action="dash-period" data-p="month">الشهر</button>
        </div>
    </div>
    ${bottomNav('home')}`;
}

function viewRecordIdle() {
    return `${topbar('تسجيل محاضرة', 'home')}
    <div class="screen">
        <h1 class="title">سجّل محاضرة</h1>
        <p class="sub">دوس على الزرار وسيب الموبايل جانبك. أول ما توقف هتلاقي الملخص والنقط والكروت والأسئلة جاهزين.</p>
        <button class="record-card" data-action="record-idle">
            <span class="col">
                <strong>ابدأ التسجيل</strong>
                <span>الشاشة ممكن تتقفل والتسجيل شغال</span>
            </span>
            <span class="mic"><i></i></span>
        </button>
        <div class="card sand" style="margin-top:14px">
            <div class="col" style="gap:6px">
                <span class="bold">قبل ما تبدأ</span>
                <span class="small muted">١) اقفل إشعارات الموبايل. ٢) اقعد قريب من المحاضر. ٣) صوّر السلايدات بعد المحاضرة لو فيه سلايدات.</span>
            </div>
        </div>
        <button class="btn ghost" data-action="nav" data-to="home" style="margin-top:14px">رجوع للرئيسية</button>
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

const MM_COLORS = ['#0E7C6B', '#C9762A', '#3B6EA5', '#7A5AA6', '#A8453B', '#2F8F5B', '#9A7B1E', '#4A6FA5', '#B0563F', '#2C7A72'];

// خريطة ذهنية: مركز + فروع على محيط بيضاوي، وصلات منحنية، مفيش تراكب، والخط بيكبر مع القرب من المركز.
function buildMindMap(lec, pts) {
    const items = pts.map((p, i) => {
        const raw = String((p && p.term) || '').replace(/\s+/g, ' ').trim();
        const parenAr = (raw.match(/[\(（]([^\)）]*[\u0600-\u06FF][^\)）]*)[\)）]/) || [])[1] || '';
        const latin = raw.replace(/\s*[\(（][^\)）]*[\)）]\s*/g, ' ').replace(/[^\x00-\x7F]/g, ' ').replace(/\s+/g, ' ').trim();
        const expl = String((p && p.explanation) || '').replace(/\s+/g, ' ').trim();
        const arSrc = String((p && p.ar) || '').replace(/[\u2068\u2069]/g, '').trim();
        let ar = (arSrc && /[\u0600-\u06FF]/.test(arSrc)) ? arSrc : ((expl && /[\u0600-\u06FF]/.test(expl)) ? expl : (parenAr || raw));
        ar = ar.split(' ').filter(Boolean).slice(0, 7).join(' ');
        const arLines = wrapText(ar, 15, 2);
        const enLines = latin ? wrapText(latin, 20, 1) : [];
        const arFs = 15;
        const enFs = 10.5;
        const widest = Math.max.apply(null, arLines.map((l) => l.length).concat([4]));
        const enWidest = Math.max.apply(null, enLines.map((l) => l.length).concat([0]));
        const w = Math.min(168, Math.max(96, Math.round(Math.max(widest * arFs * 0.58, enWidest * enFs * 0.58) + 26)));
        const h = Math.round(20 + arLines.length * arFs * 1.35 + (enLines.length ? enLines.length * enFs * 1.6 + 3 : 0));
        return { i: i, arLines: arLines, enLines: enLines, arFs: arFs, enFs: enFs, w: w, h: h, color: MM_COLORS[i % MM_COLORS.length], x: 0, y: 0 };
    });
    const n = items.length;
    const theta = (Math.PI * 2) / n;
    const rad = (it) => 0.5 * Math.hypot(it.w, it.h);
    let R = 0;
    for (let i = 0; i < n; i++) {
        const a = items[i], b = items[(i + 1) % n];
        const need = (rad(a) + rad(b) + 16) / (2 * Math.sin(theta / 2));
        if (need > R) R = need;
    }
    const maxRad = Math.max.apply(null, items.map(rad).concat([40]));
    R = Math.max(R, maxRad + 96);
    const RX = R * 1.0;
    const RY = R * 1.12;
    items.forEach((it, i) => {
        const ang = theta * i - Math.PI / 2;
        it.ang = ang;
        it.x = Math.cos(ang) * RX;
        it.y = Math.sin(ang) * RY;
    });
    const titleWords = String(lec.title || 'المحاضرة').split(/\s+/).filter(Boolean);
    const cTitle = titleWords.length > 5 ? titleWords.slice(0, 4).join(' ') : String(lec.title || 'المحاضرة');
    const cLines = wrapText(cTitle, 12, 3);
    const cFs = 18;
    const cLh = Math.round(cFs * 1.32);
    const cWidest = Math.max.apply(null, cLines.map((l) => l.length).concat([6]));
    const CR = Math.max(58, Math.round(cWidest * cFs * 0.56 / 2 + 20), Math.round(((cLines.length * cLh) / 2) + 22));
    let minX = -CR - 10, maxX = CR + 10, minY = -CR - 10, maxY = CR + 10;
    items.forEach((it) => {
        minX = Math.min(minX, it.x - it.w / 2); maxX = Math.max(maxX, it.x + it.w / 2);
        minY = Math.min(minY, it.y - it.h / 2); maxY = Math.max(maxY, it.y + it.h / 2);
    });
    const pad = 18;
    const W = Math.round(maxX - minX + pad * 2);
    const H = Math.round(maxY - minY + pad * 2);
    const ox = -minX + pad, oy = -minY + pad;
    const edges = items.map((it) => {
        const dx = it.x, dy = it.y;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len, uy = dy / len;
        const sx = ox + ux * (CR - 4), sy = oy + uy * (CR - 4);
        const ex = ox + it.x - ux * (it.w * 0.34), ey = oy + it.y - uy * (it.h * 0.34);
        const c1x = sx + (ex - sx) * 0.42 + (-uy) * 26, c1y = sy + (ey - sy) * 0.42 + (ux) * 26;
        const c2x = sx + (ex - sx) * 0.72 + (-uy) * 14, c2y = sy + (ey - sy) * 0.72 + (ux) * 14;
        return `<path d="M${sx.toFixed(1)},${sy.toFixed(1)} C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}" fill="none" stroke="${it.color}" stroke-width="2.4" stroke-linecap="round" opacity="0.55" />`;
    }).join('');
    const nodes = items.map((it) => {
        const cx = ox + it.x, cy = oy + it.y;
        const arLh = Math.round(it.arFs * 1.35);
        const enLh = Math.round(it.enFs * 1.6);
        const blockH = (it.arLines.length - 1) * arLh + (it.enLines.length ? it.enLines.length * enLh + 3 : 0);
        const y0 = cy - blockH / 2 + it.arFs * 0.36;
        const arTxt = it.arLines.map((ln, k) => `<tspan x="${cx.toFixed(1)}" dy="${k === 0 ? 0 : arLh}">${esc(ln)}</tspan>`).join('');
        const enY = y0 + (it.arLines.length - 1) * arLh + (it.enLines.length ? enLh : 0);
        const enTxt = it.enLines.map((ln, k) => `<tspan x="${cx.toFixed(1)}" dy="${k === 0 ? 0 : enLh}">${esc(ln)}</tspan>`).join('');
        return `<g data-action="map-node" data-i="${it.i}" style="cursor:pointer">
            <rect x="${(cx - it.w / 2).toFixed(1)}" y="${(cy - it.h / 2).toFixed(1)}" width="${it.w}" height="${it.h}" rx="${Math.min(16, it.h / 2)}" fill="${it.color}14" stroke="${it.color}" stroke-width="1.6" />
            <text x="${cx.toFixed(1)}" y="${y0.toFixed(1)}" text-anchor="middle" font-size="${it.arFs}" font-weight="700" fill="#12201C" direction="rtl">${arTxt}</text>
            ${it.enLines.length ? `<text x="${cx.toFixed(1)}" y="${enY.toFixed(1)}" text-anchor="middle" font-size="${it.enFs}" fill="#5A6B67" direction="ltr">${enTxt}</text>` : ''}
        </g>`;
    }).join('');
    const ccx = ox, ccy = oy;
    const center = `<g>
        <circle cx="${ccx}" cy="${ccy}" r="${CR + 6}" fill="#0E7C6B" opacity="0.10" />
        <circle cx="${ccx}" cy="${ccy}" r="${CR}" fill="#0E7C6B" />
        <text x="${ccx}" y="${(ccy - ((cLines.length - 1) * cLh) / 2 + cFs * 0.34).toFixed(1)}" text-anchor="middle" font-size="${cFs}" font-weight="700" fill="#FFFDF7">${cLines.map((ln, k) => `<tspan x="${ccx}" dy="${k === 0 ? 0 : cLh}">${esc(ln)}</tspan>`).join('')}</text>
    </g>`;
    return { W: W, H: H, svg: edges + center + nodes };
}

function wrapText(t, per, maxLines) {
    const words = String(t || '').split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    words.forEach((w) => {
        if ((cur + ' ' + w).trim().length > per) {
            if (cur) lines.push(cur);
            cur = w;
        } else {
            cur = (cur + ' ' + w).trim();
        }
    });
    if (cur) lines.push(cur);
    return lines.slice(0, maxLines || 4);
}

function svgLines(lines, x, y, lh, size, weight, fill) {
    return `<text x="${x}" y="${y}" text-anchor="middle" font-family="Cairo, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}">`
        + lines.map((ln, i) => `<tspan x="${x}" dy="${i === 0 ? 0 : lh}">${esc(ln)}</tspan>`).join('')
        + '</text>';
}

function saveMindMap() {
    const svg = document.getElementById('mindmap');
    if (!svg) { toast('مفيش خريطة أتصورها.'); return; }
    try {
        const vb = (svg.getAttribute('viewBox') || '0 0 800 800').split(/\s+/).map(Number);
        const vw = vb[2] || 800, vh = vb[3] || 800;
        const scale = Math.min(3, Math.max(1.6, 1600 / Math.max(vw, vh)));
        const outW = Math.round(vw * scale), outH = Math.round(vh * scale);
        const clone = svg.cloneNode(true);
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        clone.setAttribute('width', String(outW));
        clone.setAttribute('height', String(outH));
        const str = new XMLSerializer().serializeToString(clone);
        const blob = new Blob([str], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = outW;
            canvas.height = outH;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#FBF6EC';
            ctx.fillRect(0, 0, outW, outH);
            ctx.drawImage(img, 0, 0, outW, outH);
            URL.revokeObjectURL(url);
            canvas.toBlob((png) => {
                if (!png) { toast('مش قادر أصوّر الخريطة.'); return; }
                const a = document.createElement('a');
                a.href = URL.createObjectURL(png);
                a.download = 'mindmap.png';
                document.body.appendChild(a);
                a.click();
                setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
                toast('الخريطة اتحفظت في التنزيلات');
            }, 'image/png');
        };
        img.onerror = () => toast('مش قادر أصوّر الخريطة. جرّب تكبّر وتصوّر الشاشة.');
        img.src = url;
    } catch (e) {
        toast('مش قادر أصوّر الخريطة.');
    }
}

async function startOralRec() {
    const o = state.ui.oral;
    if (o.rec) return;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mime = pickMime();
        const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        o.chunks = [];
        rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) o.chunks.push(ev.data); };
        rec.onstop = () => {
            stream.getTracks().forEach((t) => t.stop());
            const blob = new Blob(o.chunks, { type: rec.mimeType || 'audio/webm' });
            o.rec = null;
            gradeOral(blob);
        };
        rec.start();
        o.rec = rec;
        render();
    } catch (e) {
        toast('مش قادر أوصل للمايك. اسمح للتطبيق بالميكروفون.');
    }
}

async function gradeOral(blob) {
    const o = state.ui.oral;
    const qs = currentLectureQuestions();
    const q = qs[o.i] || {};
    o.busy = true;
    o.result = null;
    render();
    try {
        const expected = (q.options || [])[q.answer_index] || '';
        const qsStr = '?q=' + encodeURIComponent(q.q || '') + '&expected=' + encodeURIComponent(expected) + '&why=' + encodeURIComponent(q.why || '');
        const out = await callApi('/answer' + qsStr, blob, blob.type || 'audio/webm');
        o.result = { transcript: out.transcript || '', verdict: out.verdict || 'ناقص', feedback: out.feedback || '' };
    } catch (err) {
        o.result = { transcript: '', verdict: 'مش واضح', feedback: (err && err.message) || 'مش قادر أصحح دلوقتي. جرّب تاني.' };
    }
    o.busy = false;
    render();
}


/* ---------------- ورقة الدكتور + PDF ---------------- */

function summaryBlocks(d) {
    const bs = Array.isArray(d && d.summary_blocks) ? d.summary_blocks : [];
    const clean = bs.map((b) => ({ en: stripArGloss((b && b.en) || ''), ar: String((b && b.ar) || '').trim() })).filter((b) => b.en || b.ar);
    if (clean.length) return clean;
    return String((d && d.summary) || '').split(/(?<=[.!?])\s+/).map((t) => t.trim()).filter(Boolean).map((en) => ({ en, ar: '' }));
}

function summaryIsStale(d) {
    const bs = Array.isArray(d && d.summary_blocks) ? d.summary_blocks : [];
    const pts = Array.isArray(d && d.key_points) ? d.key_points : [];
    if (!bs.length) return true;
    if (bs.some((b) => !String((b && b.ar) || '').trim())) return true;
    return pts.some((p) => !String((p && p.ar) || '').trim());
}

function stripArGloss(s) {
    return String(s || '')
        .replace(/\s*\(([^()]*[\u0600-\u06FF][^()]*)\)/g, '')
        .replace(/\s+([,.;:!?])/g, '$1')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

function dirOf(s) {
    const firstLetter = cleanStudyText(s).match(/\p{L}/u)?.[0];
    return firstLetter && !/\p{Script=Arabic}/u.test(firstLetter) ? 'ltr' : 'rtl';
}

function paperBlocksHtml(blocks) {
    return blocks.map((b, i) => `<div class="blk">
        <div class="blk-h"><span class="blk-n">${i + 1}</span><span class="blk-en" dir="${dirOf(b.en)}">${rich(b.en)}</span></div>
        ${b.ar ? `<div class="blk-ar" dir="rtl">${rich(b.ar)}</div>` : ''}
    </div>`).join('');
}

function paperHead(lec, sub) {
    const bits = [String(lec.subject || '').trim(), String(sub || '').trim()].filter(Boolean);
    if (!bits.length) return '<div class="paper-rule" style="margin-top:4px"></div>';
    return `<div class="paper-meta">${esc(bits.join(' · '))}</div>
        <div class="paper-rule"></div>`;
}

function paperPointsHtml(pts) {
    return (pts || []).map((p, i) => `<div class="paper-pt">
        <div class="paper-pt-h"><span class="blk-n">${i + 1}</span><span class="paper-pt-t" dir="${dirOf(p.term)}">${rich(stripArGloss(p.term))}</span></div>
        <div class="paper-pt-e" dir="${dirOf(stripArGloss(p.explanation))}">${rich(stripArGloss(p.explanation))}</div>
        ${p.ar ? `<div class="paper-pt-a" dir="rtl">${rich(p.ar)}</div>` : ''}
    </div>`).join('');
}

function jpegFromCanvas(cv) {
    const b64 = cv.toDataURL('image/jpeg', 0.87).split(',')[1];
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function buildPdf(jpegs, iw, ih, pw, ph) {
    const parts = [];
    let len = 0;
    const addS = (str) => { const b = new TextEncoder().encode(str); parts.push(b); len += b.length; };
    const addB = (b) => { parts.push(b); len += b.length; };
    addS('%PDF-1.4\n');
    const n = jpegs.length;
    const offsets = [];
    const startObj = (num) => { offsets[num] = len; addS(num + ' 0 obj\n'); };
    startObj(1); addS('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    const kids = [];
    for (let i = 0; i < n; i++) kids.push((3 + i * 3) + ' 0 R');
    startObj(2); addS('<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + n + ' >>\nendobj\n');
    for (let i = 0; i < n; i++) {
        const a = 3 + i * 3;
        startObj(a);
        addS('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pw + ' ' + ph + '] /Resources << /XObject << /Im0 ' + (a + 2) + ' 0 R >> >> /Contents ' + (a + 1) + ' 0 R >>\nendobj\n');
        const stream = 'q ' + pw + ' 0 0 ' + ph + ' 0 0 cm /Im0 Do Q';
        startObj(a + 1);
        addS('<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream\nendobj\n');
        startObj(a + 2);
        addS('<< /Type /XObject /Subtype /Image /Width ' + iw + ' /Height ' + ih + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpegs[i].length + ' >>\nstream\n');
        addB(jpegs[i]);
        addS('\nendstream\nendobj\n');
    }
    const xrefAt = len;
    const total = 3 + n * 3;
    addS('xref\n0 ' + total + '\n0000000000 65535 f \n');
    for (let i = 1; i < total; i++) addS(String(offsets[i] || 0).padStart(10, '0') + ' 00000 n \n');
    addS('trailer\n<< /Size ' + total + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF\n');
    const out = new Uint8Array(len);
    let off = 0;
    parts.forEach((b) => { out.set(b, off); off += b.length; });
    return out;
}

function paperToJpegs(lec) {
    const d = lec.data || {};
    const W = 1240;
    const H = 1754;
    const M = 92;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    const pages = [];
    let y = M;
    const isAr = (t) => (String(t).match(/[\u0600-\u06FF]/g) || []).length > (String(t).match(/[A-Za-z]/g) || []).length;
    const newPage = () => { ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, W, H); y = M; };
    const need = (h) => { if (y + h > H - M) { pages.push(jpegFromCanvas(cv)); newPage(); } };
    const wrap = (text, font, color, lh, ar, x0, width) => {
        ctx.font = font;
        ctx.fillStyle = color;
        ctx.direction = ar ? 'rtl' : 'ltr';
        ctx.textAlign = ar ? 'right' : 'left';
        const left = x0 == null ? M : x0;
        const x = ar ? W - M : left;
        const maxW = width == null ? W - M * 2 : width;
        const words = String(text || '').split(/\s+/).filter(Boolean);
        let line = '';
        words.forEach((w) => {
            const test = line ? line + ' ' + w : w;
            if (ctx.measureText(test).width > maxW && line) {
                need(lh);
                ctx.fillText(line, x, y);
                y += lh;
                line = w;
            } else line = test;
        });
        if (line) { need(lh); ctx.fillText(line, x, y); y += lh; }
    };
    newPage();
    // العنوان
    ctx.direction = 'ltr';
    ctx.textAlign = 'center';
    ctx.font = 'bold 40px "IBM Plex Sans Arabic", system-ui, sans-serif';
    ctx.fillStyle = '#12211F';
    const title = String(lec.title || '');
    const tw = ctx.measureText(title).width;
    if (tw > W - M * 2) { ctx.font = 'bold 30px "IBM Plex Sans Arabic", system-ui, sans-serif'; }
    ctx.fillText(title, W / 2, y + 30);
    y += 60;
    ctx.font = '22px "IBM Plex Sans Arabic", system-ui, sans-serif';
    ctx.fillStyle = '#8A9A96';
    ctx.fillText(String(lec.subject || ''), W / 2, y);
    y += 30;
    ctx.fillStyle = '#0E7C6B';
    ctx.fillRect(M, y, W - M * 2, 4);
    y += 44;
    // الملخص: كل سطر إنجليزي وتحته العربي
    ctx.textAlign = 'left';
    ctx.direction = 'ltr';
    ctx.font = 'bold 22px "IBM Plex Sans Arabic", system-ui, sans-serif';
    ctx.fillStyle = '#0E7C6B';
    ctx.fillText('SUMMARY', M, y);
    y += 40;
    summaryBlocks(d).forEach((b, i) => {
        need(120);
        ctx.font = 'bold 20px "IBM Plex Sans Arabic", system-ui, sans-serif';
        ctx.fillStyle = '#0E7C6B';
        ctx.textAlign = 'left';
        ctx.direction = 'ltr';
        ctx.fillText(String(i + 1) + '.', M, y);
        wrap(b.en, '26px Inter, sans-serif', '#12211F', 40, false, M + 46, W - M * 2 - 46);
        if (b.ar) wrap(b.ar, '24px "IBM Plex Sans Arabic", system-ui, sans-serif', '#5A6B67', 38, true, M + 46, W - M * 2 - 46);
        y += 18;
    });
    // أهم النقاط
    need(80);
    y += 16;
    ctx.font = 'bold 22px "IBM Plex Sans Arabic", system-ui, sans-serif';
    ctx.fillStyle = '#0E7C6B';
    ctx.textAlign = 'left';
    ctx.direction = 'ltr';
    ctx.fillText('KEY POINTS', M, y);
    y += 40;
    (d.key_points || []).forEach((pt, i) => {
        need(110);
        ctx.font = 'bold 20px "IBM Plex Sans Arabic", system-ui, sans-serif';
        ctx.fillStyle = '#0E7C6B';
        ctx.textAlign = 'left';
        ctx.direction = 'ltr';
        ctx.fillText(String(i + 1) + '.', M, y);
        wrap(pt.term || '', 'bold 24px Inter, sans-serif', '#12211F', 38, false, M + 46, W - M * 2 - 46);
        wrap(pt.explanation || '', '22px Inter, sans-serif', '#3D4E4A', 36, false, M + 46, W - M * 2 - 46);
        if (pt.ar) wrap(pt.ar, '22px "IBM Plex Sans Arabic", system-ui, sans-serif', '#5A6B67', 36, true, M + 46, W - M * 2 - 46);
        y += 14;
    });
    // رقم الصفحة على كل صفحة
    pages.push(jpegFromCanvas(cv));
    return { jpegs: pages, W, H };
}

function downloadPaperPdf(lec) {
    try {
        const out = paperToJpegs(lec);
        const bytes = buildPdf(out.jpegs, out.W, out.H, 595, 842);
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const name = String(lec.title || 'doctory').replace(/[^\w\u0600-\u06FF -]+/g, '').slice(0, 50).trim() || 'doctory';
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name + '.pdf';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 4000);
        toast('الـ PDF اتنزّل (' + out.jpegs.length + ' صفحة)');
    } catch (e) {
        toast('مش قادر أطلع الـ PDF دلوقتي.');
    }
}

function printPaper() {
    document.body.classList.add('printing');
    setTimeout(() => {
        window.print();
        setTimeout(() => document.body.classList.remove('printing'), 1200);
    }, 150);
}

const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };
function slideNo(v) {
    return Number(String(v || '').replace(/[٠-٩]/g, (d) => AR_DIGITS[d] || ''));
}
function slideChips(html) {
    return String(html || '').replace(/\[سلايد\s*([0-9٠-٩]+)\]/g, (m, n) => {
        const num = slideNo(n);
        if (!num) return m;
        return '<button class="pill slide-chip" data-action="goto-slide" data-n="' + num + '">سلايد ' + num + '</button>';
    });
}

async function runCompare(lec) {
    if (!lec) return;
    const d = lec.data || {};
    const text = [
        d.summary || '',
        (d.key_points || []).map((k) => (k.term || '') + ': ' + (k.explanation || '')).join('\n'),
        String(d.transcript || '').slice(0, 8000),
    ].join('\n').slice(0, 12000);
    state.ui.compareLoading = true;
    state.ui.compareError = '';
    render();
    try {
        const out = await callApi('/compare', { text });
        lec.data = Object.assign({}, d, { tables: out.tables || [] });
        saveLectures();
        state.ui.compareLoading = false;
    } catch (err) {
        state.ui.compareLoading = false;
        state.ui.compareError = (err && err.message) || 'مش قادر أعمل الجدول دلوقتي. جرّب تاني.';
    }
    render();
}

function viewLecture(lec) {
    const tab = state.route.tab || 'summary';
    const d = lec.data || {};
    const tabs = [
        ['summary', 'ملخص'],
        ['points', 'أهم النقاط'],
        ['compare', 'جدول مقارنة'],
        ['map', 'خريطة ذهنية'],
        ['cards', 'كروت'],
        ['questions', 'أسئلة'],
        ['ask', 'اسأل المحاضرة'],
        ...((lec.hasPdf && (((lec.data || {}).pages) || []).length) ? [['slides', 'السلايدات']] : []),
        ['video', 'فيديو'],
        ['sheet', 'ورقة واحدة'],
        ['transcript', 'النص'],
    ];

    let body = '';
    if (lec.status === 'needs-key') {
        body = `<div class="card sand">
            <div class="col" style="gap:8px">
                <span class="bold">التسجيل محفوظ على جهازك</span>
                <span class="small muted">دوس تفريغ وهنحوّله لملخص وكروت وأسئلة.</span>
                <button class="btn" data-action="retry" data-id="${lec.id}">فرّغ المحاضرة</button>
            </div>
        </div>`;
    } else if (lec.status === 'processing') {
        const up = state.upload || { pct: 5, stage: 'بيفرّغ المحاضرة' };
        body = `<div class="card sand"><div class="row"><span class="bold">بيفرّغ ويحلّل المحاضرة…</span><span class="spinner"></span></div>
            <p class="small muted" style="margin:8px 0 0">ممكن ياخد من دقيقة لـ 3 دقايق حسب طول المحاضرة. سيب الشاشة مفتوحة.</p>
            <div class="progress" style="margin-top:12px"><i id="up-bar" style="width:${Math.max(3, Math.min(100, up.pct || 3))}%"></i></div>
            <div class="small muted" id="up-txt" style="margin-top:6px">${esc((up.stage || '') + (up.parts ? ' · جزء ' + (up.part || 1) + ' من ' + up.parts : '') + (up.pct ? ' · ' + up.pct + '%' : ''))}</div></div>`;
    } else if (lec.status === 'queued') {
        const done = lec.qdone || 0, total = lec.qparts || 0;
        const qfail = lec.qstate === 'failed';
        body = `<div class="card sand"${qfail ? ' style="border-color:#F0C9C4;background:var(--red-soft)"' : ''}>
            <div class="col" style="gap:8px">
                <span class="bold"${qfail ? ' style="color:var(--red)"' : ''}>${qfail ? 'التفريغ وقف' : 'محاضرتك في الطابور'}</span>
                <span class="small muted">${esc(lec.qmsg || 'الحد المجاني للتفريغ خلص النهارده. محاضرتك محفوظة عندنا وهتتفّرغ لوحدها أول ما الحد يتجدد — مش محتاج تعمل حاجة، وتقدر تقفل التطبيق.')}</span>
                ${qfail ? '' : (total ? `<div class="progress" style="margin-top:4px"><i style="width:${Math.max(4, Math.round((done / total) * 100))}%"></i></div>
                <span class="small muted">خلص ${done} من ${total} جزء</span>` : '<span class="small muted">هنبدأ فيها أول ما الحد يتجدد.</span>')}
                ${qfail ? '' : '<span class="small" style="color:#0E7C6B">التقدير: خلال ساعات، على حسب الطابور.</span>'}
                ${qfail && lec.qjob ? `<button class="btn small" data-action="queue-retry" data-id="${lec.id}">جرّب تاني</button>` : ''}
                ${lec.qjob ? `<button class="btn small ghost" data-action="queue-check" data-id="${lec.id}">اتأكد دلوقتي</button>` : ''}
            </div>
        </div>`;
    } else if (lec.status === 'paused') {
        const up = lec.up || { part: 0, parts: 0 };
        body = `<div class="card sand">
            <div class="col" style="gap:8px">
                <span class="bold">الرفع وقف في النص</span>
                <span class="small muted">${esc(lec.error || '')}</span>
                <div class="progress" style="margin-top:4px"><i style="width:${Math.max(4, Math.round(((up.part || 0) / Math.max(1, up.parts || 1)) * 100))}%"></i></div>
                <span class="small muted">خلص ${up.part || 0} جزء من ${up.parts || 0} — الباقي بس.</span>
                <button class="btn" data-action="resume" data-id="${lec.id}">كمّل الرفع</button>
                <button class="btn small ghost" data-action="retry" data-id="${lec.id}">ابدأ من الأول</button>
            </div>
        </div>`;
    } else if (lec.status === 'error') {
        body = `<div class="card" style="border-color:#F0C9C4;background:var(--red-soft)">
            <div class="col" style="gap:8px">
                <span class="bold" style="color:var(--red)">مشكلة</span>
                <span class="small" style="color:var(--red)">${esc(lec.error || '')}</span>
                <button class="btn" data-action="retry" data-id="${lec.id}">جرّب تاني</button>
            </div>
        </div>`;
    } else if (tab === 'summary') {
        const stale = !lec.demo && summaryIsStale(d);
        const busyRefresh = state.ui.refreshing === lec.id;
        const refreshCard = stale ? `<div class="card" style="border-color:#E9D3AE;background:#FDF6E9;margin-bottom:10px">
            <div class="col" style="gap:8px">
                <span class="bold" style="font-size:13.5px">الملخص ده قديم</span>
                <span class="small muted">الملخصات القديمة مالهاش سطر عربي تحت كل سطر إنجليزي. تحديثه بيستخدم نفس التفريغ المحفوظ، مش بيرفع الصوت تاني.</span>
                <button class="btn small" data-action="refresh-summary" data-id="${lec.id}" ${busyRefresh ? 'disabled' : ''}>${busyRefresh ? 'بيحدّث…' : 'حدّث الملخص'}</button>
            </div>
        </div>` : '';
        body = `${refreshCard}<div class="paper" id="paper">
            ${paperHead(lec, '')}
            <div class="paper-sec"><div class="paper-sec-h">الملخص</div>${paperBlocksHtml(summaryBlocks(d))}</div>
        </div>
            <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">
                <button class="btn small ghost" data-action="speak">🎧 اسمع الملخص</button>
                <button class="btn small ghost" data-action="speak-stop">اقفل الصوت</button>
                <button class="btn small" data-action="pdf" data-id="${lec.id}">نزّل PDF</button>
                <button class="btn small ghost" data-action="lulu-open">💬 اسأل لولو</button>
            </div>
            ${voiceLocalOnly ? '<div class="voice-temp">● صوت الجهاز — مؤقت · حصة صوت دكتوري خلصت</div>' : ''}
            <p class="hint" style="margin:6px 2px 0">${esc(ttsEngineLabel())}</p>
            ${lec.shareId
                ? `<button class="btn ghost" data-action="share-remove" data-id="${lec.id}" style="width:100%;margin-top:12px">متشاركة مع كليتك · الغِ المشاركة</button>
            <p class="hint" style="margin:6px 2px 0">الإلغاء بيشيلها من مكتبة الكلية على السيرفر. أي نسخة اتحمّلت على جهاز تاني قبل كده مش هتتشال.</p>`
                : SHARING_PAUSED ? `<p class="hint">${SHARING_PAUSED}</p>` : `<button class="btn" data-action="share-lecture" data-id="${lec.id}" style="width:100%;margin-top:12px">شارك في المكتبة</button>
            <p class="hint" style="margin:6px 2px 0">المكتبة مفتوحة لأي حد يكتب نفس الكلية والفرقة — مفيش تحقق من العضوية.</p>`}
            ${state.ui.shareConfirm === lec.id ? `<div class="card" style="border-color:#E9D3AE;background:#FDF6E9;margin-top:10px">
                <div class="col" style="gap:10px">
                    <span class="bold" style="font-size:13.5px">اللي هيتبعت للسيرفر بالظبط</span>
                    <input id="shareSubject" value="${esc(lec.subject || '')}" placeholder="اسم المادة (مثلاً Pharmacology 2)" style="border:1px solid var(--line);border-radius:12px;padding:10px;font:inherit;background:var(--paper)" />
                    <div class="col" style="gap:4px">
                        <span class="small">• العنوان: ${rich(lec.title || '')}</span>
                        <span class="small">• الملخص (${String((d && d.summary) || '').length} حرف)</span>
                        <span class="small">• أهم النقاط: ${nAr(((d && d.key_points) || []).length, 'pt')}</span>
                        <span class="small">• الكروت: ${nAr(((d && d.flashcards) || []).length, 'card')}</span>
                        <span class="small">• الأسئلة: ${nAr(((d && d.questions) || []).length, 'q')}</span>
                        <span class="small">• جداول المقارنة: ${((d && d.tables) || []).length} جدول</span>
                    </div>
                    <span class="small" style="color:#0E7C6B">التفريغ الكامل والتسجيل الصوتي مش بيتنقلوا — بيفضلوا على جهازك.</span>
                    <span class="small">هتبان لأي حد يكتب الكلية «${rich(state.settings.faculty || 'لسه مش محددة')}» والفرقة «${rich(normYear(state.settings.year) || 'لسه مش محددة')}» في مادة «${rich(lec.subject || 'لسه مش محددة')}». مفيش تحقق إنه طالب في الكلية، فاعتبرها عامة.</span>
                    <span class="small" style="color:var(--red)">ممنوع تنشر محاضرة فيها بيانات شخصية (أسماء مرضى، أرقام، صور) أو حاجة مش من حقك.</span>
                    <div class="row" style="gap:8px">
                        <button class="btn small" data-action="share-do" data-id="${lec.id}">انشر</button>
                        <button class="btn small ghost" data-action="share-cancel">إلغاء</button>
                    </div>
                </div>
            </div>` : ''}
            ${state.ui.unshareConfirm === lec.id ? `<div class="card" style="border-color:#E9D3AE;background:#FDF6E9;margin-top:10px">
                <div class="col" style="gap:8px">
                    <span class="small">هتتشال من مكتبة الكلية على السيرفر، ومش هتظهر لطلبة جداد.</span>
                    <span class="small" style="color:var(--red)">لكن أي حد نزّلها على جهازه قبل كده، النسخة اللي عنده مش هتتشال.</span>
                    <div class="row" style="gap:8px">
                        <button class="btn small" data-action="share-remove-do" data-id="${lec.id}">شيلها</button>
                        <button class="btn small ghost" data-action="share-remove-cancel">إلغاء</button>
                    </div>
                </div>
            </div>` : ''}
            `;
    } else if (tab === 'points') {
        body = `<div class="paper" id="paper">
            ${paperHead(lec, '')}
            <div class="paper-sec"><div class="paper-sec-h">أهم النقاط</div>${paperPointsHtml(d.key_points)}</div>
        </div>
        <button class="btn small" data-action="pdf" data-id="${lec.id}" style="width:100%;margin-top:10px">نزّل PDF</button>`;
    } else if (tab === 'compare') {
        const tables = d.tables || null;
        if (!tables && !state.ui.compareLoading && !state.ui.compareError && state.ui.compareAuto !== lec.id) {
            state.ui.compareAuto = lec.id;
            state.ui.compareLoading = true;
            setTimeout(() => { const l = state.lectures.find((x) => x.id === lec.id); if (l) runCompare(l); }, 80);
        }
        if (state.ui.compareLoading) {
            body = `<div class="card sand"><div class="row"><span class="bold">بجمع الفروق في جدول…</span><span class="spinner"></span></div>
                <p class="small muted" style="margin:8px 0 0">ثواني، بشوف الحاجات اللي بتتلخبط في المحاضرة.</p></div>`;
        } else if (state.ui.compareError) {
            body = `<div class="card" style="border-color:#F0C9C4;background:var(--red-soft)"><div class="col" style="gap:8px">
                <span class="small" style="color:var(--red)">${esc(state.ui.compareError)}</span>
                <button class="btn" data-action="compare" data-id="${lec.id}">جرّب تاني</button></div></div>`;
        } else if (tables && tables.length) {
            body = tables.map((t) => `
                <div class="card sand" style="overflow-x:auto;margin-bottom:10px">
                    <div class="bold" style="margin-bottom:8px">${rich(t.title || '')}</div>
                    <table class="cmp">
                        <thead><tr>${(t.cols || []).map((c) => `<th dir="auto">${rich(c)}</th>`).join('')}</tr></thead>
                        <tbody>${(t.rows || []).map((r) => `<tr>${(r || []).map((c) => `<td dir="auto">${rich(c)}</td>`).join('')}</tr>`).join('')}</tbody>
                    </table>
                </div>`).join('');
        } else if (tables && !tables.length) {
            body = `<div class="card"><div class="col" style="gap:6px">
                <span class="bold">المحاضرة دي مفيش فيها حاجة تتقارن</span>
                <span class="small muted">مفيش أدوية أو أمراض أو أنواع متشابهة أقدر أعملها جدول.</span></div></div>`;
        } else {
            body = `<div class="card sand"><div class="col" style="gap:8px">
                <span class="bold">جدول مقارنة</span>
                <span class="small muted">هجمع الحاجات المتشابهة في المحاضرة (أدوية، أمراض، أنواع) في جدول واضح يفرق بينهم.</span>
                <button class="btn" data-action="compare" data-id="${lec.id}">اعمل الجدول</button></div></div>`;
        }
    } else if (tab === 'map') {
        const pts = (d.key_points || []).slice(0, 10);
        if (!pts.length) {
            body = '<div class="empty">مفيش نقاط كفاية لعمل خريطة. راجع المحاضرة الأول.</div>';
        } else {
            const mm = buildMindMap(lec, pts);
            const sc = state.ui.mapScale || 1;
            const fit = sc <= 1;
            body = `<div class="mindmap-wrap">
                <svg id="mindmap" viewBox="0 0 ${mm.W} ${mm.H}" ${fit ? 'width="100%"' : `width="${Math.round(mm.W * sc)}"`} height="${fit ? 'auto' : Math.round(mm.H * sc)}" preserveAspectRatio="xMidYMid meet" style="display:block;margin:0 auto;max-width:100%">
                    ${mm.svg}
                </svg>
            </div>
            <p class="hint" style="text-align:center;margin:10px 2px 0">دوس على أي فرع تشوف شرحه، ولو مش واضح كبّر.</p>
            <div class="row" style="gap:8px;margin-top:8px">
                <button class="btn small ghost" data-action="map-in">تكبير +</button>
                <button class="btn small ghost" data-action="map-out">تصغير −</button>
                <button class="btn small" data-action="map-save">نزّل الخريطة صورة</button>
            </div>`;
        }
    } else if (tab === 'cards') {
        const cards = d.flashcards || [];
        if (!cards.length) body = '<div class="empty">مفيش كروت في المحاضرة دي.</div>';
        else {
            const i = Math.min(state.ui.cardIndex, cards.length - 1);
            const c = cards[i];
            const se = srsEntry(state.route.id, i);
            const srsLine = !se
                ? 'لسه ماتراجعش'
                : (se.due <= todayISO() ? 'مستحق النهارده · اتراجع ' + nAr(se.n, 'time') : 'بيرجع لك بعد ' + daysAr(srsDaysBetween(todayISO(), se.due)) + ' · اتراجع ' + nAr(se.n, 'time'));
            body = `
            <div class="flashcard">
                <div class="counter"><span>${i + 1} من ${cards.length}</span><span>${state.ui.flipped ? 'الإجابة' : 'سؤال'}</span></div>
                <div class="${state.ui.flipped ? 'a' : 'q'}" dir="${dirOf(state.ui.flipped ? c.a : c.q)}">${rich(state.ui.flipped ? c.a : c.q)}${state.ui.flipped && c.a_ar ? '<div class="small muted" dir="rtl" style="margin-top:10px;line-height:1.9">' + rich(c.a_ar) + '</div>' : ''}</div>
                <button class="flip" data-action="flip">${state.ui.flipped ? 'ارجع للسؤال' : 'اقلب الكارت وشوف الإجابة'}</button>
            </div>
            ${state.ui.flipped ? `<div class="col" style="gap:6px;margin-top:10px">
                <span class="small muted" style="text-align:center">الكارت ده كان صعب عليك قد إيه؟</span>
                <div class="row" style="gap:6px">
                    <button class="btn small ghost" data-action="card-rate" data-g="hard" style="flex:1">صعب</button>
                    <button class="btn small ghost" data-action="card-rate" data-g="mid" style="flex:1">متوسط</button>
                    <button class="btn small" data-action="card-rate" data-g="easy" style="flex:1">سهل</button>
                </div>
                <span class="small muted" style="text-align:center">${srsLine}</span>
            </div>` : `<div class="small muted" style="text-align:center;margin-top:8px">${srsLine}</div>`}
            <div class="row">
                <button class="btn ghost small" data-action="card-prev" ${i === 0 ? 'disabled' : ''}>السابق</button>
                <button class="btn small" data-action="card-next" ${i === cards.length - 1 ? 'disabled' : ''}>اللي بعده</button>
            </div>`;
        }
    } else if (tab === 'questions') {
        const qs = d.questions || [];
        const quiz = state.ui.quiz.lectureId === lec.id ? state.ui.quiz : { on: false };
        const review = qs.map((q, qi) => {
            const picked = state.ui.answers[qi];
            const answered = picked !== undefined;
            return `<div class="card">
                <div class="bold" dir="auto" style="font-size:14px;line-height:1.8;margin-bottom:10px">${qi + 1}. ${rich(q.q)}</div>
                <div class="col" style="gap:8px">
                    ${(q.options || []).map((opt, oi) => {
                        let cls = 'option';
                        if (answered) {
                            if (oi === Number(q.answer_index)) cls += ' right';
                            else if (oi === picked) cls += ' wrong';
                        }
                        return `<button class="${cls}" data-action="answer" data-q="${qi}" data-o="${oi}">
                            <span class="letter">${['أ', 'ب', 'ج', 'د'][oi] || oi + 1}</span>
                            <span>${rich(opt)}</span>
                        </button>`;
                    }).join('')}
                </div>
                ${answered ? `<div class="why" dir="auto" style="margin-top:10px">${rich(q.why || '')}${q.why_ar ? '<div class="small muted" style="margin-top:8px;line-height:1.9">' + rich(q.why_ar) + '</div>' : ''}</div>` : ''}
            </div>`;
        }).join('');

        if (!qs.length) {
            body = '<div class="empty">مفيش أسئلة في المحاضرة دي.</div>';
        } else if (!quiz.on) {
            const o = state.ui.oral;
            const lecMistakeCount = mistakeCount(lec.id);
            const lecBank = lecMistakeCount ? `<button class="btn small ghost" data-action="bank-start" data-id="${lec.id}" style="width:100%;margin-bottom:10px">راجع غلطك في المحاضرة دي (${lecMistakeCount})</button>` : '';
            const oralCard = o.on ? `<div class="card" style="border-color:#BFE3DA;background:#F2FBF8;margin-bottom:10px">
                <div class="row" style="justify-content:space-between;margin-bottom:6px">
                    <span class="bold" style="font-size:14px">تسميع بالصوت</span>
                    <span class="small muted">سؤال ${o.i + 1} من ${qs.length}</span>
                </div>
                <div class="bold" style="font-size:14.5px;line-height:1.8;margin-bottom:10px">${rich((qs[o.i] || {}).q || '')}</div>
                ${o.busy ? '<div class="row"><span class="small muted">بيسمعك ويصحح…</span><span class="spinner"></span></div>' : ''}
                ${o.result ? `<div class="card sand" style="margin-top:4px">
                    <div class="row" style="justify-content:space-between;margin-bottom:6px">
                        <span class="bold" style="font-size:13px">${esc(o.result.verdict)}</span>
                    </div>
                    ${o.result.transcript ? `<div class="small muted" style="margin-bottom:6px">سمعتك بتقول: ${esc(o.result.transcript)}</div>` : ''}
                    <div class="small" style="line-height:1.9">${rich(o.result.feedback)}</div>
                    <div class="small muted" style="margin-top:8px">الإجابة الصح: ${rich(((qs[o.i] || {}).options || [])[(qs[o.i] || {}).answer_index] || '')}</div>
                    <button class="btn small" data-action="oral-next" style="margin-top:10px">${o.i + 1 === qs.length ? 'خلصت التسميع' : 'السؤال اللي بعده'}</button>
                </div>` : ''}
                ${!o.result && !o.busy ? `<button class="btn" data-action="${o.rec ? 'oral-stop' : 'oral-rec'}" style="width:100%">${o.rec ? '⏹ وقّف وصحّح' : '🎙 ابدأ الإجابة بصوتك'}</button>` : ''}
                <button class="btn small ghost" data-action="oral-close" style="width:100%;margin-top:8px">اقفل التسميع</button>
            </div>` : '';
            body = `${lecBank}${oralCard}<div class="card sand">
                <div class="col" style="gap:10px">
                    <span class="bold" style="font-size:15px">امتحنّي</span>
                    <span class="small muted">${nAr(qs.length, 'q')} على المحاضرة، سؤال ورا سؤال، وتصحيح على طول.</span>
                    <button class="btn" data-action="quiz-start">ابدأ الامتحان</button>
                    <button class="btn ghost" data-action="oral-start">امتحنّي بصوتي</button>
                    <span class="small muted">تجاوب بصوتك، والتطبيق يسمعك ويقولك الغلط فين.</span>
                </div>
            </div>
            <div class="row" style="margin-top:16px"><span class="bold" style="font-size:13.5px">راجع كل الأسئلة</span></div>
            ${review}`;
        } else if (quiz.done) {
            const total = quiz.order.length;
            const pct = Math.round((quiz.score / total) * 100);
            const msg = pct >= 80 ? 'تمام كده، المحاضرة دي معاك.' : (pct >= 50 ? 'نص ونص، راجع النقط اللي غلطت فيها.' : 'ارجع للملخص وأهم النقاط تاني قبل ما تذاكر.');
            body = `<div class="card sand">
                <div class="col" style="gap:8px;align-items:center;text-align:center">
                    <span class="small muted">نتيجتك</span>
                    <span class="title" style="margin:0">${quiz.score} من ${total}</span>
                    <span class="small muted">${pct}% · ${msg}</span>
                    ${quiz.missed.length ? `<button class="btn" data-action="quiz-retry-missed">امتحنّي في الغلط بس (${quiz.missed.length})</button>` : ''}
                    <button class="btn ghost" data-action="quiz-again" style="margin-top:6px">عيد الامتحان كله</button>
                </div>
            </div>${quiz.missed.length ? `<div class="card"><h3>راجع غلطاتك</h3>${quiz.missed.map(({ index, picked }) => {
                const q = qs[index];
                return `<details class="exam-mistake" style="margin:10px 0"><summary dir="${dirOf(q.q)}">${rich(q.q)}</summary>
                    <div class="small">إجابتك: ${rich(q.options[picked])}</div>
                    <div class="small bold">الصح: ${rich(q.options[q.answer_index])}</div>
                    ${q.why ? `<p class="small" dir="${dirOf(q.why)}">${rich(q.why)}</p>` : ''}
                    ${q.why_ar ? `<p class="small" dir="rtl">${rich(q.why_ar)}</p>` : ''}</details>`;
            }).join('')}</div>` : ''}`;
        } else {
            const q = qs[quiz.order[quiz.i]] || {};
            const total = quiz.order.length;
            const picked = quiz.picked;
            const answered = picked !== null;
            body = `<div class="card">
                <div class="row" style="justify-content:space-between;margin-bottom:8px">
                    <span class="small muted">${quiz.retry ? 'مراجعة الغلط · ' : ''}سؤال ${quiz.i + 1} من ${total}</span>
                    <span class="pill">${quiz.score} صح</span>
                </div>
                <div class="bold" style="font-size:14.5px;line-height:1.8;margin-bottom:10px">${rich(q.q)}</div>
                <div class="col" style="gap:8px">
                    ${(q.options || []).map((opt, oi) => {
                        let cls = 'option';
                        if (answered) {
                            if (oi === Number(q.answer_index)) cls += ' right';
                            else if (oi === picked) cls += ' wrong';
                        }
                        return `<button class="${cls}" data-action="quiz-pick" data-o="${oi}">
                            <span class="letter">${['أ', 'ب', 'ج', 'د'][oi] || oi + 1}</span>
                            <span>${rich(opt)}</span>
                        </button>`;
                    }).join('')}
                </div>
                ${answered ? `<div class="why" dir="${dirOf(q.why)}" style="margin-top:10px">${rich(q.why || '')}${q.why_ar ? `<p class="small" dir="rtl">${rich(q.why_ar)}</p>` : ''}</div>
                <button class="btn" data-action="quiz-next" style="margin-top:12px">${quiz.i + 1 === total ? 'شوف النتيجة' : 'السؤال اللي بعده'}</button>` : ''}
            </div>`;
        }
    } else if (tab === 'video') {
        const v = state.video || {};
        if (v.busy) {
            body = `<div class="card sand"><div class="row"><span class="bold">بنجهّز الفيديو…</span><span class="spinner"></span></div>
                <p class="small muted" style="margin:8px 0 0">بنسجّل الشرائح مع الصوت. الفيديو بياخد وقت زي طول الصوت نفسه، فسيب الشاشة مفتوحة.</p>
                <div class="progress" style="margin-top:12px"><i style="width:${Math.max(3, Math.min(100, v.pct || 3))}%"></i></div>
                <div class="small muted" id="video-stage" style="margin-top:6px">${esc(v.stage || '')}</div></div>`;
        } else if (v.err) {
            body = `<div class="card" style="border-color:#F0C9C4;background:var(--red-soft)"><div class="col" style="gap:8px">
                <span class="small" style="color:var(--red)">${esc(v.err)}</span>
                ${v.local ? `<button class="btn" data-action="speak-local" data-id="${lec.id}">اسمع الشرح بصوت الجهاز (مؤقت)</button>` : ''}
                <button class="btn small ghost" data-action="video" data-id="${lec.id}">جرّب تاني</button></div></div>`;
        } else if (v.url) {
            body = `<div class="card sand">
                <video src="${v.url}" controls playsinline style="width:100%;border-radius:12px;background:#000"></video>
                <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">
                    <a class="btn small" href="${v.url}" download="${esc((lec.title || 'lecture') + '.webm')}">نزّل الفيديو</a>
                    <button class="btn small ghost" data-action="video" data-id="${lec.id}">اعمله تاني</button>
                </div>
                <p class="hint" style="margin:8px 2px 0">الفيديو شرائح من ملخصك، والصوت بيقراها.</p>
                <p class="hint" style="margin:4px 2px 0">لو الصوت مش جاهز في اللحظة دي، طلبك بيتحفظ في الطابور وبيتعملك لوحده — مش هتخسر حاجة.</p>
            </div>`;
        } else {
            const orient = (v && v.orient) || 'portrait';
            body = `<div class="card"><div class="col" style="gap:12px">
                <span class="bold">فيديو من المحاضرة</span>
                <span class="small muted">مشاهد من العنوان وأهم النقاط، نص بيظهر بالتدريج، تعليق مكتوب على الشاشة، وصوت بيقرا المشهد.</span>
                <div class="row" style="gap:8px">
                    <button class="btn small ${orient === 'portrait' ? '' : 'ghost'}" data-action="video-orient" data-o="portrait">رأسي 9:16</button>
                    <button class="btn small ${orient === 'landscape' ? '' : 'ghost'}" data-action="video-orient" data-o="landscape">أفقي 16:9</button>
                </div>
                <button class="btn" data-action="video" data-id="${lec.id}">اعمل الفيديو</button>
                <span class="small muted">${esc(ttsEngineLabel())}</span></div></div>`;
        }
    } else if (tab === 'sheet') {
        const pts = d.key_points || [];
        const cardsS = d.flashcards || [];
        const qsS = d.questions || [];
        body = `<div class="card" id="sheet">
            <div style="text-align:center;margin-bottom:10px">
                <div class="bold" style="font-size:17px">${rich(lec.title)}</div>
                <div class="small muted">${esc(lec.subject || '')} · ورقة واحدة قبل الامتحان</div>
            </div>
            <div class="sheet-sec"><span class="bold">الخلاصة</span><div class="small" style="line-height:1.9;margin-top:4px">${rich(d.summary || '')}</div></div>
            <div class="sheet-sec"><span class="bold">أهم النقاط</span>
                <ol class="sheet-list">${pts.map((p) => `<li><bdi>${rich(p.term || '')}</bdi> — ${rich(p.explanation || '')}</li>`).join('')}</ol></div>
            <div class="sheet-sec"><span class="bold">كروت سريعة</span>
                <ul class="sheet-list">${cardsS.map((c) => `<li>${rich(c.q || '')} → ${rich(c.a || '')}</li>`).join('')}</ul></div>
            <div class="sheet-sec"><span class="bold">أسئلة متوقعة</span>
                <ol class="sheet-list">${qsS.map((q) => `<li>${rich(q.q || '')}<div class="small muted">الإجابة: ${rich((q.options || [])[q.answer_index] || '')}</div></li>`).join('')}</ol></div>
        </div>
        <button class="btn" data-action="print-sheet" style="width:100%;margin-top:12px">اطبع أو خزّن PDF</button>`;
    } else if (tab === 'ask') {
        const chat = lec.chat || [];
        const msgs = chat.map((m) => `<div class="card ${m.role === 'user' ? 'sand' : ''}" style="margin-bottom:8px">
            <div class="small muted" style="margin-bottom:4px">${m.role === 'user' ? 'إنت' : 'دكتوري'}</div>
            <div style="font-size:14px;line-height:1.9">${slideChips(rich(m.content))}</div>
        </div>`).join('');
        const sugg = (d.key_points || []).slice(0, 3).map((p) => {
            const t = String((p && p.term) || '').trim();
            if (!t) return '';
            const q = 'يعني إيه ' + t + '؟';
            return `<button class="pill" data-action="ask-q" data-q="${esc(q)}" style="margin:0 0 6px 6px">${esc(q)}</button>`;
        }).join('');
        body = `${msgs || '<div class="empty">اسأل أي حاجة في المحاضرة دي، وهجاوبك من كلام الدكتور بس.</div>'}
        ${sugg ? `<div style="margin:10px 0 2px"><span class="small muted" style="display:block;margin-bottom:6px">أسئلة سريعة من المحاضرة</span>${sugg}</div>` : ''}
        ${state.ui.asking ? '<div class="card row"><span class="bold">بيفكر…</span><span class="spinner"></span></div>' : ''}
        <div class="card" style="margin-top:10px">
            <textarea id="askinput" rows="1" placeholder="اكتب سؤالك…" style="width:100%;border:0;outline:0;font:inherit;font-size:15px;line-height:1.9;resize:none;background:transparent;color:inherit;min-height:34px">${esc(state.ui.askPrefill || '')}</textarea>
            <div class="row" style="justify-content:flex-end;margin-top:2px"><button class="btn" data-action="ask-send">ابعت</button></div>
        </div>`;
    } else if (tab === 'slides') {
        const pages = (d.pages || []);
        body = pages.length
            ? pages.map((p) => `<div class="card slide-page" id="slide-${p.n}">
                <div class="row" style="justify-content:space-between;margin-bottom:6px">
                    <span class="pill grey">سلايد ${p.n}</span>
                    <button class="pill" data-action="ask-slide" data-n="${p.n}">اسأل عن السلايد</button>
                </div>
                <div class="bold" dir="auto" style="font-size:14px;margin-bottom:6px">${rich(p.title || '')}</div>
                <div class="transcript" dir="auto" style="font-size:13.5px;line-height:2">${rich(p.text || '')}</div>
            </div>`).join('')
            : '<div class="empty">مفيش سلايدات في المحاضرة دي. ارفع ملف الـPDF تاني.</div>';
    } else {
        const trText = String(d.transcript || '');
        const find = (state.ui.trFind || '').trim();
        const rx = find ? new RegExp(esc(find).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
        const hits = rx ? (trText.match(rx) || []).length : 0;
        const hl = (s) => { const base = rich(s); return rx ? base.replace(rx, (m) => '<mark>' + m + '</mark>') : base; };
        const chunks = [];
        let cur = null;
        trText.split(/(Slide\s+\d+\s+of\s+\d+)/i).forEach((seg) => {
            const head = /^Slide\s+\d+\s+of\s+\d+$/i.test(String(seg).trim());
            if (head) { cur = { head: String(seg).trim(), body: '' }; chunks.push(cur); return; }
            if (!String(seg).trim()) return;
            if (!cur) { cur = { head: '', body: '' }; chunks.push(cur); }
            cur.body += seg;
        });
        const shown = chunks.length > 1
            ? chunks.map((c) => `<div class="tr-block">${c.head ? `<div class="tr-head">${esc(c.head)}</div>` : ''}<div class="transcript">${hl(c.body.trim())}</div></div>`).join('')
            : `<div class="card transcript">${hl(trText)}</div>`;
        body = `<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">
            <input id="trfind" placeholder="دوّر جوه النص…" value="${esc(find)}" style="flex:1 1 auto;width:0;min-width:0;border:1px solid var(--line);border-radius:12px;padding:11px 12px;font:inherit;background:var(--paper);box-sizing:border-box" />
            <button class="btn ghost" data-action="tr-copy" data-id="${lec.id}" style="flex:0 0 auto;width:auto;min-width:66px;padding:11px 14px;white-space:nowrap">انسخ</button>
        </div>
        ${find ? `<div class="small muted" style="margin:0 2px 8px">${hits ? nAr(hits, 'res') : 'مفيش نتيجة للنص ده'}</div>` : ''}
        ${chunks.length > 1 ? `<div class="card">${shown}</div>` : shown}`;
        if (lec.rawText) {
            body += `<details class="card" style="margin-top:10px;padding:10px 12px">
                <summary class="small bold" style="cursor:pointer">النص قبل تصحيح المصطلحات</summary>
                <div class="transcript" style="margin-top:8px;font-size:12.5px">${rich(lec.rawText)}</div>
            </details>`;
        }
    }

    return `
    ${topbar(lec.subject || 'المحاضرة', 'home')}
    <div class="screen">
        <div class="lecture-head">
            <h2>${rich(lecTitle(lec))}</h2>
            <span class="small muted">${rich(lec.subject || 'محاضرة')} · ${lec.durationSec ? fmtClock(lec.durationSec) : todayLabel(lec.createdAt)}</span>
        </div>
        <div class="tabs">
            ${tabs.map(([k, label]) => `<button class="tab ${tab === k ? 'active' : ''}" data-action="tab" data-tab="${k}">${label}${newBadge(k)}</button>`).join('')}
        </div>
        ${body}
    </div>`;
}

function searchIndex() {
    const out = [];
    state.lectures.forEach((l) => {
        if (l.status !== 'ready') return;
        const d = l.data || {};
        const add = (tab, text, label) => {
            if (text && String(text).trim()) out.push({ id: l.id, title: l.title, tab, label, text: String(text) });
        };
        add('summary', d.summary, 'الملخص');
        (d.key_points || []).forEach((p) => add('points', (p.term || '') + ' — ' + (p.explanation || ''), 'نقطة'));
        (d.flashcards || []).forEach((c) => add('cards', (c.q || '') + ' — ' + (c.a || ''), 'كارت'));
        (d.questions || []).forEach((q) => add('questions', (q.q || '') + ' ' + (q.options || []).join(' '), 'سؤال'));
        add('transcript', d.transcript, 'النص');
    });
    return out;
}

async function loadGroup(subject) {
    if (SHARING_PAUSED) return;
    const g = state.ui.group;
    if (g.loading) return;
    g.subject = subject; g.loading = true; g.error = ''; g.items = []; g.i = 0; g.picked = null; g.done = false; g.score = 0;
    render();
    try {
        const college = (state.settings.faculty || '').trim();
        if (!college) throw new Error('حدد كليتك من «حسابي» الأول، عشان نشوف مادة زمايلك في نفس الكلية.');
        const res = await fetch(API_BASE + '/group?college=' + encodeURIComponent(college) + '&subject=' + encodeURIComponent(subject));
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || 'مش قادر أجيب أسئلة المادة.');
        g.items = j.questions || [];
        if (!g.items.length) g.error = 'لسه محدش شارك أسئلة في المادة دي. شارك محاضرة من عندك، وأسئلتها هتظهر هنا لكل زمايلك.';
    } catch (e) {
        g.error = (e && e.message) || 'حصل خطأ وأنا بجيب الأسئلة.';
    }
    g.loading = false;
    render();
}

function sharedPausedScreen(title) {
    return `${topbar(title, 'library')}<div class="screen">
        <h1 class="title">${esc(title)}</h1>
        <div class="card sand"><strong>الميزة مقفولة مؤقتًا</strong><p>${SHARING_PAUSED}</p></div>
        <button class="btn ghost" data-action="nav" data-to="library">ارجع لمحاضراتك</button>
    </div>${bottomNav('library')}`;
}

function viewGroup() {
    if (SHARING_PAUSED) return sharedPausedScreen('مذاكرة جماعية');
    const g = state.ui.group;
    const subject = state.route.id || g.subject || '';
    const college = state.settings.faculty || '';
    if (!g.loading && !g.items.length && !g.error && subject && college) loadGroup(subject);
    let body = '';
    if (!subject || !college) {
        body = `<div class="card"><div class="col" style="gap:10px">
            <span class="bold" style="font-size:14px">لسه محددتش كليتك</span>
            <span class="small muted">مذاكرة جماعية بتجيب أسئلة من محاضرات زمايلك في نفس الكلية. حدد كليتك وسنتك في «حسابي»، وبعدين افتح المادة من المكتبة واضغط «مذاكرة جماعية».</span>
            <button class="btn small" data-action="nav" data-to="settings">افتح حسابي</button>
        </div></div>`;
    } else if (g.loading) {
        body = '<div class="card sand"><div class="row"><span class="bold">بجيب أسئلة المادة…</span><span class="spinner"></span></div></div>';
    } else if (g.error) {
        body = `<div class="card"><div class="col" style="gap:8px"><span class="small">${esc(g.error || 'مش قادر أجيب الأسئلة دلوقتي. جرّب تاني بعد شوية.')}</span>
            <button class="btn small ghost" data-action="group-reload" data-subject="${esc(subject)}">جرّب تاني</button></div></div>`;
    } else if (g.done) {
        const total = g.items.length;
        body = `<div class="card sand"><div class="col" style="gap:8px">
            <span class="bold">خلصت أسئلة المادة</span>
            <span class="small muted">جاوبت صح ${g.score} من ${total}.</span>
            <button class="btn" data-action="group-reload" data-subject="${esc(subject)}">ابدأ من الأول</button></div></div>`;
    } else {
        const q = g.items[g.i];
        const answered = g.picked !== null;
        const opts = (q.options || []).map((o, oi) => {
            const isRight = oi === q.answer_index;
            const isPick = oi === g.picked;
            const cls = answered ? (isRight ? 'option right' : (isPick ? 'option wrong' : 'option dim')) : 'option';
            return `<button class="${cls}" data-action="group-answer" data-o="${oi}">
                <span class="letter">${['أ', 'ب', 'ج', 'د'][oi] || oi + 1}</span>
                <span class="col" style="gap:2px;text-align:left" dir="auto">${rich(o)}</span>
            </button>`;
        }).join('');
        const pct = q.n ? Math.round((q.ok / q.n) * 100) : 0;
        body = `<div class="card">
            <div class="row" style="justify-content:space-between;margin-bottom:8px">
                <span class="small muted">سؤال ${g.i + 1} من ${g.items.length}</span>
                <span class="small muted">${esc(q.lecture || '')}</span>
            </div>
            <div class="bold" dir="auto" style="font-size:14.5px;line-height:1.8;margin-bottom:10px">${rich(q.q)}</div>
            <div class="col" style="gap:8px">${opts}</div>
            ${answered ? `<div class="why" dir="auto" style="margin-top:10px">${rich(q.why || '')}</div>
            <div class="card sand" style="margin-top:10px;padding:10px 12px">
                <span class="small">${q.n ? `${q.n} طالب من كليتك جاوبوا السؤال ده — ${pct}% فيهم جاوبوا صح` : 'انت أول واحد يجاوب السؤال ده من كليتك'}</span>
            </div>
            <button class="btn" data-action="group-next" style="margin-top:10px">${g.i + 1 >= g.items.length ? 'خلّص' : 'اللي بعده'}</button>` : ''}
        </div>
        <p class="hint" style="margin:8px 2px 0">الأسئلة دي جاية من محاضرات شاركها زمايلك في «${esc(college)}» مادة «${esc(subject)}». إجابتك بتتبعت كرقم بس — مفيش اسمك ولا محاضرتك.</p>`;
    }
    return `${topbar('مذاكرة جماعية', 'library')}
    <div class="screen">
        <h1 class="title">مذاكرة جماعية</h1>
        <p class="sub">${subject ? `أسئلة مادة «${esc(subject)}» من محاضرات زمايلك في نفس الكلية. جاوب وشوف نسبتك مقارنة بيهم.` : 'أسئلة من محاضرات زمايلك في نفس الكلية. جاوب وشوف نسبتك مقارنة بيهم.'}</p>
        ${body}
    </div>
    ${bottomNav('library')}`;
}

function viewLibrary() {
    const ready = state.lectures.filter((l) => l.status === 'ready');
    const groups = {};
    ready.forEach((l) => {
        const key = (l.subject || 'من غير مادة').trim() || 'من غير مادة';
        (groups[key] = groups[key] || []).push(l);
    });
    const keys = Object.keys(groups);
    const noYear = ready.filter((l) => !normYear(l.year)).length;
    const blocks = keys.map((k) => `
        <div class="row" style="margin:16px 2px 8px;justify-content:space-between;align-items:center">
            <span class="row" style="gap:6px"><span class="bold" style="font-size:13.5px">${rich(k)}</span><span class="small muted">${nAr(groups[k].length, 'lec')}</span></span>
            <button class="btn small ghost" data-action="group-open" data-subject="${esc(k)}">مذاكرة جماعية</button>
        </div>
        ${groups[k].map((l) => `
            <button class="card lecture-item" data-action="open" data-id="${l.id}" style="margin-bottom:8px;width:100%">
                <span class="col">
                    <span class="name">${rich(lecTitle(l))}</span>
                    <span class="small muted">${l.durationSec ? fmtClock(l.durationSec) : todayLabel(l.createdAt)} · ${nAr(lecCounts(l).pts, 'pt')}${normYear(l.year) ? '' : ' · من غير فرقة'}</span>
                </span>
                ${statusPill(l)}
            </button>`).join('')}
    `).join('');
    return `${topbar('المكتبة')}
    <div class="screen">
        <h1 class="title">مكتبتك</h1>
        <p class="sub">كل محاضراتك مرتبة بالمادة. دوس على أي محاضرة تفتحها.</p>
        <button class="card row" data-action="nav" data-to="college" style="width:100%;cursor:pointer;text-align:right">
            <span class="col">
                <span class="bold" style="font-size:13.5px">مكتبة كليتي</span>
                <span class="small muted">مقفولة مؤقتًا لحد ما يبقى فيه تحقق من العضوية</span>
            </span>
            <span class="btn small ghost">افتح</span>
        </button>
        ${ready.length ? (noYear ? `<p class="hint" style="margin:2px 2px 10px">${nAr(noYear, 'lec')} اتسجلت من غير فرقة — بتظهر عادي تحت موادها. اختار فرقتك من حسابي عشان الفرقة تتحفظ مع المحاضرات الجديدة.</p>` : '') + blocks : '<div class="empty">لسه مفيش محاضرات جاهزة. سجّل محاضرة أو ارفع PDF وابدأ.</div>'}
    </div>
    ${bottomNav('library')}`;
}

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

function examParts() {
    const p = state.plan.ep;
    if (p) return { y: p.y || 0, m: p.m || 0, d: p.d || 0 };
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(state.plan.examDate || '');
    return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : { y: 0, m: 0, d: 0 };
}

function examSet(part, val) {
    const p = examParts();
    p[part] = Number(val) || 0;
    state.plan.ep = { d: p.d, m: p.m, y: p.y };
    if (!p.d || !p.m || !p.y) {
        state.plan.examDate = '';
        savePlan();
        render();
        return;
    }
    const dt = new Date(p.y, p.m - 1, p.d);
    if (dt.getFullYear() !== p.y || dt.getMonth() !== p.m - 1 || dt.getDate() !== p.d) {
        state.plan.examDate = '';
        savePlan();
        render();
        return;
    }
    state.plan.examDate = p.y + '-' + String(p.m).padStart(2, '0') + '-' + String(p.d).padStart(2, '0');
    savePlan();
    render();
}

function viewPlan() {
    const ep = examParts();
    const dayOpts = Array.from({ length: 31 }).map((_, i) => `<option value="${i + 1}"${ep.d === i + 1 ? ' selected' : ''}>${i + 1}</option>`).join('');
    const monOpts = AR_MONTHS.map((name, i) => `<option value="${i + 1}"${ep.m === i + 1 ? ' selected' : ''}>${name}</option>`).join('');
    const left = planDaysLeft();
    const all = planTasks();
    const pending = all.filter((t) => !state.plan.done[t.key]);
    const days = left === null || left < 0 ? null : Math.max(1, left);
    const per = days ? Math.max(1, Math.ceil(pending.length / days)) : 0;
    const todayTasks = days ? pending.slice(0, per) : [];
    const tomorrowCount = days ? Math.max(0, Math.min(per, pending.length - todayTasks.length)) : 0;
    const srs = srsOverview();
    const srsList = srs.due.slice(0, 6).map((x) => `
        <button class="card row" data-action="open-at" data-id="${esc(x.lec)}" data-tab="cards" data-i="${x.i}" style="width:100%;text-align:right;margin-bottom:8px">
            <span class="col" style="gap:2px">
                <span class="small muted">كارت · ${rich(x.title)}${x.e.n ? ' · اتراجع ' + nAr(x.e.n, 'time') : ''}</span>
                <span dir="auto" style="font-size:13.5px;line-height:1.8">${rich(String(x.card.q || '').slice(0, 110))}</span>
            </span>
            <span class="btn small ghost">راجع</span>
        </button>`).join('');

    const todayList = todayTasks.map((t) => `
        <button class="card row" data-action="plan-done" data-key="${t.key}" style="width:100%;text-align:right;margin-bottom:8px">
            <span class="col" style="gap:2px">
                <span class="small muted">${t.kind} · ${rich(t.lecture)}</span>
                <span style="font-size:13.5px;line-height:1.8">${rich(t.text)}</span>
            </span>
            <span class="btn small ghost">خلّصت</span>
        </button>`).join('');

    const preExam = (left !== null && left >= 0 && left <= 7) ? (() => {
        const t = todayReview();
        const mk = mistakeStats();
        const byLec = {};
        mk.items.forEach((x) => { byLec[x.lecId] = (byLec[x.lecId] || 0) + 1; });
        const weak = Object.keys(byLec).map((id) => {
            const lec = state.lectures.find((l) => l.id === id);
            return lec ? { id, title: lecTitle(lec), n: byLec[id] } : null;
        }).filter(Boolean).sort((a, b) => b.n - a.n).slice(0, 3);
        const when = left === 0 ? 'الامتحان النهارده' : (left === 1 ? 'الامتحان بكرة' : 'فاضل ' + left + ' أيام للامتحان');
        return `<div class="card pre-exam">
            <div class="row" style="justify-content:space-between;align-items:center">
                <span class="bold" style="font-size:14px">${when}</span>
                <span class="small muted">${t.cardsDue + t.mistakesDue ? 'عندك مستحق' : 'كله متظبط'}</span>
            </div>
            <div class="row" style="gap:8px;margin-top:10px">
                <span class="col" style="flex:1;align-items:center;gap:2px"><span class="bold" style="font-size:17px;color:#0E7C6B">${t.cardsDue}</span><span class="small muted">كارت مستحق</span></span>
                <span class="col" style="flex:1;align-items:center;gap:2px"><span class="bold" style="font-size:17px;color:#B4443A">${t.mistakesDue}</span><span class="small muted">غلط مستحق</span></span>
                <span class="col" style="flex:1;align-items:center;gap:2px"><span class="bold" style="font-size:17px">${t.cardsFresh}</span><span class="small muted">كارت جديد</span></span>
            </div>
            ${weak.length ? `<div class="col" style="gap:6px;margin-top:12px">
                <span class="small muted">أضعف محاضراتك</span>
                ${weak.map((w) => `<button class="row pre-exam-weak" data-action="open" data-id="${w.id}">
                    <span style="font-size:13px">${rich(w.title)}</span><span class="small muted">${nAr(w.n, 'miss')}</span>
                </button>`).join('')}
            </div>` : ''}
            <div class="row" style="gap:8px;margin-top:12px">
                <button class="btn" data-action="today-start" style="flex:1">راجع المستحق</button>
                <button class="btn ghost" data-action="nav" data-to="mixed" style="flex:1">امتحان شامل</button>
            </div>
            <button class="cram-link" data-action="nav" data-to="cram">ورقة آخر ليلة · ${nAr(mistakeItems().length, 'pt')} ←</button>
        </div>`;
    })() : '';

    const postExam = (left !== null && left < 0) ? `<div class="card sand">
        <div class="col" style="gap:8px">
            <span class="bold" style="font-size:14px">الامتحان ده خلص</span>
            <span class="small muted">حط تاريخ الامتحان الجاي فوق، والخطة هتتوزّع لوحدها على الأيام الباقية. غلطك في بنك الأخطاء مستني منك.</span>
            <div class="row" style="gap:8px">
                <button class="btn ghost" data-action="nav" data-to="bank" style="flex:1">بنك الأخطاء</button>
                <button class="btn ghost" data-action="plan-reset" style="flex:1">صفّي الخطة</button>
            </div>
        </div>
    </div>` : '';

    const doneCount = all.length - pending.length;
    const lastDone = all.filter((t) => state.plan.done[t.key]).sort((a, b) => state.plan.done[b.key] - state.plan.done[a.key])[0];
    return `${topbar('خطة المذاكرة', 'home')}
    <div class="screen">
        <h1 class="title">خطة لحد الامتحان</h1>
        <p class="sub">اكتب تاريخ الامتحان، والخطة بتتوزّع على الأيام الباقية لوحدها. لو فات يوم، اللي مخلصتوش بيتنقل على النهارده.</p>

        <div class="card sand">
            <div class="col" style="gap:8px">
                <span class="bold" style="font-size:13.5px">تاريخ الامتحان</span>
                <div class="row" style="gap:8px;align-items:center">
                    <select id="examday" class="date-f" aria-label="اليوم" style="flex:0 0 84px">${ep.d ? '' : '<option value="" selected>يوم</option>'}${dayOpts}</select>
                    <select id="exammonth" class="date-f" aria-label="الشهر" style="flex:1 1 auto">${ep.m ? '' : '<option value="" selected>شهر</option>'}${monOpts}</select>
                    <input id="examyear" class="date-f" type="number" inputmode="numeric" min="2024" max="2040" placeholder="السنة" value="${ep.y || ''}" aria-label="السنة" style="flex:0 0 96px" />
                </div>
                <p class="hint" style="margin:6px 2px 0">اليوم / الشهر / السنة</p>
                ${left === null ? `<span class="small muted">${ep.y && ep.m && ep.d ? 'التاريخ ده مش موجود. راجع اليوم والشهر.' : 'لسه محددتش التاريخ.'}</span>` : (left < 0 ? '<span class="small muted">التاريخ ده فات.</span>' : `<span class="small muted">فاضل ${daysAr(left)} · ${nAr(pending.length, 'task')} لسه · خلّصت ${doneCount}</span>`)}
            </div>
        </div>

        ${preExam}
        ${postExam}

        <div class="row" style="margin:16px 2px 8px"><span class="bold" style="font-size:13.5px">مراجعة متباعدة</span><span class="small muted">${nAr(srs.due.length, 'card')} مستحق · ${nAr(srs.fresh.length, 'card')} لسه ماتراجعش</span></div>
        ${(srs.due.length || srs.fresh.length) ? '<button class="btn" data-action="nav" data-to="review" style="width:100%;margin-bottom:8px">راجع الكروت ورا بعض</button>' : ''}
        ${srsList || `<div class="card"><span class="small muted">مفيش كارت مستحق النهارده.${srs.fresh.length ? ' عندك ' + nAr(srs.fresh.length, 'card') + ' لسه ماتراجعش — افتح محاضرة وابدأ من تاب «كروت».' : ''}</span></div>`}

        ${lastDone ? `<div class="card row"><span class="small muted">خلّصت ${doneCount} من ${nAr(all.length, 'task')}</span><button class="btn small ghost" data-action="plan-undo" data-key="${esc(lastDone.key)}">تراجع عن آخر مهمة</button></div>` : ''}
        ${days && todayTasks.length ? `
            <div class="row" style="margin:16px 2px 8px"><span class="bold" style="font-size:13.5px">مهام النهارده</span><span class="small muted">${nAr(todayTasks.length, 'task')}</span></div>
            ${todayList}
            <div class="card"><span class="small muted">بكرة: ${nAr(tomorrowCount, 'task')}${left !== null && left <= 1 ? ' (الامتحان قرب، راجع الكروت بس)' : ''}</span></div>
        ` : (days && !pending.length ? '<div class="empty">كل المهام خلصت. راجع الكروت قبل الامتحان.</div>' : (days ? '<div class="empty">لسه مفيش محاضرات جاهزة تعمل عليها خطة.</div>' : ''))}
    </div>
    ${bottomNav('home')}`;
}

const YEARS = ['الأولى', 'التانية', 'التالتة', 'الرابعة', 'الخامسة', 'السادسة'];

function normYear(y) {
    const v = String(y || '').trim();
    if (!v) return '';
    const bare = v.replace(/^الفرقة\s+/, '');
    const map = {
        'الاولى': 'الأولى', 'الأولى': 'الأولى',
        'الثانية': 'التانية', 'التانية': 'التانية',
        'الثالثة': 'التالتة', 'التالتة': 'التالتة',
        'الرابعة': 'الرابعة', 'الخامسة': 'الخامسة', 'السادسة': 'السادسة',
    };
    return map[bare] || map[v] || v;
}

function collegeKey() {
    const c = (state.settings.faculty || '').trim();
    const y = normYear(state.settings.year);
    return c && y ? c + '|' + y : '';
}

function hitShared(id, kind) {
    if (!id) return;
    try {
        fetch(API_BASE + '/hit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, kind, device: deviceId() }),
        }).catch(() => {});
    } catch (e) { /* ignore */ }
}

function markSharedViews(items) {
    const seen = state.shared.viewed || (state.shared.viewed = {});
    (items || []).forEach((it) => {
        if (!it || !it.id || seen[it.id]) return;
        seen[it.id] = true;
        hitShared(it.id, 'view');
    });
}

async function loadCollege() {
    const college = (state.settings.faculty || '').trim();
    const year = normYear(state.settings.year);
    if (!college || !year) return;
    const key = college + '|' + year;
    state.shared = { ...state.shared, loading: true, error: '', college, year, loadedFor: key };
    render();
    try {
        const res = await fetch(API_BASE + '/library?college=' + encodeURIComponent(college) + '&year=' + encodeURIComponent(year), { cache: 'no-store' });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error || 'مش قادر أجيب مكتبة كليتك دلوقتي.');
        const items = out.items || [];
        state.shared = { ...state.shared, loading: false, items, error: '', college, year, editing: false, loadedFor: key };
        render();
        markSharedViews(items);
    } catch (err) {
        state.shared = { ...state.shared, loading: false, items: [], error: (err && err.message) || 'مش قادر أجيب مكتبة كليتك دلوقتي.', college, year, editing: false, loadedFor: key };
        render();
    }
}

function maybeAutoCollege(r) {
    if (SHARING_PAUSED || !r || r.name !== 'college') return;
    const key = collegeKey();
    if (!key) return;
    const sh = state.shared;
    if (sh.loading || sh.editing || sh.loadedFor === key) return;
    setTimeout(() => { loadCollege(); }, 0);
}

function sharedCounts(it) {
    return 'اتشافت ' + nAr(it.views || 0, 'time') + ' · اتحملت ' + nAr(it.opens || 0, 'time');
}

function viewCollege() {
    if (SHARING_PAUSED) return sharedPausedScreen('مكتبة كليتي');
    const sh = state.shared;
    const college = (state.settings.faculty || '').trim();
    const year = (state.settings.year || '').trim();
    const ready = !!(college && year);
    const editing = sh.editing || !ready;
    const items = sh.items;

    const openNotice = `<p class="hint" style="margin:0 2px 10px">المكتبة دي مفتوحة لأي حد يكتب نفس الكلية والفرقة — مفيش تحقق من العضوية، فما تحطهاش فيها حاجة خاصة.</p>`;
    const setup = `<div class="card sand">
            <div class="col" style="gap:10px">
                <span class="bold" style="font-size:13.5px">كليتك</span>
                <input id="libcollege" value="${esc(college)}" placeholder="مثلاً كلية الصيدلة - جامعة الدلتا" style="border:1px solid var(--line);border-radius:12px;padding:11px;font:inherit;background:var(--paper)" />
                <span class="bold" style="font-size:13.5px">الفرقة</span>
                <select id="libyear" style="border:1px solid var(--line);border-radius:12px;padding:11px;font:inherit;background:var(--paper)">
                    ${[''].concat(YEARS).map((y) => `<option value="${y}" ${normYear(year) === y ? 'selected' : ''}>${y || 'اختار الفرقة'}</option>`).join('')}
                </select>
                <button class="btn" data-action="lib-save">${sh.loading ? 'بيحمّل…' : 'احفظ واعرض المكتبة'}</button>
                <span class="small muted">بتتحدد مرة واحدة، وبعد كده كل محاضرات كليتك بتظهرلك على طول.</span>
            </div>
        </div>`;

    const notice = editing ? '' : openNotice;
    const subjects = [];
    (items || []).forEach((it) => {
        const sj = (it.subject || '').trim();
        if (sj && subjects.indexOf(sj) === -1) subjects.push(sj);
    });
    const active = sh.subject || '';
    const chips = subjects.length > 1 ? `<div class="row" style="gap:8px;flex-wrap:wrap;margin:2px 2px 10px">
        <button class="btn small ${active ? 'ghost' : ''}" data-action="lib-filter" data-subject="">الكل</button>
        ${subjects.map((sj) => `<button class="btn small ${active === sj ? '' : 'ghost'}" data-action="lib-filter" data-subject="${esc(sj)}">${esc(sj)}</button>`).join('')}
    </div>` : '';

    const shown = (items || []).filter((it) => !active || (it.subject || '') === active);
    const list = shown.map((it) => `
        <button class="card lecture-item" data-action="lib-open" data-id="${it.id}" style="width:100%;margin-bottom:8px;text-align:right">
            <span class="col">
                <span class="name">${rich(it.title)}</span>
                <span class="small muted">${it.subject ? esc(it.subject) + ' · ' : ''}${nAr(it.points || 0, 'pt')} · ${nAr(it.cards || 0, 'card')} · ${nAr(it.questions || 0, 'q')}</span>
                <span class="small" style="color:#0E7C6B">${sharedCounts(it)}</span>
            </span>
            <span class="btn small ghost">افتح</span>
        </button>`).join('');

    let body = '';
    if (editing) body = setup;
    else if (sh.loading && items === null) body = '<div class="empty">بنجيب محاضرات كليتك…</div>';
    else if (sh.error) body = `<div class="card" style="border-color:#F0C9C4;background:var(--red-soft)"><div class="col" style="gap:8px"><span class="small" style="color:var(--red)">${esc(sh.error)}</span><button class="btn small" data-action="lib-retry">جرّب تاني</button></div></div>`;
    else if (shown.length) body = chips + `<div class="small muted" style="margin:0 2px 8px">${nAr(shown.length, 'lec')} مشتركة</div>` + list;
    else body = chips + `<div class="col" style="gap:10px">
        <div class="card sand">
            <div class="col" style="gap:8px">
                <span class="bold">المكتبة دي لسه فاضية</span>
                <span class="small muted">أي محاضرة بتسجلها وبتخلص تحليلها بتتحوّل لمكتبة كليتك لو كتبت الكلية والفرقة في إعدادات المحاضرة. اللي زمايلك بيشوفوها على طول، وأنت بتشوف اللي هم شاركوه.</span>
            </div>
        </div>
        <div class="card">
            <div class="col" style="gap:8px">
                <span class="bold" style="font-size:13.5px">إزاي تشارك أول محاضرة</span>
                <span class="small muted">١) سجّل المحاضرة أو ارفع السلايدات. ٢) استنى التحليل يخلص. ٣) من صفحة المحاضرة اختار «شارك في مكتبة كليتي».</span>
                <button class="btn" data-action="nav" data-to="home" style="align-self:flex-start">ارفع محاضرة دلوقتي</button>
            </div>
        </div>
        <button class="btn ghost" data-action="lib-retry">حدّث المكتبة</button>
    </div>`;

    return `${topbar('مكتبة كليتي', 'library')}
    <div class="screen">
        <h1 class="title">مكتبة كليتي</h1>
        <p class="sub">${ready ? `محاضرات طلبة ${esc(college)} — الفرقة ${esc(year)}.` : 'اختار كليتك وفرقتك مرة واحدة، وكل اللي زمايلك شاركوه هيظهرلك هنا.'}</p>
        ${ready ? `<div class="row" style="justify-content:space-between;align-items:center;margin:0 2px 10px">
            <span class="col"><span class="bold" style="font-size:13px">${esc(college)}</span><span class="small muted">الفرقة ${esc(year)}</span></span>
            <button class="btn small ghost" data-action="lib-edit">تغيير</button>
        </div>` : ''}
        ${notice}
        ${body}
    </div>
    ${bottomNav('library')}`;
}

async function loadTesseract() {
    if (window.Tesseract) return window.Tesseract;
    await new Promise((resolve, reject) => {
        const sc = document.createElement('script');
        sc.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
        sc.onload = resolve;
        sc.onerror = () => reject(new Error('مش قادر أحمّل قارئ الصور. جرّب PDF بدل الصورة.'));
        document.head.appendChild(sc);
    });
    return window.Tesseract;
}

async function processExam(file) {
    if (!file || state.exam.loading) return;
    state.exam = { loading: true, error: '', result: null, name: file.name || 'امتحان', picks: {} };
    render();
    try {
        let text = '';
        if ((file.type || '').includes('pdf') || /\.pdf$/i.test(file.name || '')) {
            const pdfjs = await loadPdfJs();
            const buf = await file.arrayBuffer();
            const doc = await pdfjs.getDocument({ data: buf }).promise;
            const pages = Math.min(doc.numPages, 12);
            for (let i = 1; i <= pages; i++) {
                const page = await doc.getPage(i);
                const tc = await page.getTextContent();
                text += tc.items.map((it) => it.str).join(' ') + '\n';
            }
        } else {
            const T = await loadTesseract();
            const url = URL.createObjectURL(file);
            try {
                const out = await T.recognize(url, 'ara+eng');
                text = (out && out.data && out.data.text) || '';
            } finally { URL.revokeObjectURL(url); }
        }
        text = text.replace(/\s+/g, ' ').trim();
        if (text.length < 100) throw new Error('مقدرتش أقرا نص كفاية من الملف. صوّر الورقة أوضح أو ارفع PDF فيه نص.');
        const out = await callApi('/exam', { text: text.slice(0, 26000) });
        state.exam = { loading: false, error: '', result: out, name: file.name || 'امتحان', picks: {} };
        render();
        toast('التحليل جاهز');
    } catch (err) {
        state.exam = { loading: false, error: (err && err.message) || 'مش قادر أحلل الامتحان دلوقتي.', result: null, name: file.name || '' };
        render();
    }
}

function loadCalc() {
    try {
        const raw = localStorage.getItem('doctory.calc.v1');
        if (raw) state.calc = { ...state.calc, ...JSON.parse(raw) };
    } catch (e) { /* ignore */ }
}

function saveCalc() {
    try { localStorage.setItem('doctory.calc.v1', JSON.stringify(state.calc)); } catch (e) { /* ignore */ }
}

function calcNumbers() {
    const c = state.calc;
    const number = (v) => {
        const normalized = String(v ?? '').trim().replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) % 16)).replace(/[٫,]/g, '.');
        return /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized) ? Number(normalized) : NaN;
    };
    if (Object.values(c).some((v) => !String(v ?? '').trim())) return null;
    const [cw, cwMax, weight, pass, target] = [c.cw, c.cwMax, c.weight, c.pass, c.target].map(number);
    if (![cw, cwMax].every(Number.isFinite) || !(cwMax > 0) || !(cw >= 0 && cw <= cwMax)) return { error: 'درجتك في أعمال السنة لازم تكون من صفر لحد الدرجة الكاملة.' };
    if (!(weight >= 0 && weight <= 100) || !(pass >= 0 && pass <= 100)) return { error: 'الوزن ودرجة النجاح لازم يكونوا بين 0% و100%.' };
    if (!Number.isFinite(target)) return null;
    const cwPct = cw / cwMax * 100;
    const fw = 100 - weight;
    const needed = (goal) => {
        if (fw <= 0) return cwPct >= goal ? 0 : Infinity;
        return (goal - cwPct * weight / 100) / (fw / 100);
    };
    return { cwPct, weight, fw, pass, target, needed };
}

function neededText(v) {
    if (v === null) return '—';
    if (v <= 0) return 'كفاية اللي معاك';
    if (v > 100 + 1e-9) return 'مش ممكن بالدرجات دي';
    return Math.ceil(v - 1e-9) + '%';
}

function viewCalc() {
    const c = state.calc;
    const n = calcNumbers();
    const rows = n?.error ? `<div class="card sand" role="status">${esc(n.error)}</div>` : n ? `
        <div class="card sand">
            <div class="col" style="gap:6px">
                <span class="small muted">درجتك في أعمال السنة: ${Math.round(n.cwPct)}% · وزنها ${n.weight}% من المادة</span>
                <span class="small muted">الامتحان النهائي وزنه ${n.fw}%</span>
            </div>
        </div>
        <div class="card">
            <div class="row" style="justify-content:space-between;align-items:center">
                <span class="col"><span class="bold" style="font-size:14px">عشان تنجح</span><span class="small muted">النجاح ${n.pass}%</span></span>
                <span class="title" style="margin:0;font-size:22px;color:#0E7C6B">${neededText(n.needed(n.pass))}</span>
            </div>
        </div>
        <div class="card">
            <div class="row" style="justify-content:space-between;align-items:center">
                <span class="col"><span class="bold" style="font-size:14px">عشان تجيب التقدير اللي اخترته</span><span class="small muted">${n.target}%</span></span>
                <span class="title" style="margin:0;font-size:22px;color:#0E7C6B">${neededText(n.needed(n.target))}</span>
            </div>
        </div>
        <p class="hint">الحسبة من مجموع المادة بس. لو كليتك بتشترط حد أدنى في الفاينل نفسه، لازم تحققه كمان. عدّل النسب على حسب لائحة مادتك.</p>` : '<div class="empty">اكتب درجتك في أعمال السنة وكام من كام، وأنا أحسبلك.</div>';

    return `${topbar('حاسبة الفاينل', 'home')}
    <div class="screen">
        <h1 class="title">محتاج كام في الفاينل؟</h1>
        <p class="sub">اكتب درجاتك اللي خدتها، وأقولك محتاج كام في الامتحان النهائي.</p>
        <div class="card">
            <div class="col" style="gap:10px">
                <div class="row" style="gap:10px">
                    <div class="col" style="flex:1;gap:6px">
                        <span class="bold" style="font-size:13px">درجتك في أعمال السنة</span>
                        <input id="calc-cw" inputmode="decimal" value="${esc(c.cw)}" placeholder="مثلاً 27" style="border:1px solid var(--line);border-radius:12px;padding:11px;font:inherit;background:var(--paper)" />
                    </div>
                    <div class="col" style="flex:1;gap:6px">
                        <span class="bold" style="font-size:13px">من كام</span>
                        <input id="calc-cwmax" inputmode="decimal" value="${esc(c.cwMax)}" placeholder="مثلاً 40" style="border:1px solid var(--line);border-radius:12px;padding:11px;font:inherit;background:var(--paper)" />
                    </div>
                </div>
                <div class="col" style="gap:6px">
                    <span class="bold" style="font-size:13px">أعمال السنة وزنها كام من المادة؟ (%)</span>
                    <input id="calc-weight" inputmode="decimal" value="${esc(c.weight)}" style="border:1px solid var(--line);border-radius:12px;padding:11px;font:inherit;background:var(--paper)" />
                </div>
                <div class="row" style="gap:10px">
                    <div class="col" style="flex:1;gap:6px">
                        <span class="bold" style="font-size:13px">درجة النجاح (%)</span>
                        <input id="calc-pass" inputmode="decimal" value="${esc(c.pass)}" style="border:1px solid var(--line);border-radius:12px;padding:11px;font:inherit;background:var(--paper)" />
                    </div>
                    <div class="col" style="flex:1;gap:6px">
                        <span class="bold" style="font-size:13px">التقدير اللي عايزه</span>
                        <select id="calc-target" style="border:1px solid var(--line);border-radius:12px;padding:11px;font:inherit;background:var(--paper)">
                            ${[['85', 'امتياز (85%)'], ['75', 'جيد جدًا (75%)'], ['65', 'جيد (65%)'], ['50', 'مقبول (50%)']].map(([v, l]) => `<option value="${v}" ${String(c.target) === v ? 'selected' : ''}>${l}</option>`).join('')}
                        </select>
                    </div>
                </div>
            </div>
        </div>
        <div id="calc-result" aria-live="polite">${rows}</div>
    </div>
    ${bottomNav('home')}`;
}

function examQuestionHeading(question, index) {
    return `<div class="exam-question" dir="${dirOf(question)}"><bdi class="exam-question-number" dir="ltr" aria-hidden="true">${index + 1}.</bdi><div>${rich(question)}</div></div>`;
}

function viewExam() {
    const ex = state.exam;
    const r = ex.result;
    const repeatedItems = (r && Array.isArray(r.repeated)) ? r.repeated.filter((it) => {
        const t = String((it && it.q) || '').trim();
        return t.length >= 20 && t.split(/\s+/).length >= 4;
    }) : [];
    const repeated = repeatedItems.length ? `<div class="card">
        <span class="bold" style="font-size:14px">أسئلة من الورقة</span>
        <ol class="sheet-list exam-questions" role="list">${repeatedItems.map((it, i) => `<li>${examQuestionHeading(it.q, i)}</li>`).join('')}</ol>
    </div>` : '';
    const topics = r && r.topics && r.topics.length ? `<div class="card">
        <span class="bold" style="font-size:14px">المواضيع اللي في الورقة</span>
        <ul class="sheet-list">${r.topics.filter((t) => (t.topic || '').trim()).map((t) => `<li><bdi>${rich(t.topic || '')}</bdi></li>`).join('')}</ul>
    </div>` : '';
    const mockItems = (Array.isArray(r?.mock) ? r.mock : []).filter((q) =>
        q && typeof q.q === 'string' && q.q.trim() && Array.isArray(q.options) &&
        q.options.length >= 2 && q.options.every((o) => typeof o === 'string' && o.trim()) &&
        Number.isInteger(Number(q.answer_index)) && q.options[Number(q.answer_index)]);
    const picks = (ex.picks && typeof ex.picks === 'object') ? ex.picks : {};
    const answeredN = mockItems.filter((_, i) => picks[i] !== undefined).length;
    const rightN = mockItems.filter((q, i) => picks[i] !== undefined && Number(picks[i]) === Number(q.answer_index)).length;
    const mock = mockItems.length ? `<div class="card">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:10px">
            <span class="bold" style="font-size:14px">امتحان تجريبي على نفس النمط</span>
            <span class="small muted">${answeredN ? rightN + ' صح من ' + answeredN : nAr(mockItems.length, 'q')}</span>
        </div>
        <ol class="sheet-list exam-questions" role="list">${mockItems.map((q, i) => {
            const picked = picks[i];
            const answered = picked !== undefined;
            return `<li>
            ${examQuestionHeading(q.q, i)}
            <div class="col" style="gap:8px;margin:8px 0">
                ${q.options.map((o, oi) => {
                    let cls = 'option';
                    if (answered) {
                        if (oi === Number(q.answer_index)) cls += ' right';
                        else if (oi === Number(picked)) cls += ' wrong';
                    }
                    return `<button class="${cls}" data-action="exam-pick" data-i="${i}" data-o="${oi}" ${answered ? 'disabled' : ''}>
                        <span class="letter">${['أ', 'ب', 'ج', 'د'][oi] || oi + 1}</span>
                        <span>${rich(o)}</span>
                    </button>`;
                }).join('')}
            </div>
            ${answered ? `<div class="why" dir="auto" style="margin-bottom:10px">${q.why ? rich(q.why) : ''}</div>` : ''}
        </li>`;
        }).join('')}</ol>
        ${answeredN && answeredN === mockItems.length ? `<div class="small muted" style="margin-top:6px">${rightN} من ${mockItems.length} صح. اللي غلطت فيه راح لوحده على بنك الأخطاء.</div>` : ''}
    </div>` : r ? '<div class="card sand">مقدرتش أطلع أسئلة تدريب كاملة من الورقة دي. جرّب نسخة أوضح.</div>' : '';
    return `${topbar('امتحان قديم', 'home')}
    <div class="screen">
        <h1 class="title">امتحان قديم</h1>
        <p class="sub">ارفع صورة أو PDF لامتحان قديم. هنطلع المواضيع اللي في الورقة ونعملك أسئلة تدريب على نفس النمط.</p>
        <label class="card row" style="cursor:pointer">
            <span class="col">
                <span class="bold" style="font-size:13.5px">${ex.loading ? 'بيقرا ويحلل…' : 'ارفع الامتحان (صورة أو PDF)'}</span>
                <span class="small muted">${ex.name ? esc(ex.name) : 'صورة من الموبايل أو ملف PDF'}</span>
            </span>
            <span class="btn small">اختار</span>
            <input type="file" accept="application/pdf,.pdf,image/*" data-action="pick-exam" ${ex.loading ? 'disabled' : ''} aria-label="ارفع امتحان قديم" style="position:absolute;width:1px;height:1px;opacity:0;overflow:hidden" />
        </label>
        ${ex.error ? `<div class="card" style="border-color:#F0C9C4;background:var(--red-soft)"><span class="small" style="color:var(--red)">${esc(ex.error)}</span></div>` : ''}
        ${ex.loading ? '<div class="empty">بيقرا الورقة ويجهّز التدريب… الصور ممكن تاخد وقت أطول.</div>' : ''}
        ${!r && !ex.loading ? `<div class="col" style="gap:10px">
            <div class="card sand">
                <div class="col" style="gap:8px">
                    <span class="bold">هتطلع إيه من الرفع</span>
                    <span class="small muted">ملخص للمواضيع والأسئلة اللي في الورقة، وأسئلة تدريب بإجابات مخفية لحد ما تراجعها.</span>
                </div>
            </div>
            <div class="card">
                <div class="col" style="gap:6px">
                    <span class="bold" style="font-size:13.5px">عشان النتيجة تبقى أدق</span>
                    <span class="small muted">بنحلّل ملف واحد في كل مرة. رفع ملف جديد بيبدّل النتيجة القديمة، ومش بنقارن بين السنين.</span>
                    <span class="small muted">لو الصورة مش واضحة، صوّر الورقة على الطرابيزة بإضاءة قوية من فوق.</span>
                </div>
            </div>
            <button class="btn ghost" data-action="nav" data-to="library">افتح محاضرة واعمل ورقة المراجعة</button>
        </div>` : ''}
        ${repeated}${topics}${mock}
        ${r ? '<button class="btn" data-action="print-sheet" style="width:100%;margin-top:6px">اطبع أو خزّن PDF</button>' : ''}
    </div>
    ${bottomNav('home')}`;
}

function recentSearches() {
    try { return JSON.parse(localStorage.getItem('doctory.recentSearch') || '[]').filter((x) => typeof x === 'string'); } catch (e) { return []; }
}
function pushRecentSearch(q) {
    const v = String(q || '').trim();
    if (v.length < 2) return;
    const list = recentSearches().filter((x) => x !== v);
    list.unshift(v);
    try { localStorage.setItem('doctory.recentSearch', JSON.stringify(list.slice(0, 6))); } catch (e) { /* ignore */ }
}
function searchHints() {
    const recent = recentSearches();
    const sugg = [];
    (state.lectures || []).forEach((l) => {
        const d = l.data || {};
        (d.key_points || []).forEach((p) => {
            const t = String((p && p.term) || '').trim();
            if (t && t.length < 40 && sugg.indexOf(t) < 0) sugg.push(t);
        });
    });
    const chip = (q, cls) => `<button class="chip ${cls || ''}" data-action="search-go" data-q="${esc(q)}">${esc(q)}</button>`;
    return `<div class="col" style="gap:16px">
        ${recent.length ? `<div class="col" style="gap:8px"><span class="small muted">آخر بحث</span><div class="row wrap" style="gap:8px">${recent.map((q) => chip(q, 'on')).join('')}</div></div>` : ''}
        ${sugg.length ? `<div class="col" style="gap:8px"><span class="small muted">جرّب من محاضراتك</span><div class="row wrap" style="gap:8px">${sugg.slice(0, 8).map((q) => chip(q)).join('')}</div></div>` : ''}
        <div class="empty">ابحث في الملخصات والنقط والكروت والأسئلة والنصوص بتاعة كل محاضراتك.</div>
    </div>`;
}

async function showTerm(term) {
    if (!term) return;
    const lec = state.lectures.find((l) => l.id === state.route.id);
    const d = (lec && lec.data) || {};
    const context = [d.summary, (d.key_points || []).map((k) => (k.term || '') + ': ' + (k.explanation || '')).join(' | ')]
        .filter(Boolean).join('\n').slice(0, 1800);
    state.ui.term = { term, meaning: '', loading: true };
    render();
    try {
        const out = await callApi('/term', { term, context });
        state.ui.term = { term, meaning: out.meaning || '', loading: false };
    } catch (err) {
        state.ui.term = { term, meaning: (err && err.message) || 'مش قادر أجيب المعنى دلوقتي.', loading: false };
    }
    render();
}

function viewSearch() {
    const q = (state.ui.search || '').trim();
    const low = (t) => String(t).toLowerCase();
    const all = searchIndex();
    const hits = q ? all.filter((r) => low(r.text).indexOf(low(q)) >= 0 || low(r.title).indexOf(low(q)) >= 0) : [];
    const list = hits.slice(0, 40).map((r) => {
        const idx = Math.max(0, low(r.text).indexOf(low(q)));
        const snippet = r.text.slice(Math.max(0, idx - 30), idx + 130);
        return `<button class="card" data-action="open-at" data-id="${r.id}" data-tab="${r.tab}" style="text-align:right;width:100%;margin-bottom:8px">
            <span class="col" style="gap:4px">
                <span class="row" style="justify-content:space-between;width:100%"><span class="bold" style="font-size:13px">${rich(r.title)}</span><span class="pill">${r.label}</span></span>
                <span class="small muted">…${rich(snippet)}…</span>
            </span>
        </button>`;
    }).join('');
    return `${topbar('بحث في محاضراتك')}
    <div class="screen">
        <input id="searchinput" placeholder="اكتب كلمة… مثلاً sodium channels" value="${esc(q)}" style="width:100%;border:1px solid var(--line);border-radius:14px;padding:13px;font:inherit;background:var(--paper);box-sizing:border-box" />
        ${q ? (hits.length ? `<div class="small muted" style="margin:12px 2px">${nAr(hits.length, 'res')} في ${nAr(state.lectures.filter((l) => l.status === 'ready').length, 'lec')}</div>${list}` : '<div class="empty">مفيش نتائج. جرّب كلمة تانية.</div>')
        : searchHints()}
    </div>
    ${bottomNav('search')}`;
}

function viewSettings() {
    const s = state.settings;
    return `
    ${topbar('حسابي')}
    <div class="screen">
        <div class="card">
            <div class="row">
                <div class="col">
                    <span class="bold" style="font-size:13.5px">استخدامك النهارده</span>
                    <span class="small muted">${state.quota ? `${state.quota.used} من ${state.quota.limit} محاضرات` : 'بيتحسب أول ما تفرّغ محاضرة'}</span>
                </div>
                <span class="pill">${DAILY_LIMIT} في اليوم</span>
            </div>
            <p class="hint">الحد بيرجع تاني كل يوم الساعة 12 بالليل.</p>
        </div>

        <div class="card">
            <div class="field">
                <label for="fullname">اسمك</label>
                <input id="fullname" value="${esc(s.name || '')}" placeholder="محمد" style="border:1px solid var(--line);border-radius:12px;padding:11px;font:inherit;background:var(--paper)" />
            </div>
            <div class="field" style="margin-top:10px">
                <label for="faculty">الكلية</label>
                <input id="faculty" value="${esc(s.faculty)}" placeholder="مثلاً كلية الصيدلة - جامعة الدلتا" style="border:1px solid var(--line);border-radius:12px;padding:11px;font:inherit;background:var(--paper)" />
            </div>
            <div class="field" style="margin-top:10px">
                <label for="year">الفرقة</label>
                <select id="year">
                    ${[''].concat(YEARS).map((y) => `<option value="${y}" ${normYear(s.year) === y ? 'selected' : ''}>${y || 'اختار الفرقة'}</option>`).join('')}
                </select>
            </div>
            <button class="btn ghost small" data-action="save-profile" style="margin-top:12px;width:100%">احفظ</button>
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
                <div class="col">
                    <span class="bold" style="font-size:13px">وضع مريح للعين${newBadge('comfort')}</span>
                    <span class="small muted">خلفية دافية وخط أكبر شوية، مناسب للمذاكرة بالليل</span>
                </div>
                <input type="checkbox" id="warmmode" ${s.warm ? 'checked' : ''} style="width:22px;height:22px;accent-color:#0E7C6B" />
            </div>
        </div>

        <div class="card">
            <div class="row">
                <span class="col"><span class="bold" style="font-size:13px">النسخة</span><span class="small muted">${APP_VERSION}</span></span>
                <button class="btn small ghost" data-action="check-update">دوّر على تحديث</button>
            </div>
        </div>

        <button class="btn danger" data-action="wipe">امسح كل البيانات من الجهاز</button>
        <p class="hint" style="text-align:center">التطبيق مجاني بالكامل، ومفيش اشتراك شهري. محاضراتك بتظهر على الجهاز ده. لما تطلب التفريغ أو التحليل، الصوت أو النص بيتبعت لخدمة المعالجة. لو في طابور، التسجيل ممكن يتخزّن مؤقتًا عشان المعالجة تكمّل.</p>
    </div>
    ${bottomNav('settings')}`;
}

/* ---------------- render ---------------- */

function currentLectureQuestions() {
    const lec = state.lectures.find((l) => l.id === state.route.id);
    return (lec && lec.data && lec.data.questions) || [];
}

/* ---------------- الصوت: صوت الجهاز العربي الأول، وجوجل خطة ب ---------------- */

let ttsAudio = null;
let ttsStop = false;

function pickArVoice() {
    if (!('speechSynthesis' in window)) return null;
    const vs = window.speechSynthesis.getVoices() || [];
    const score = (v) => {
        const lang = String(v.lang || '').toLowerCase().replace('_', '-');
        let sc = 0;
        if (lang === 'ar-eg') sc += 100;
        else if (lang.indexOf('ar-eg') === 0) sc += 90;
        else if (lang.indexOf('ar') === 0) sc += 50;
        else return -1;
        const n = String(v.name || '').toLowerCase();
        if (/female|salma|hala|zeina|sana|amina|layla|laila|mariam|nour/.test(n)) sc += 20;
        if (/male|majed|maged|naayf|shakir|hamed/.test(n)) sc -= 15;
        if (v.localService) sc += 5;
        return sc;
    };
    let best = null;
    let bestScore = 0;
    vs.forEach((v) => { const sc = score(v); if (sc > bestScore) { best = v; bestScore = sc; } });
    return best;
}

const AR_CHAR = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

function pickEnVoice() {
    if (!('speechSynthesis' in window)) return null;
    const vs = window.speechSynthesis.getVoices() || [];
    const score = (v) => {
        const lang = String(v.lang || '').toLowerCase().replace('_', '-');
        let sc = 0;
        if (lang === 'en-us' || lang === 'en-gb') sc += 100;
        else if (lang.indexOf('en') === 0) sc += 60;
        else return -1;
        const n = String(v.name || '').toLowerCase();
        if (/google/.test(n)) sc += 25;
        if (/samantha|aria|jenny|zira|victoria|serena|emma|ava|allison|susan|karen|moira|tessa|female/.test(n)) sc += 20;
        if (/male|david|mark|guy|alex|daniel|fred|george/.test(n)) sc -= 10;
        if (v.localService) sc += 5;
        if (lang === 'en-us') sc += 3;
        return sc;
    };
    let best = null;
    let bestScore = 0;
    vs.forEach((v) => { const sc = score(v); if (sc > bestScore) { best = v; bestScore = sc; } });
    return best;
}

function pickVoiceFor(lang) {
    return lang === 'ar' ? pickArVoice() : pickEnVoice();
}

function splitByLang(text) {
    const s = String(text || '');
    const out = [];
    let cur = '';
    let curLang = '';
    const flush = () => {
        const t = cur.trim();
        if (t && /[A-Za-z\u0600-\u06FF]/.test(t)) out.push({ lang: curLang || 'en', text: t });
        cur = ''; curLang = '';
    };
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        let lang = '';
        if (AR_CHAR.test(ch)) lang = 'ar';
        else if (/[A-Za-z]/.test(ch)) lang = 'en';
        if (lang && curLang && lang !== curLang) flush();
        if (lang && !curLang) curLang = lang;
        cur += ch;
    }
    flush();
    return out;
}

function ttsEngineLabel() {
    return 'التعليق الصوتي بصوت دكتوري · لو الصوت مش جاهز في اللحظة دي، الطلب بيتحفظ في الطابور وبيتعملك لوحده.';
}

function splitForTts(text, max) {
    const sents = String(text).split(/(?<=[.!?،؛:\n])\s+/);
    const parts = [];
    let cur = '';
    sents.forEach((sen) => {
        if ((cur ? cur + ' ' : '') .length + sen.length <= max) cur = (cur ? cur + ' ' : '') + sen;
        else { if (cur) parts.push(cur); cur = sen; }
    });
    if (cur) parts.push(cur);
    const out = [];
    parts.forEach((p) => {
        let rest = p;
        while (rest.length > max) { out.push(rest.slice(0, max)); rest = rest.slice(max); }
        if (rest) out.push(rest);
    });
    return out;
}

async function speakText(text, onEnd) {
    stopSpeech();
    ttsStop = false;
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) { toast('مفيش حاجة تتقرا.'); return; }
    if (!('speechSynthesis' in window)) { toast('جهازك مش بيدعم القراءة الصوتية.'); return; }
    if (!(window.speechSynthesis.getVoices() || []).length) {
        await new Promise((r) => {
            let done = false;
            const fin = () => { if (!done) { done = true; r(); } };
            try { window.speechSynthesis.onvoiceschanged = fin; } catch (e) { /* ignore */ }
            setTimeout(fin, 1200);
        });
    }
    const segs = splitByLang(clean);
    if (!segs.length) { toast('مفيش حاجة تتقرا.'); return; }
    for (let i = 0; i < segs.length; i++) {
        if (ttsStop) return;
        const seg = segs[i];
        const voice = pickVoiceFor(seg.lang);
        await new Promise((resolve) => {
            const u = new SpeechSynthesisUtterance(seg.text);
            if (voice) u.voice = voice;
            u.lang = (voice && voice.lang) || (seg.lang === 'ar' ? 'ar-EG' : 'en-US');
            u.rate = 0.95;
            u.pitch = 1;
            u.onend = resolve;
            u.onerror = resolve;
            window.speechSynthesis.speak(u);
        });
    }
    if (!ttsStop && onEnd) onEnd();
}

function stopSpeech() {
    ttsStop = true;
    try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    try { if (ttsAudio) { ttsAudio.pause(); ttsAudio = null; } } catch (e) { /* ignore */ }
}

let voiceLocalOnly = false; // لما صوت دكتوري (Puck) يقع: بنقرا بصوت الجهاز ونعلّم إنه وضع مؤقت
const TTS_QUEUED_MSG = 'الصوت في الطابور — هيتعمل بصوت دكتوري وهتلاقيه جاهز بعد شوية. مش محتاج تعيد حاجة، واللي اتعمل محفوظ.';
async function ttsFetch(url) {
    const r = await fetch(url);
    if (r.status === 202) { voiceLocalOnly = true; } else if (!r.ok) { voiceLocalOnly = true; }
    if (r.status === 202) {
        let d = null;
        try { d = await r.json(); } catch (e) { d = null; }
        const err = new Error(TTS_QUEUED_MSG);
        err.queued = true;
        err.queueId = (d && d.queueId) || '';
        throw err;
    }
    return r;
}

async function queueTtsJob(opts) {
    try {
        const lec = (state.lectures || []).find((l) => l && l.id === ((state.route && state.route.id) || '')) || null;
        const r = await fetch(API_BASE + '/tts-job', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                text: String(opts.text || '').slice(0, 60000),
                lang: opts.lang || 'ar',
                voice: TTS_VOICE,
                lecture: (state.route && state.route.id) || '',
                title: (lec && lec.title) || '',
                kind: opts.kind || 'video',
                device: deviceId(),
            }),
        });
        const d = await r.json().catch(() => null);
        return (d && d.queueId) || '';
    } catch (e) { return ''; }
}

async function fetchTtsBuffer(text) {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const segs = splitByLang(text);
    const bufs = [];
    for (let i = 0; i < segs.length; i++) {
        const parts = splitForTts(segs[i].text, 190);
        for (let k = 0; k < parts.length; k++) {
            const lang = segs[i].lang === 'ar' ? 'ar' : 'en';
            let r;
            try {
                r = await ttsFetch(API_BASE + '/tts2?voice=' + TTS_VOICE + '&lang=' + lang + '&noq=1&text=' + encodeURIComponent(parts[k]));
            } catch (e) {
                if (e && e.queued) { try { await ac.close(); } catch (e2) { /* ignore */ } await queueTtsJob({ text: clean, lang: 'ar+en', kind: 'read' }); }
                throw e;
            }
            if (!r.ok) { try { await ac.close(); } catch (e) { /* ignore */ } throw new Error('الصوت مش راضي يتعمل دلوقتي. جرّب تاني بعد شوية.'); }
            const ab = await r.arrayBuffer();
            const b = await ac.decodeAudioData(ab.slice(0));
            bufs.push(b);
        }
    }
    const rate = ac.sampleRate;
    const total = bufs.reduce((n, b) => n + b.length, 0);
    const out = ac.createBuffer(1, total, rate);
    let off = 0;
    bufs.forEach((b) => { out.getChannelData(0).set(b.getChannelData(0), off); off += b.length; });
    try { await ac.close(); } catch (e) { /* ignore */ }
    return out;
}

function drawScene(ctx2d, W, H, scene, el, idx, total) {
    const land = W > H;
    const M = Math.round(W * 0.075);
    const ease = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
    ctx2d.fillStyle = '#FFFFFF';
    ctx2d.fillRect(0, 0, W, H);
    ctx2d.fillStyle = '#0E7C6B';
    ctx2d.fillRect(0, 0, W, 10);
    const prog = scene.dur ? Math.min(1, el / scene.dur) : 0;
    ctx2d.fillStyle = '#0E7C6B';
    ctx2d.fillRect(0, 10, W * prog, 4);
    ctx2d.textAlign = 'left';
    ctx2d.direction = 'ltr';
    ctx2d.font = '500 ' + Math.round(W * 0.022) + 'px Inter, sans-serif';
    ctx2d.fillStyle = '#8A9A96';
    ctx2d.fillText(String(idx + 1) + ' / ' + total, M, Math.round(H * 0.085));
    const tIn = ease((el - 0.05) / 0.55);
    const titleSize = Math.round(W * (land ? 0.058 : 0.062));
    ctx2d.font = '600 ' + titleSize + 'px "IBM Plex Sans Arabic", Inter, sans-serif';
    const titleLatin = /^[A-Za-z]/.test(String(scene.title || '').trim());
    ctx2d.textAlign = land || titleLatin ? 'left' : 'right';
    ctx2d.direction = titleLatin ? 'ltr' : 'rtl';
    ctx2d.fillStyle = '#111A18';
    const titleY = Math.round(H * (land ? 0.26 : 0.24)) + Math.round((1 - tIn) * 24);
    ctx2d.globalAlpha = tIn;
    const titleLines = wrapText(String(scene.title || ''), land ? 34 : 24, 2);
    const tLh = Math.round(titleSize * 1.35);
    titleLines.forEach((ln, i) => {
        const x = land || titleLatin ? M : W - M;
        ctx2d.fillText(ln, x, titleY + i * tLh);
    });
    ctx2d.globalAlpha = 1;
    const bodySize = Math.round(W * (land ? 0.034 : 0.043));
    const bLh = Math.round(bodySize * 1.7);
    let y = titleY + titleLines.length * tLh + Math.round(H * 0.06);
    ctx2d.font = '400 ' + bodySize + 'px "IBM Plex Sans Arabic", Inter, sans-serif';
    (scene.lines || []).slice(0, 4).forEach((ln, i) => {
        const p = ease((el - 0.35 - i * 0.18) / 0.5);
        if (p <= 0) return;
        ctx2d.globalAlpha = p;
        ctx2d.fillStyle = '#33403C';
        const lnLatin = /^[A-Za-z]/.test(String(ln || '').trim());
        ctx2d.direction = lnLatin ? 'ltr' : 'rtl';
        ctx2d.textAlign = land || lnLatin ? 'left' : 'right';
        const x = land || lnLatin ? M : W - M;
        wrapText(String(ln || ''), land ? 52 : 34, 3).forEach((piece) => {
            ctx2d.fillText(piece, x, y);
            y += bLh;
        });
        y += Math.round(bLh * 0.35);
    });
    ctx2d.globalAlpha = 1;
    const capIn = ease((el - 0.9) / 0.5);
    if (capIn > 0 && scene.cap) {
        const capSize = Math.round(W * (land ? 0.026 : 0.032));
        const capH = Math.round(capSize * 3.4);
        const capY = H - Math.round(H * (land ? 0.16 : 0.18)) - capH;
        ctx2d.globalAlpha = capIn;
        ctx2d.fillStyle = '#F4F2EC';
        ctx2d.fillRect(M, capY, W - M * 2, capH);
        ctx2d.fillStyle = '#0E7C6B';
        ctx2d.fillRect(M, capY, 6, capH);
        ctx2d.font = '400 ' + capSize + 'px "IBM Plex Sans Arabic", Inter, sans-serif';
        ctx2d.fillStyle = '#44514C';
        ctx2d.direction = 'rtl';
        ctx2d.textAlign = 'right';
        const capLines = wrapText(String(scene.cap || ''), land ? 60 : 30, 2);
        capLines.forEach((ln, i) => ctx2d.fillText(ln, W - M - 16, capY + Math.round(capSize * 1.5) + i * Math.round(capSize * 1.5)));
        ctx2d.globalAlpha = 1;
    }
    ctx2d.font = '500 ' + Math.round(W * 0.02) + 'px "IBM Plex Sans Arabic", sans-serif';
    ctx2d.fillStyle = '#8A9A96';
    ctx2d.textAlign = 'left';
    ctx2d.direction = 'ltr';
    ctx2d.fillText('Doctory', M, H - Math.round(H * 0.05));
}


/* ---------------- فيديو الشرح: سكريبت + صوت + سلايدات ---------------- */

function chunkText(s, max) {
    const words = String(s || '').split(/\s+/).filter(Boolean);
    const out = [];
    let cur = '';
    words.forEach((w) => {
        if ((cur + ' ' + w).trim().length > max && cur) { out.push(cur); cur = w; }
        else cur = (cur + ' ' + w).trim();
    });
    if (cur) out.push(cur);
    return out;
}

async function ttsBufferFor(text, lang, ac) {
    const parts = chunkText(text, 190);
    const bufs = [];
    for (const p of parts) {
        const url = API_BASE + '/tts2?voice=' + TTS_VOICE + '&lang=' + (lang === 'en' ? 'en' : 'ar') + '&noq=1&text=' + encodeURIComponent(p);
        let r;
        try { r = await ttsFetch(url); } catch (e) {
            if (e && e.queued) await queueTtsJob({ text, lang: lang === 'en' ? 'en' : 'ar', kind: 'video' });
            throw e;
        }
        if (!r.ok) throw new Error('الصوت مش راضي يتعمل دلوقتي. جرّب تاني بعد شوية.');
        const ab = await r.arrayBuffer();
        bufs.push(await ac.decodeAudioData(ab));
    }
    return bufs;
}

async function buildSlideAudio(segments, onProgress) {
    const ac = new OfflineAudioContext(1, 48000, 48000);
    const jobs = [];
    segments.forEach((seg, si) => {
        chunkText(seg.text, 190).forEach((piece, pi) => {
            jobs.push({ si, pi, piece, lang: seg.lang });
        });
    });
    const got = new Array(jobs.length);
    let next = 0;
    let doneCount = 0;
    const worker = async () => {
        while (next < jobs.length) {
            const k = next++;
            const job = jobs[k];
            const url = API_BASE + '/tts2?voice=' + TTS_VOICE + '&lang=' + (job.lang === 'en' ? 'en' : 'ar') + '&noq=1&text=' + encodeURIComponent(job.piece);
            const r = await ttsFetch(url);
            if (!r.ok) throw new Error('الصوت مش راضي يتعمل دلوقتي. جرّب تاني بعد شوية.');
            const ab = await r.arrayBuffer();
            got[k] = { si: job.si, pi: job.pi, buf: await ac.decodeAudioData(ab) };
            doneCount++;
            if (onProgress) onProgress(doneCount, jobs.length);
        }
    };
    try {
        await Promise.all([worker(), worker(), worker(), worker()]);
    } catch (e) {
        if (e && e.queued) {
            const full = segments.map((sg) => String(sg.text || '').trim()).filter(Boolean).join('\n');
            await queueTtsJob({ text: full, lang: 'ar+en', kind: 'video' });
        }
        throw e;
    }
    const decoded = segments.map((seg) => ({ seg, bufs: [], dur: 0 }));
    got.slice().sort((x, y) => (x.si - y.si) || (x.pi - y.pi)).forEach((g) => {
        decoded[g.si].bufs.push(g.buf);
        decoded[g.si].dur += g.buf.duration;
    });
    const gap = 0.25;
    const total = decoded.reduce((n, d) => n + d.dur + gap, 0) + 0.2;
    const off = new OfflineAudioContext(1, Math.ceil(total * 48000), 48000);
    let t = 0.1;
    const starts = [];
    decoded.forEach((d) => {
        starts.push(t);
        d.bufs.forEach((b) => {
            const src = off.createBufferSource();
            src.buffer = b;
            src.connect(off.destination);
            src.start(t);
            t += b.duration;
        });
        t += gap;
    });
    const rendered = await off.startRendering();
    return { audio: rendered, starts, decoded, total };
}

async function slideScript(slide, idx, total, prevTitle, nextTitle) {
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
        try {
            const r = await fetch(API_BASE + '/script', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    index: idx, total, title: slide.title || '', text: slide.text || '',
                    prev: prevTitle || '', next: nextTitle || '',
                }),
            });
            const j = await r.json();
            if (r.ok) return j;
            lastErr = new Error(j.error || 'مش قادر أكتب سكريبت الشرح.');
            if (r.status !== 429 && r.status < 500) throw lastErr;
        } catch (e) {
            lastErr = e;
        }
        await new Promise((r2) => setTimeout(r2, 4000 * (attempt + 1)));
    }
    throw lastErr || new Error('مش قادر أكتب سكريبت الشرح.');
}

function explainSlides(lec) {
    const d = lec.data || {};
    const pages = Array.isArray(d.pages) ? d.pages : [];
    if (pages.length) return pages.map((p, i) => ({ n: i + 1, title: p.title || ('Slide ' + (i + 1)), text: p.text || '' }));
    const pts = (d.key_points || []).slice(0, 12);
    if (pts.length) return pts.map((p, i) => ({ n: i + 1, title: p.term || ('Slide ' + (i + 1)), text: (p.explanation || '') + ' ' + (p.ar || '') }));
    return [];
}

function speakLectureLocally(lec) {
    const d = (lec && lec.data) || {};
    const pts = (d.key_points || []).map(function (p) { return String((p && (p.text || p.title)) || p || '').trim(); }).filter(Boolean);
    const text = [d.title, d.summary].concat(pts).filter(Boolean).join('. ');
    if (!text) { toast('مفيش شرح يتقرا.'); return; }
    voiceLocalOnly = true;
    try { render(); } catch (e) { /* ignore */ }
    toast('بنقرا الشرح بصوت الجهاز — وضع مؤقت');
    speakText(text, function () { toast('خلص الشرح'); });
}

async function makeExplainVideo(lec) {
    const slides = explainSlides(lec);
    if (!slides.length) { toast('مفيش سلايدات أو نقاط أعمل منها فيديو.'); return; }
    const wantOrient = (state.video && state.video.orient) || 'portrait';
    state.video = { busy: true, pct: 1, stage: 'بجهّز السلايدات', url: '', err: '', orient: wantOrient, slide: 0, slides: slides.length };
    render();
    try {
        const land = wantOrient === 'landscape';
        const W = land ? 1280 : 720;
        const H = land ? 720 : 1280;
        const FPS = 24;
        const plan = [];
        for (let i = 0; i < slides.length; i++) {
            state.video.stage = 'بيكتب سكريبت السلايد ' + (i + 1) + ' من ' + slides.length;
            state.video.pct = Math.round(1 + (i / slides.length) * 20);
            renderVideoCard();
            const sc = await slideScript(slides[i], i + 1, slides.length, slides[i - 1] && slides[i - 1].title, slides[i + 1] && slides[i + 1].title);
            plan.push({ slide: slides[i], script: sc });
        }
        // الفيديو بيتكتب على القرص (OPFS) بدل الرام، عشان محاضرة ساعة ما تفجّرش التاب.
        let opfsFile = null;
        let target;
        try {
            const root = await navigator.storage.getDirectory();
            const fh = await root.getFileHandle('doctory-video-' + Date.now() + '.mp4', { create: true });
            const w = await fh.createWritable();
            target = new Mp4Muxer.FileSystemWritableFileStreamTarget(w);
            opfsFile = { fh: fh, w: w };
        } catch (e) {
            target = new Mp4Muxer.ArrayBufferTarget();
        }
        const muxer = new Mp4Muxer.Muxer({
            target: target,
            video: { codec: 'avc', width: W, height: H },
            audio: { codec: 'opus', sampleRate: 48000, numberOfChannels: 1 },
            fastStart: opfsFile ? false : 'in-memory',
        });
        const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => { throw e; } });
        venc.configure({ codec: 'avc1.42001f', width: W, height: H, bitrate: land ? 1600000 : 1300000, framerate: FPS });
        const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: (e) => { throw e; } });
        aenc.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 64000 });
        const cv = document.createElement('canvas');
        cv.width = W; cv.height = H;
        cv.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1';
        document.body.appendChild(cv);
        const g = cv.getContext('2d');
        let t = 0;
        for (let i = 0; i < plan.length; i++) {
            const item = plan[i];
            state.video.slide = i + 1;
            state.video.stage = 'بيجهّز صوت السلايد ' + (i + 1) + ' من ' + plan.length;
            renderVideoCard();
            let pageImg = null;
            if (lec.hasPdf && item.slide.n) {
                try { pageImg = await renderPdfPage(lec.id, item.slide.n, W, H); } catch (e) { pageImg = null; }
            }
            const built = await buildSlideAudio(item.script.segments || [], (k, n) => {
                state.video.stage = 'صوت السلايد ' + (i + 1) + ' (' + k + '/' + n + ')';
                renderVideoCard();
            });
            // audio chunks
            const data = built.audio.getChannelData(0);
            const step = 960;
            for (let off = 0; off < data.length; off += step) {
                const slice = data.subarray(off, Math.min(off + step, data.length));
                const ad = new AudioData({
                    format: 'f32-planar', sampleRate: 48000, numberOfFrames: slice.length,
                    numberOfChannels: 1, timestamp: Math.round((t + off / 48000) * 1e6), data: new Float32Array(slice),
                });
                aenc.encode(ad);
                ad.close();
                while (aenc.encodeQueueSize > 30) await new Promise((r) => setTimeout(r, 4));
            }
            // video frames
            const dur = built.total;
            const frames = Math.max(1, Math.round(dur * FPS));
            for (let f = 0; f < frames; f++) {
                const ft = (f / FPS);
                drawExplain(g, W, H, item, built, ft, pageImg);
                const vf = new VideoFrame(cv, { timestamp: Math.round((t + ft) * 1e6), duration: Math.round(1e6 / FPS) });
                venc.encode(vf, { keyFrame: f % (FPS * 2) === 0 });
                vf.close();
                while (venc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 3));
                if (f % 12 === 0) {
                    state.video.pct = Math.round(21 + ((i + f / frames) / plan.length) * 78);
                    state.video.stage = 'بيرسم السلايد ' + (i + 1) + ' من ' + plan.length;
                    renderVideoCard();
                    await new Promise((r) => setTimeout(r, 0));
                }
            }
            t += dur;
        }
        await venc.flush();
        await aenc.flush();
        muxer.finalize();
        try { cv.remove(); } catch (e) { /* ignore */ }
        let blob;
        if (opfsFile) {
            await opfsFile.w.close();
            blob = await opfsFile.fh.getFile();
        } else {
            blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
        }
        if (!blob.size) throw new Error('الفيديو طلع فاضي. جرّب تاني.');
        if (state.video.url) { try { URL.revokeObjectURL(state.video.url); } catch (e) { /* ignore */ } }
        state.video = { busy: false, pct: 100, stage: '', url: URL.createObjectURL(blob), err: '', orient: wantOrient, bytes: blob.size };
        render();
    } catch (e) {
        const voiceFail = !!(e && (e.queued || /الصوت/.test(String(e.message || ''))));
        if (voiceFail) voiceLocalOnly = true;
        state.video = { busy: false, pct: 0, stage: '', url: '', err: voiceFail ? 'صوت دكتوري مش متاح دلوقتي (حصة الصوت اليومية خلصت). الشرح اتحفظ في الطابور، وتقدر تسمعه حالًا بصوت الجهاز — وضع مؤقت.' : ((e && e.message) || 'مش قادر أعمل الفيديو.'), orient: wantOrient, local: voiceFail };
        render();
    }
}

async function renderPdfPage(lecId, pageNo, W, H) {
    const blob = await idbGet(lecId + '.pdf');
    if (!blob) return null;
    const pdfjs = await loadPdfJs();
    const doc = await pdfjs.getDocument({ data: await blob.arrayBuffer() }).promise;
    if (pageNo > doc.numPages) return null;
    const page = await doc.getPage(pageNo);
    const base = page.getViewport({ scale: 1 });
    const boxW = Math.round(W * 0.9);
    const scale = (boxW * 2) / base.width;
    const vp = page.getViewport({ scale: scale });
    const cv = document.createElement('canvas');
    cv.width = Math.round(vp.width);
    cv.height = Math.round(vp.height);
    await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
    return trimCanvas(cv);
}

function trimCanvas(cv) {
    const g = cv.getContext('2d');
    const w = cv.width;
    const h = cv.height;
    let data;
    try { data = g.getImageData(0, 0, w, h).data; } catch (e) { return cv; }
    let top = h, left = w, right = 0, bottom = 0;
    for (let y = 0; y < h; y += 2) {
        for (let x = 0; x < w; x += 2) {
            const i = (y * w + x) * 4;
            const lum = (data[i] * 0.3) + (data[i + 1] * 0.59) + (data[i + 2] * 0.11);
            if (lum < 244 && data[i + 3] > 20) {
                if (y < top) top = y;
                if (y > bottom) bottom = y;
                if (x < left) left = x;
                if (x > right) right = x;
            }
        }
    }
    if (right <= left || bottom <= top) return cv;
    const pad = Math.round(w * 0.01);
    left = Math.max(0, left - pad); top = Math.max(0, top - pad);
    right = Math.min(w - 1, right + pad); bottom = Math.min(h - 1, bottom + pad);
    const cw = right - left + 1;
    const ch = bottom - top + 1;
    if (cw < w * 0.08 || ch < h * 0.08) return cv;
    const out = document.createElement('canvas');
    out.width = cw; out.height = ch;
    out.getContext('2d').drawImage(cv, left, top, cw, ch, 0, 0, cw, ch);
    return out;
}

function drawExplain(g, W, H, item, built, ft, pageImg) {
    const land = W > H;
    const M = Math.round(W * 0.07);
    g.fillStyle = '#FFFFFF';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#0E7C6B';
    g.fillRect(0, 0, W, 8);
    // أي سيجمنت إحنا فيه دلوقتي
    let cur = 0;
    for (let i = 0; i < built.starts.length; i++) {
        if (ft >= built.starts[i] - 0.1) cur = i;
    }
    const seg = (built.decoded[cur] && built.decoded[cur].seg) || { lang: 'ar', kind: 'explain', text: '' };
    const titleSize = Math.round(W * (land ? 0.056 : 0.062));
    if (!pageImg) {
        g.fillStyle = '#111A18';
        g.font = '600 ' + titleSize + 'px "IBM Plex Sans Arabic", Inter, sans-serif';
        g.direction = 'ltr';
        g.textAlign = 'left';
        wrapText(item.slide.title || '', land ? 40 : 22, 2).forEach((ln, i) => {
            g.fillText(ln, M, Math.round(H * 0.13) + i * Math.round(titleSize * 1.3));
        });
    }
    let bodyTop = Math.round(H * (land ? 0.26 : 0.25));
    if (pageImg) {
        const maxW = Math.round(W * 0.9);
        const maxH = Math.round(H * (land ? 0.52 : 0.46));
        const k = Math.min(maxW / pageImg.width, maxH / pageImg.height);
        const dw = Math.round(pageImg.width * k);
        const dh = Math.round(pageImg.height * k);
        const bx = Math.round((W - dw) / 2);
        const by = Math.round(H * (land ? 0.11 : 0.1));
        g.fillStyle = '#FFFFFF';
        g.fillRect(bx - 4, by - 4, dw + 8, dh + 8);
        g.strokeStyle = '#E6E3DA';
        g.lineWidth = 2;
        g.strokeRect(bx - 4, by - 4, dw + 8, dh + 8);
        g.drawImage(pageImg, bx, by, dw, dh);
        bodyTop = by + dh + Math.round(H * 0.045);
    }
    // شرح عربي كبير في النص
    const bodySize = Math.round(W * (land ? 0.04 : 0.052));
    g.font = '400 ' + bodySize + 'px "IBM Plex Sans Arabic", Inter, sans-serif';
    g.fillStyle = seg.lang === 'en' ? '#0E7C6B' : '#33403C';
    g.direction = seg.lang === 'en' ? 'ltr' : 'rtl';
    g.textAlign = seg.lang === 'en' ? 'left' : 'right';
    const x = seg.lang === 'en' ? M : W - M;
    let y = bodyTop;
    const lines = wrapText(seg.text || '', land ? 52 : 28, 6);
    const lineH = Math.round(bodySize * 1.75);
    // القلم: بنحسب إحنا فين في الكلام وبنعلّم السطر اللي بيتقرا دلوقتي
    const segStart = built.starts[cur] || 0;
    const segDur = (built.decoded[cur] && built.decoded[cur].dur) || 1;
    const prog = Math.max(0, Math.min(1, (ft - segStart) / segDur));
    const totalChars = lines.reduce((n, l) => n + l.length, 0) || 1;
    let upto = prog * totalChars;
    let penX = x;
    let penY = y;
    lines.forEach((ln, li) => {
        const lineY = y + li * lineH;
        const lineChars = ln.length;
        const take = Math.max(0, Math.min(lineChars, upto));
        if (take > 0) {
            const shown = ln.slice(0, Math.ceil(take));
            const w = g.measureText(shown).width;
            const pad = Math.round(bodySize * 0.18);
            g.fillStyle = 'rgba(14,124,107,0.10)';
            if (seg.lang === 'en') g.fillRect(x - pad, lineY - bodySize * 0.95, w + pad * 2, bodySize * 1.35);
            else g.fillRect(x - w - pad, lineY - bodySize * 0.95, w + pad * 2, bodySize * 1.35);
            g.fillStyle = 'rgba(14,124,107,0.85)';
            const underY = lineY + Math.round(bodySize * 0.34);
            if (seg.lang === 'en') g.fillRect(x, underY, w, Math.max(2, Math.round(bodySize * 0.09)));
            else g.fillRect(x - w, underY, w, Math.max(2, Math.round(bodySize * 0.09)));
            penX = seg.lang === 'en' ? x + w : x - w;
            penY = underY;
        }
        upto -= lineChars;
        g.fillStyle = seg.lang === 'en' ? '#0E7C6B' : '#33403C';
        g.fillText(ln, x, lineY);
    });
    if (prog > 0.02) {
        g.beginPath();
        g.arc(penX, penY, Math.max(3, Math.round(W * 0.008)), 0, Math.PI * 2);
        g.fillStyle = '#0E7C6B';
        g.fill();
    }
    y = y + lines.length * lineH;
    // تعليق عربي قصير تحت بمسافة أمان
    const cap = String(item.script.caption || '');
    if (cap) {
        const capSize = Math.round(W * (land ? 0.026 : 0.032));
        const capH = Math.round(capSize * 2.6);
        const capY = H - Math.round(H * (land ? 0.16 : 0.18)) - capH;
        g.fillStyle = '#F4F2EC';
        g.fillRect(M, capY, W - M * 2, capH);
        g.fillStyle = '#0E7C6B';
        g.fillRect(M, capY, 6, capH);
        g.fillStyle = '#44514C';
        g.font = '400 ' + capSize + 'px "IBM Plex Sans Arabic", sans-serif';
        g.direction = 'rtl';
        g.textAlign = 'right';
        wrapText(cap, land ? 55 : 28, 2).forEach((ln, i) => {
            g.fillText(ln, W - M - 16, capY + Math.round(capSize * 1.55) + i * Math.round(capSize * 1.35));
        });
    }
    g.font = '500 ' + Math.round(W * 0.02) + 'px "IBM Plex Sans Arabic", sans-serif';
    g.fillStyle = '#8A9A96';
    g.direction = 'ltr';
    g.textAlign = 'left';
    g.fillText('Slide ' + item.slide.n, M, H - Math.round(H * 0.05));
}

async function refreshLectureSummary(id) {
    const lec = state.lectures.find((l) => l.id === id);
    if (!lec || state.ui.refreshing) return;
    const d = lec.data || {};
    const txt = String(d.transcript || lec.rawText || '').trim();
    if (txt.length < 60) { toast('تفريغ المحاضرة مش موجود، مش قادر أحدّث الملخص.'); return; }
    state.ui.refreshing = id;
    render();
    try {
        const out = await analyzeText(txt.slice(0, 90000));
        const nd = lec.data || {};
        if (out.summary) nd.summary = out.summary;
        if (Array.isArray(out.summary_blocks) && out.summary_blocks.length) nd.summary_blocks = out.summary_blocks;
        if (Array.isArray(out.key_points) && out.key_points.length) nd.key_points = out.key_points;
        lec.data = nd;
        saveLectures();
        toast('الملخص اتحدّث، والنقط بقت بالعربي كمان.');
    } catch (e) {
        toast((e && e.message) || 'مش قادر أحدّث الملخص دلوقتي. جرّب تاني.');
    }
    state.ui.refreshing = '';
    render();
}

async function makeLectureVideo(lec) {
    const d = lec.data || {};
    const slides = [];
    const title = d.title || lec.title || 'محاضرة';
    const sumFull = String(d.summary || '');
    const sumShow = sumFull.length > 330 ? sumFull.slice(0, 327).trim() + '…' : sumFull;
    const firstAr = ((Array.isArray(d.summary_blocks) && d.summary_blocks[0] && d.summary_blocks[0].ar) || '');
    slides.push({ title, lines: sumShow ? [stripArGloss(sumShow)] : [], say: title + '. ' + sumFull.slice(0, 400), cap: String(firstAr) });
    (d.key_points || []).slice(0, 6).forEach((p) => {
        slides.push({ title: stripArGloss(p.term), lines: [stripArGloss(p.explanation)], say: stripArGloss(p.term) + '. ' + stripArGloss(p.explanation), cap: String(p.ar || '') });
    });
    if (slides.length < 2) { state.video = { busy: false, pct: 0, stage: '', url: '', err: 'المحاضرة مفيهاش نقاط كفاية لعمل فيديو.' }; render(); return; }
    const wantOrient = (state.video && state.video.orient) || 'portrait';
    state.video = { busy: true, pct: 2, stage: 'بجهّز الصوت', url: '', err: '', orient: wantOrient };
    render();
    try {
        const bufs = [];
        for (let i = 0; i < slides.length; i++) {
            state.video.pct = Math.round(2 + (i / slides.length) * 30);
            state.video.stage = 'بجهّز صوت الشريحة ' + (i + 1) + ' من ' + slides.length;
            renderVideoCard();
            bufs.push(await fetchTtsBuffer(slides[i].say));
        }
        const land = wantOrient === 'landscape';
        const W = land ? 1280 : 720;
        const H = land ? 720 : 1280;
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        canvas.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1';
        document.body.appendChild(canvas);
        const ctx2d = canvas.getContext('2d');
        const stream = canvas.captureStream(25);
        const ac = new (window.AudioContext || window.webkitAudioContext)();
        try { if (ac.state === 'suspended') await Promise.race([ac.resume(), new Promise((r) => setTimeout(r, 700))]); } catch (e) { /* ignore */ }
        const dest = ac.createMediaStreamDestination();
        const track = dest.stream.getAudioTracks()[0];
        if (track) stream.addTrack(track);
        const mime = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm']
            .find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
        const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 1500000 } : undefined);
        const chunks = [];
        rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        const stopped = new Promise((r) => { rec.onstop = r; });
        let raf = 0;
        let sceneStart = performance.now();
        let cur = { scene: { title: '', lines: [], say: '', dur: 1 }, el: 0, idx: 0 };
        const tick = () => {
            const el = Math.min(cur.scene.dur || 0, (performance.now() - sceneStart) / 1000);
            drawScene(ctx2d, W, H, cur.scene, el, cur.idx, slides.length);
            raf = requestAnimationFrame(tick);
        };
        tick();
        rec.start();
        for (let i = 0; i < slides.length; i++) {
            cur = { scene: { title: slides[i].title, lines: slides[i].lines, say: slides[i].say, cap: slides[i].cap, dur: bufs[i].duration }, el: 0, idx: i };
            state.video.pct = Math.round(32 + (i / slides.length) * 66);
            state.video.stage = 'بيسجّل المشهد ' + (i + 1) + ' من ' + slides.length;
            renderVideoCard();
            const t0 = performance.now();
            sceneStart = t0;
            const src = ac.createBufferSource();
            src.buffer = bufs[i];
            src.connect(dest);
            const played = new Promise((res) => { src.onended = res; src.start(); });
            await Promise.race([played, new Promise((r) => setTimeout(r, (bufs[i].duration + 0.5) * 1000))]);
            drawScene(ctx2d, W, H, cur.scene, bufs[i].duration, cur.idx, slides.length);
            await new Promise((r) => setTimeout(r, 220));
        }
        rec.stop();
        cancelAnimationFrame(raf);
        try { canvas.remove(); } catch (e) { /* ignore */ }
        await stopped;
        try { await ac.close(); } catch (e) { /* ignore */ }
        const blob = new Blob(chunks, { type: (mime || 'video/webm').split(';')[0] });
        if (!blob.size) throw new Error('الفيديو طلع فاضي. جرّب تاني.');
        if (state.video.url) { try { URL.revokeObjectURL(state.video.url); } catch (e) { /* ignore */ } }
        state.video = { busy: false, pct: 100, stage: '', url: URL.createObjectURL(blob), err: '', orient: wantOrient };
        render();
    } catch (e) {
        const voiceFail = !!(e && (e.queued || /الصوت/.test(String(e.message || ''))));
        if (voiceFail) voiceLocalOnly = true;
        state.video = { busy: false, pct: 0, stage: '', url: '', err: voiceFail ? 'صوت دكتوري مش متاح دلوقتي (حصة الصوت اليومية خلصت). الشرح اتحفظ في الطابور، وتقدر تسمعه حالًا بصوت الجهاز — وضع مؤقت.' : ((e && e.message) || 'مش قادر أعمل الفيديو.'), orient: wantOrient, local: voiceFail };
        render();
    }
}

function renderVideoCard() {
    const el = document.querySelector('#app .progress i');
    if (el && state.video) el.style.width = Math.max(3, Math.min(100, state.video.pct || 3)) + '%';
    const t = document.getElementById('video-stage');
    if (t && state.video) t.textContent = state.video.stage || '';
}

function playAudioBuffer(buf) {
    return new Promise(function (resolve) {
        let ac = null;
        try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { resolve(); return; }
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.connect(ac.destination);
        let done = false;
        const fin = function () { if (!done) { done = true; resolve(); } };
        src.onended = function () { try { ac.close(); } catch (e) { /* ignore */ } fin(); };
        ttsAudio = { pause: function () { try { src.stop(); } catch (e) { /* ignore */ } try { ac.close(); } catch (e2) { /* ignore */ } fin(); } };
        src.start();
    });
}

async function speakSummary(lec) {
    const d = (lec && lec.data) || {};
    const text = [d.title, d.summary].filter(Boolean).join('. ');
    if (!text) { toast('مفيش ملخص يتسمع.'); return; }
    stopSpeech();
    ttsStop = false;
    toast('بيقرأ الملخص بصوت دكتوري…');
    try {
        // الصوت الأساسي: Puck من /tts2
        const buf = await fetchTtsBuffer(text);
        if (ttsStop) return;
        voiceLocalOnly = false;
        await playAudioBuffer(buf);
        if (!ttsStop) toast('خلص الملخص');
    } catch (e) {
        // الحصة خلصت أو الصوت وقع: بنقرا محليًا بصوت الجهاز ونعلّم إنه وضع مؤقت
        if (ttsStop) return;
        voiceLocalOnly = true;
        try { render(); } catch (e2) { /* ignore */ }
        toast('صوت دكتوري مش متاح دلوقتي — بنقرا بصوت الجهاز (مؤقت)');
        speakText(text, function () { toast('خلص الملخص'); });
    }
}

function offlineStrip() {
    if (navigator.onLine !== false) return '';
    return `<div style="background:#1F2A28;color:#fff;font-size:11.5px;text-align:center;padding:5px 8px">أوفلاين — محاضراتك المحفوظة شغالة عادي</div>`;
}

function needYear() {
    return !normYear(state.settings.year);
}

// بنوقف التسجيل/الرفع لحظة واحدة ونطلب الفرقة الأول (مرة واحدة بس)
function askYear(kind, file) {
    state.ui.needYear = true;
    state.ui.yearAfter = kind ? { kind: kind, file: file || null } : null;
    render();
}

function resumeAfterYear() {
    const a = state.ui.yearAfter;
    state.ui.yearAfter = null;
    if (!a) return;
    if (a.kind === 'record') { startRecording(); return; }
    if (a.kind === 'file' && a.file) { processFile(a.file); return; }
    if (a.kind === 'pdf' && a.file) { processPdf(a.file); return; }
}

function render() {
    try { document.body.classList.toggle('warm', !!state.settings.warm); } catch (e) { /* ignore */ }
    try { document.body.classList.toggle('dark-home', state.route && state.route.name === 'home'); } catch (e) { /* ignore */ }
    try { document.body.classList.toggle('lulu-inline', state.route && state.route.name === 'lecture'); } catch (e) { /* ignore */ }
    try {
        const qz = state.ui || {};
        const answering = !!(qz.quiz && qz.quiz.on && !qz.quiz.done)
            || !!(qz.bank && qz.bank.on && !qz.bank.done)
            || !!(qz.mixed && qz.mixed.on && !qz.mixed.done)
            || (state.route && state.route.name === 'exam')
            || (state.route && state.route.name === 'review')
            || (state.route && state.route.name === 'plan')
            || (state.route && state.route.name === 'cram');
        document.body.classList.toggle('quiz-mode', answering);
    } catch (e) { /* ignore */ }
    const r = state.route;
    maybeAutoCollege(r);
    let html = '';
    if (r.name === 'record') html = state.rec ? viewRecord() : viewRecordIdle();
    else if (r.name === 'settings') html = viewSettings();
    else if (r.name === 'search') html = viewSearch();
    else if (r.name === 'library') html = viewLibrary();
    else if (r.name === 'group') html = viewGroup();
    else if (r.name === 'plan') html = viewPlan();
    else if (r.name === 'review') html = viewReview();
    else if (r.name === 'college') html = viewCollege();
    else if (r.name === 'exam') html = viewExam();
    else if (r.name === 'calc') html = viewCalc();
    else if (r.name === 'bank') html = viewBank();
    else if (r.name === 'cram') html = viewCram();
    else if (r.name === 'mixed') html = viewMixed();
    else if (r.name === 'lecture') {
        const lec = state.lectures.find((l) => l.id === r.id);
        html = lec ? viewLecture(lec) : viewHome();
    } else html = viewHome();
    if (state.ad.nonce || state.ad.error) {
        const ad = state.ad;
        html += `<div style="position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:70;padding:20px">
            <div style="background:var(--paper);border-radius:18px;padding:18px 16px;width:100%;max-width:340px;text-align:center">
                ${ad.error ? `<div class="bold" style="font-size:14px;margin-bottom:6px">مفيش محاضرة زيادة</div>
                    <div class="small" style="color:var(--red);line-height:1.8">${esc(ad.error)}</div>
                    <button class="btn small ghost" data-action="ad-close" style="margin-top:12px">تمام</button>`
                : `<div class="bold" style="font-size:15px;margin-bottom:6px">${ad.loading ? 'بنجهز الإعلان…' : 'الإعلان شغال…'}</div>
                    <div class="small muted" style="line-height:1.9">سيب الإعلان يخلص، وبعدها هتنفتحلك محاضرة زيادة لوحدها.</div>
                    ${ad.loading ? '' : `<div class="title" id="ad-left" style="margin:12px 0;font-size:34px;color:#0E7C6B">${ad.left}</div>
                    <div class="small muted">ثانية</div>`}`}
            </div>
        </div>`;
    }
    if (state.ui.term) {
        const t = state.ui.term;
        html += `<div style="position:fixed;inset:0;background:rgba(0,0,0,.38);display:flex;align-items:flex-end;z-index:60" data-action="term-close">
            <div style="background:var(--paper);width:100%;border-radius:20px 20px 0 0;padding:18px 16px 26px;max-height:70vh;overflow:auto" data-stop="1">
                <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
                    <span class="bold" style="font-size:15px">${esc(t.term)}</span>
                    <button class="ghost-btn" data-action="term-close">اقفل</button>
                </div>
                <div style="font-size:14.5px;line-height:1.9">${t.loading ? 'بيدوّر على المعنى…' : rich(t.meaning)}</div>
            </div>
        </div>`;
    }
    if (state.ui.needYear) {
        html += `<div style="position:fixed;inset:0;background:rgba(0,0,0,.38);display:flex;align-items:flex-end;z-index:62" data-action="year-skip">
            <div class="year-sheet" style="background:var(--paper);width:100%;border-radius:20px 20px 0 0;padding:18px 16px 26px" data-stop="1">
                <div class="bold" style="font-size:16px;margin-bottom:6px">فرقتك كام؟</div>
                <div class="small muted" style="line-height:1.9;margin-bottom:12px">بتتحدد مرة واحدة، وبتخلي محاضراتك تروح لمكتبة كليتك الصح. تقدر تغيّرها من حسابي في أي وقت.</div>
                <div class="row" style="gap:8px;flex-wrap:wrap">
                    ${YEARS.map((y) => `<button class="btn small ghost" data-action="pick-year" data-year="${y}" style="flex:1 1 30%">${y}</button>`).join('')}
                </div>
                <button class="btn ghost" data-action="year-skip" style="margin-top:12px;width:100%">بعدين</button>
            </div>
        </div>`;
    }
    html += uploadDock();
    $app.innerHTML = html;
    try {
        const rk = JSON.stringify(state.route || null);
        if (state.ui._luluRk && state.ui._luluRk !== rk && lulu.open) { lulu.open = false; luluSave(); }
        state.ui._luluRk = rk;
        luluRender();
    } catch (e) { /* لولو لسه ما اتركبتش */ }

    if (state.rec) {
        const t = document.getElementById('timer');
        if (t) t.textContent = fmtClock((Date.now() - state.rec.startedAt) / 1000);
    }
    mixedClock();
}

// ساعة الامتحان الشامل: بتحدّث الرقم بس، من غير ما تعيد رسم الشاشة
let mxTick = null;
function mixedClock() {
    const m = state.ui.mixed;
    const running = !!(m && m.on && !m.done);
    if (!running) {
        if (mxTick) { clearInterval(mxTick); mxTick = null; }
        return;
    }
    if (mxTick) return;
    mxTick = setInterval(() => {
        const el = document.getElementById('mx-time');
        const mm = state.ui.mixed;
        if (!el || !mm || !mm.on || mm.done) { clearInterval(mxTick); mxTick = null; return; }
        el.textContent = fmtElapsed(Date.now() - (mm.startedAt || Date.now()));
    }, 1000);
}

/* ---------------- actions ---------------- */

document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const a = btn.dataset.action;

    if (a === 'nav') {
        const to = btn.dataset.to;
        if (to === 'review') state.review = null;
        if (to === 'cram') state.ui.cramBack = state.route && state.route.name === 'bank' ? 'bank' : 'plan';
        if (to === 'home') { state.route = { name: 'home', id: null, tab: 'summary' }; location.hash = '#/'; }
        else { state.route = { name: to, id: null, tab: 'summary' }; location.hash = '#/' + to; }
        render();
    } else if (a === 'plan-reset') {
        state.plan.done = {};
        savePlan();
        toast('الخطة اتصفّرت');
        render();
    } else if (a === 'ad-close') {
        state.ad = { busy: false, nonce: '', left: 0, error: '' };
        render();
    } else if (a === 'watch-ad') {
        await watchAdForBonus();
    } else if (a === 'record') {
        if (needYear()) { askYear('record'); return; }
        await startRecording();
    } else if (a === 'stop') {
        if (state.rec) state.rec.rec.stop();
    } else if (a === 'open') {
        const id = btn.dataset.id;
        touchLecture(id);
        state.route = { name: 'lecture', id, tab: 'summary' };
        state.ui.cardIndex = 0; state.ui.flipped = false; state.ui.answers = {};
        state.ui.quiz = { on: false, i: 0, score: 0, picked: null, done: false };
        location.hash = '#/lecture/' + id;
        render();
    } else if (a === 'share-lecture') {
        if (SHARING_PAUSED) { toast(SHARING_PAUSED); return; }
        const lec = state.lectures.find((l) => l.id === btn.dataset.id);
        if (!lec || !lec.data) { toast('مفيش محاضرة تتنشر.'); return; }
        if (!state.settings.faculty || !state.settings.year) {
            toast('حدد كليتك وفرقتك الأول.');
            state.shared.editing = true;
            state.route = { name: 'college', id: null, tab: 'summary' };
            location.hash = '#/college';
            render();
            return;
        }
        state.ui.shareConfirm = lec.id;
        render();
    } else if (a === 'share-cancel') {
        state.ui.shareConfirm = null;
        render();
    } else if (a === 'share-do') {
        if (SHARING_PAUSED) { toast(SHARING_PAUSED); return; }
        const lec = state.lectures.find((l) => l.id === btn.dataset.id);
        if (!lec || !lec.data) return;
        state.ui.shareConfirm = null;
        render();
        try {
            const subjEl = document.getElementById('shareSubject');
        const subject = ((subjEl && subjEl.value) || lec.subject || '').trim();
        if (!subject) { toast('اكتب اسم المادة الأول.'); state.ui.shareConfirm = lec.id; render(); return; }
        lec.subject = subject;
        saveLectures();
        const full = lec.data || {};
            const shareData = {
                title: lec.title || '',
                summary: String(full.summary || ''),
                key_points: (full.key_points || []).slice(0, 20),
                flashcards: (full.flashcards || []).slice(0, 40),
                questions: (full.questions || []).slice(0, 20),
                tables: (full.tables || []).slice(0, 3),
            };
            const out = await callApi('/share', { college: state.settings.faculty, year: normYear(state.settings.year), subject: lec.subject, title: lec.title, data: shareData });
            lec.shareId = out.id || '';
            lec.shareSecret = out.secret || '';
            saveLectures();
            state.shared.loadedFor = '';
            toast('اتنشرت في مكتبة كليتك');
        } catch (err) {
            toast((err && err.message) || 'مش قادر أنشر دلوقتي.');
        }
    } else if (a === 'lib-save') {
        const college = ((document.getElementById('libcollege') || {}).value || '').trim();
        const year = ((document.getElementById('libyear') || {}).value || '').trim();
        if (!college || !year) { toast('اكتب الكلية واختار الفرقة الأول.'); return; }
        state.settings.faculty = college;
        state.settings.year = normYear(year);
        saveSettings();
        state.shared = { ...state.shared, editing: false, loadedFor: '', subject: '', items: null };
        await loadCollege();
    } else if (a === 'lib-edit') {
        state.shared.editing = true;
        render();
    } else if (a === 'lib-retry') {
        state.shared.loadedFor = '';
        await loadCollege();
    } else if (a === 'lib-filter') {
        state.shared.subject = btn.dataset.subject || '';
        render();
    } else if (a === 'lib-open') {
        const id = btn.dataset.id;
        const sh = state.shared;
        if (!id) return;
        const item = (sh.items || []).find((it) => it.id === id) || {};
        const college = sh.college || state.settings.faculty;
        const subject = item.subject || sh.subject || '';
        if (!college || !subject) { toast('مش قادر أفتح المحاضرة.'); return; }
        hitShared(id, 'open');
        toast('بيحمّل المحاضرة…');
        try {
            const res = await fetch(API_BASE + '/lecture?id=' + encodeURIComponent(id) + '&college=' + encodeURIComponent(college) + '&subject=' + encodeURIComponent(subject), { cache: 'no-store' });
            const out = await res.json();
            if (!res.ok) throw new Error(out.error || 'المحاضرة مش موجودة.');
            const nid = uid();
            const lecture = {
                id: nid,
                createdAt: Date.now(),
                title: out.title || 'محاضرة من الكلية',
                subject,
                durationSec: 0,
                status: 'ready',
                bytes: 0,
                data: out.data,
                error: '',
                shared: true,
            };
            state.lectures.unshift(lecture);
            saveLectures();
            state.route = { name: 'lecture', id: nid, tab: 'summary' };
            location.hash = '#/lecture/' + nid;
            render();
            toast('المحاضرة اتضافت عندك');
        } catch (err) {
            toast((err && err.message) || 'مش قادر أفتح المحاضرة.');
        }
    } else if (a === 'share-remove') {
        state.ui.unshareConfirm = btn.dataset.id;
        render();
    } else if (a === 'share-remove-cancel') {
        state.ui.unshareConfirm = null;
        render();
    } else if (a === 'share-remove-do') {
        const lec = state.lectures.find((l) => l.id === btn.dataset.id);
        if (!lec || !lec.shareId) return;
        state.ui.unshareConfirm = null;
        try {
            await callApi('/unshare', { id: lec.shareId, college: state.settings.faculty, subject: lec.subject, secret: lec.shareSecret || '' });
            lec.shareId = '';
            lec.shareSecret = '';
            saveLectures();
            state.shared.loadedFor = '';
            toast('اتلغت المشاركة، والمحاضرة اتشالت من مكتبة الكلية');
        } catch (err) {
            toast((err && err.message) || 'مش قادر ألغي المشاركة دلوقتي.');
        }
        render();
    } else if (a === 'exam-run') {
        await processExam(state.exam.file);
    } else if (a === 'map-node') {
        const lecM = state.lectures.find((l) => l.id === state.route.id);
        const ptsM = ((lecM && lecM.data && lecM.data.key_points) || []);
        const p = ptsM[parseInt(btn.dataset.i, 10)] || null;
        if (!p) return;
        state.ui.term = { term: p.term || 'نقطة', meaning: p.explanation || '', loading: false };
        render();
    } else if (a === 'map-in' || a === 'map-out') {
        const cur = state.ui.mapScale || 1;
        state.ui.mapScale = Math.max(0.8, Math.min(2.4, cur + (a === 'map-in' ? 0.2 : -0.2)));
        render();
    } else if (a === 'map-save') {
        saveMindMap();
    } else if (a === 'print-sheet') {
        window.print();
    } else if (a === 'oral-start') {
        state.ui.oral = { on: true, i: 0, rec: null, chunks: [], busy: false, result: null };
        render();
    } else if (a === 'oral-close') {
        if (state.ui.oral.rec) { try { state.ui.oral.rec.stop(); } catch (e) { /* ignore */ } }
        state.ui.oral = { on: false, i: 0, rec: null, chunks: [], busy: false, result: null };
        render();
    } else if (a === 'oral-rec') {
        await startOralRec();
    } else if (a === 'oral-stop') {
        const o = state.ui.oral;
        if (o.rec) { try { o.rec.stop(); } catch (e) { toast('مش قادر أوقف التسجيل.'); } }
    } else if (a === 'oral-next') {
        const o = state.ui.oral;
        const qs2 = currentLectureQuestions();
        if (o.i + 1 >= qs2.length) {
            state.ui.oral = { on: false, i: 0, rec: null, chunks: [], busy: false, result: null };
            toast('خلصت التسميع كله. عاش.');
        } else {
            o.i += 1; o.result = null; o.busy = false;
        }
        render();
    } else if (a === 'term') {
        e.stopPropagation();
        await showTerm(btn.dataset.term || '');
    } else if (a === 'compare') {
        const lec = state.lectures.find((l) => l.id === btn.dataset.id);
        if (!lec) return;
        await runCompare(lec);
    } else if (a === 'search-go') {
        state.ui.search = btn.dataset.q || '';
        render();
        const si = document.getElementById('searchinput');
        if (si) { si.focus(); try { si.setSelectionRange(si.value.length, si.value.length); } catch (e) { /* ignore */ } }
    } else if (a === 'record-idle') {
        if (needYear()) { askYear('record'); return; }
        await startRecording();
    } else if (a === 'ask-year') {
        askYear(null);
    } else if (a === 'pick-year') {
        state.settings.year = normYear(btn.dataset.year);
        saveSettings();
        state.ui.needYear = false;
        render();
        resumeAfterYear();
    } else if (a === 'year-skip') {
        if (e.target.closest('[data-stop]') && e.target !== btn) return;
        state.ui.needYear = false;
        state.ui.yearAfter = null;
        render();
    } else if (a === 'term-close') {
        if (e.target.closest('[data-stop]') && e.target !== btn) return;
        state.ui.term = null;
        render();
    } else if (a === 'review-start') {
        const { due, fresh } = srsOverview();
        state.review = { items: due.concat(fresh.slice(0, Math.max(0, 10 - due.length))), index: 0, revealed: false };
        render();
    } else if (a === 'review-reveal') {
        if (!state.review) return;
        state.review.revealed = !state.review.revealed;
        render();
    } else if (a === 'review-rate') {
        const r = state.review;
        const x = r?.items[r.index];
        if (!x || !r.revealed) return;
        const result = srsRate(x.lec, x.i, btn.dataset.g);
        r.index++;
        r.revealed = false;
        render();
        toast(result.iv === 1 ? 'الكارت هيرجع لك بكرة' : 'الكارت هيرجع لك بعد ' + daysAr(result.iv));
    } else if (a === 'plan-done' || a === 'plan-undo') {
        if (a === 'plan-undo') delete state.plan.done[btn.dataset.key];
        else state.plan.done[btn.dataset.key] = Date.now();
        savePlan();
        render();
    } else if (a === 'open-at') {
        pushRecentSearch(state.ui.search);
        const id = btn.dataset.id;
        const tab = btn.dataset.tab || 'summary';
        touchLecture(id);
        state.route = { name: 'lecture', id, tab };
        state.ui.cardIndex = btn.dataset.i ? Number(btn.dataset.i) || 0 : 0;
        state.ui.keepCard = true;
        state.ui.flipped = false; state.ui.answers = {};
        state.ui.quiz = { on: false, i: 0, score: 0, picked: null, done: false };
        location.hash = '#/lecture/' + id + '/' + tab;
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
    } else if (a === 'card-rate') {
        const lec = state.lectures.find((l) => l.id === state.route.id);
        const cards = ((lec && lec.data) || {}).flashcards || [];
        const i = Math.min(state.ui.cardIndex, Math.max(0, cards.length - 1));
        const e = srsRate(state.route.id, i, btn.dataset.g || 'mid');
        toast(e.iv === 1 ? 'تمام. الكارت هيرجع لك بكرة' : 'تمام. الكارت هيرجع لك بعد ' + daysAr(e.iv));
        if (i < cards.length - 1) state.ui.cardIndex = i + 1;
        state.ui.flipped = false;
        render();
    } else if (a === 'quiz-start' || a === 'quiz-again' || a === 'quiz-retry-missed') {
        const retry = a === 'quiz-retry-missed';
        const order = retry ? (state.ui.quiz.missed || []).map((m) => m.index) : currentLectureQuestions().map((_, i) => i);
        if (!order.length) return;
        state.ui.quiz = { on: true, i: 0, score: 0, picked: null, done: false, order, missed: [], retry, lectureId: state.route.id };
        render();
    } else if (a === 'quiz-pick') {
        const quiz = state.ui.quiz;
        if (!quiz.on || quiz.done || quiz.picked !== null) return;
        const index = quiz.order[quiz.i];
        const q = currentLectureQuestions()[index];
        const o = Number(btn.dataset.o);
        if (!q || !q.options?.[o]) return;
        quiz.picked = o;
        if (o === Number(q.answer_index)) quiz.score += 1;
        else { quiz.missed.push({ index, picked: o }); mistakeAdd(state.route.id, index); }
        render();
    } else if (a === 'quiz-next') {
        const quiz = state.ui.quiz;
        if (!quiz.on || quiz.done || quiz.picked === null) return;
        if (quiz.i + 1 >= quiz.order.length) quiz.done = true;
        else { quiz.i += 1; quiz.picked = null; }
        render();
    } else if (a === 'mixed-start') {
        const weak = btn.dataset.mode === 'weak';
        const ids = weak ? weakLectureIds() : [];
        const all = mixedPool();
        const pool = weak ? all.filter((x) => ids.includes(x.lecId)) : all;
        if (!pool.length) { toast('مفيش أسئلة في محاضراتك لسه.'); return; }
        const n = Number(btn.dataset.n) || 0;
        const picked = mixedShuffle(pool).slice(0, n > 0 ? Math.min(n, pool.length) : pool.length);
        state.ui.mixed = { on: true, i: 0, picked: null, score: 0, done: false, missed: [], weak, startedAt: Date.now(), elapsedMs: 0, order: picked.map((x) => ({ lecId: x.lecId, qi: x.qi })) };
        render();
    } else if (a === 'mixed-pick') {
        const m = state.ui.mixed;
        if (!m || !m.on || m.done) return;
        if (m.picked !== null && m.picked !== undefined) return;
        const it = m.order[m.i];
        if (!it) return;
        const q = lectureQuestion(it.lecId, it.qi).q;
        if (!q) return;
        const o = Number(btn.dataset.o);
        if (!q.options || !q.options[o]) return;
        m.picked = o;
        if (o === Number(q.answer_index)) m.score += 1;
        else { m.missed.push({ lecId: it.lecId, qi: it.qi }); mistakeAdd(it.lecId, it.qi); }
        render();
    } else if (a === 'mixed-next') {
        const m = state.ui.mixed;
        if (!m || !m.on) return;
        if (m.i + 1 >= m.order.length) { m.done = true; m.elapsedMs = Date.now() - (m.startedAt || Date.now()); }
        else { m.i += 1; m.picked = null; }
        render();
    } else if (a === 'bank-start') {
        startBankSession(btn.dataset.id || '');
    } else if (a === 'today-start') {
        const t = todayReview();
        if (t.cardsDue || t.cardsFresh) startCardReview();
        else if (t.mistakesDue) startBankSession('');
        else toast('مفيش حاجة مستحقة النهارده — ذاكر محاضرة جديدة.');
    } else if (a === 'bank-pick') {
        const b = state.ui.bank;
        if (!b || !b.on || b.done) return;
        if (b.picked !== null && b.picked !== undefined) return;
        const key = b.order[b.i];
        const item = mistakeItemByKey(key);
        if (!item) return;
        const q = item.q;
        const o = Number(btn.dataset.o);
        if (!q.options || !q.options[o]) return;
        b.picked = o;
        if (o === Number(q.answer_index)) {
            b.right += 1;
            if (mistakeHitKey(key) === 'mastered') b.mastered += 1;
        } else {
            examOrLectureMiss(item);
        }
        render();
    } else if (a === 'bank-next') {
        const b = state.ui.bank;
        if (!b || !b.on) return;
        if (b.i + 1 >= b.order.length) { b.done = true; b.remaining = mistakeItems().length; }
        else { b.i += 1; b.picked = null; }
        render();
    } else if (a === 'bank-close') {
        state.ui.bank = { on: false, i: 0, picked: null, done: false, order: [], right: 0, mastered: 0, remaining: 0 };
        render();
    } else if (a === 'bank-drop') {
        mistakeDropKey(btn.dataset.key || '');
        toast('شيلناها من البنك');
        render();
    } else if (a === 'exam-pick') {
        const r = state.exam.result;
        const items = (r && Array.isArray(r.mock)) ? r.mock.filter((q) => q && typeof q.q === 'string' && Array.isArray(q.options) && q.options.length >= 2) : [];
        const i = Number(btn.dataset.i);
        const q = items[i];
        if (!q) return;
        state.exam.picks = (state.exam.picks && typeof state.exam.picks === 'object') ? state.exam.picks : {};
        if (state.exam.picks[i] !== undefined) return;
        const o = Number(btn.dataset.o);
        if (!q.options[o]) return;
        state.exam.picks[i] = o;
        if (o !== Number(q.answer_index)) examMistakeAdd(q, 'امتحان قديم');
        render();
    } else if (a === 'refresh-summary') {
        refreshLectureSummary(btn.dataset.id);
    } else if (a === 'video') {
        const lec = state.lectures.find((l) => l.id === btn.dataset.id);
        if (lec) makeExplainVideo(lec);
    } else if (a === 'lulu-open') {
        lulu.open = true;
        luluSave();
        luluRender();
    } else if (a === 'speak-local') {
        const lcs = state.lectures.find((l) => l.id === btn.dataset.id) || state.lectures.find((l) => l.id === state.route.id);
        speakLectureLocally(lcs);
    } else if (a === 'speak') {
        const lec = state.lectures.find((l) => l.id === state.route.id);
        speakSummary(lec);
    } else if (a === 'speak-stop') {
        stopSpeech();
        toast('اتقفل');
    } else if (a === 'answer') {
        const qi = Number(btn.dataset.q);
        if (state.ui.answers[qi] !== undefined) return;
        state.ui.answers[qi] = Number(btn.dataset.o);
        const lq = currentLectureQuestions()[qi];
        if (lq && Number(btn.dataset.o) !== Number(lq.answer_index)) mistakeAdd(state.route.id, qi);
        render();
    } else if (a === 'goto-slide') {
        const n = btn.dataset.n;
        state.route.tab = 'slides';
        history.replaceState(null, '', '#/lecture/' + state.route.id + '/slides');
        render();
        const el = document.getElementById('slide-' + n);
        if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } else if (a === 'ask-q') {
        state.ui.askPrefill = btn.dataset.q || '';
        render();
        const el = document.getElementById('askinput');
        if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) { /* ignore */ } }
    } else if (a === 'ask-slide') {
        state.ui.askPrefill = 'اشرحلي سلايد ' + btn.dataset.n + ' بالتفصيل، واربطه باللي قبله.';
        state.route.tab = 'ask';
        history.replaceState(null, '', '#/lecture/' + state.route.id + '/ask');
        render();
    } else if (a === 'ask-send') {
        const lec = state.lectures.find((l) => l.id === state.route.id);
        const el = document.getElementById('askinput');
        const q = ((el && el.value) || '').trim();
        if (!lec || !q || state.ui.asking) return;
        lec.chat = lec.chat || [];
        lec.chat.push({ role: 'user', content: q });
        state.ui.asking = true;
        saveLectures();
        render();
        try {
            const dd = lec.data || {};
            const ctx = [];
            if (dd.summary) ctx.push('الملخص: ' + dd.summary);
            if ((dd.key_points || []).length) ctx.push('أهم النقاط: ' + dd.key_points.map((k) => (k.term || '') + ': ' + (k.explanation || '')).join(' | '));
            if ((dd.flashcards || []).length) ctx.push('الكروت: ' + dd.flashcards.map((c) => (c.q || '') + ' ← ' + (c.a || '')).join(' | '));
            if (dd.transcript && dd.transcript.length > 200) ctx.push('نص المحاضرة: ' + String(dd.transcript).slice(0, 34000));
            const pages = (dd.pages || []);
            if (pages.length) {
                ctx.push('سلايدات المحاضرة (كل سلايد برقمها، دي اللي بتتشرح في المحاضرة):\n'
                    + pages.map((p) => '[سلايد ' + p.n + '] ' + String(p.text || '').slice(0, 1200)).join('\n'));
            }
            const askQ = pages.length
                ? ('قواعد زيادة: لو جزء من الإجابة موجود في سلايد معينة، اقفل السطر بعلامة رقم السلايد بالشكل ده: [سلايد 3]، وممكن أكتر من سلايد. ولو الإجابة مش في السلايدات ولا في النص، قول كده صريح.\n\nالسؤال: ' + q)
                : q;
            const out = await callApi('/ask', {
                transcript: ctx.join('\n\n'),
                question: askQ,
                history: lec.chat.slice(-8),
            });
            state.ui.askPrefill = '';
            lec.chat.push({ role: 'assistant', content: String(out.answer || '').replace(/\*\*/g, '') });
        } catch (err) {
            lec.chat.push({ role: 'assistant', content: (err && err.message) || 'مش قادر أجاوب دلوقتي. جرّب تاني.' });
        }
        state.ui.asking = false;
        saveLectures();
        render();
    } else if (a === 'retry') {
        processLecture(btn.dataset.id);
    } else if (a === 'pdf') {
        // PDF vector من محرك المتصفح: عربي مظبوط ١٠٠٪ والنص قابل للبحث.
        printPaper();
    } else if (a === 'video-orient') {
        state.video = Object.assign({ busy: false, pct: 0, stage: '', url: '', err: '' }, state.video || {}, { orient: btn.dataset.o });
        render();
    } else if (a === 'group-open') {
        state.ui.group = { subject: btn.dataset.subject || '', loading: false, items: [], i: 0, picked: null, done: false, error: '', score: 0 };
        state.route = { name: 'group', id: btn.dataset.subject || '', tab: 'summary' };
        location.hash = '#/group/' + encodeURIComponent(btn.dataset.subject || '');
        render();
    } else if (a === 'group-reload') {
        state.ui.group.items = [];
        loadGroup(btn.dataset.subject || state.route.id || '');
    } else if (a === 'group-answer') {
        const g = state.ui.group;
        const q = g.items[g.i];
        if (q && g.picked === null) {
            g.picked = Number(btn.dataset.o);
            const ok = g.picked === q.answer_index;
            if (ok) g.score++;
            q.n = (q.n || 0) + 1;
            if (ok) q.ok = (q.ok || 0) + 1;
            render();
            fetch(API_BASE + '/group/answer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ qid: q.qid, ok, device: deviceId() }),
            }).then((r) => r.json()).then((j) => {
                if (!j || typeof j.n !== 'number') return;
                q.n = Math.max(q.n || 0, j.n);
                q.ok = Math.max(q.ok || 0, j.correct || 0);
                if (state.ui.group.items[state.ui.group.i] === q) render();
            }).catch(() => {});
        }
    } else if (a === 'group-next') {
        const g = state.ui.group;
        g.picked = null;
        if (g.i + 1 >= g.items.length) g.done = true; else g.i++;
        render();
    } else if (a === 'tr-copy') {
        const lc = state.lectures.find((x) => x.id === btn.dataset.id);
        const t = lc ? String((lc.data && lc.data.transcript) || lc.rawText || '') : '';
        try { await navigator.clipboard.writeText(t); toast('اتنسخ النص كله'); } catch (err) { toast('مش قادر أنسخ أوتوماتيك. حدد النص وانسخه بإيدك.'); }
    } else if (a === 'queue-check') {
        const lc = state.lectures.find((x) => x.id === btn.dataset.id);
        if (lc) { await pollQueue(lc); toast('بنشوف الطابور…'); }
    } else if (a === 'queue-retry') {
        const lc = state.lectures.find((x) => x.id === btn.dataset.id);
        if (lc && lc.qjob) {
            try {
                const r = await fetch(API_BASE + '/queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: lc.qjob, k: lc.qkey || '' }) });
                const jr = await r.json();
                if (jr && jr.error) { toast(jr.error); }
                else {
                    lc.qstate = 'queued';
                    lc.qmsg = '';
                    saveLectures();
                    render();
                    pollQueue(lc);
                    toast(jr && jr.state === 'ready' ? 'خلص التفريغ' : 'رجعنا الطلب للطابور');
                }
            } catch (e) { toast('النت قطع. جرّب تاني.'); }
        }
    } else if (a === 'resume') {
        processLecture(btn.dataset.id, { resume: true });
    } else if (a === 'dash-period') {
        state.ui.dashPeriod = btn.dataset.p || 'week';
        render();
    } else if (a === 'save-profile') {
        state.settings.faculty = (document.getElementById('faculty') || {}).value || '';
        state.settings.year = normYear((document.getElementById('year') || {}).value);
        state.settings.name = String(((document.getElementById('fullname') || {}).value) || '').trim().slice(0, 40);
        saveSettings();
        toast('اتحفظ');
    } else if (a === 'check-update') {
        await checkForUpdate(true);
    } else if (a === 'apply-update') {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        setTimeout(() => location.reload(), 400);
    } else if (a === 'wipe') {
        if (!confirm('هتمسح كل المحاضرات من الجهاز. متأكد؟')) return;
        localStorage.removeItem(LS_LECTURES);
        localStorage.removeItem(LS_SETTINGS);
        state.settings = { faculty: '', year: '', autoDeleteAudio: false };
        state.lectures = [];
        loadLectures();
    loadPlan();
        saveLectures();
        state.route = { name: 'home', id: null, tab: 'summary' };
        render();
        toast('اتمسح');
    }
});

const CALC_FIELDS = { 'calc-cw': 'cw', 'calc-cwmax': 'cwMax', 'calc-weight': 'weight', 'calc-pass': 'pass', 'calc-target': 'target' };
function updateCalc(input) {
    state.calc[CALC_FIELDS[input.id]] = input.value;
    saveCalc();
    const result = document.getElementById('calc-result');
    if (!result) return;
    const tmp = document.createElement('template');
    tmp.innerHTML = viewCalc();
    result.replaceChildren(...tmp.content.querySelector('#calc-result').childNodes);
}

document.addEventListener('input', (e) => {
    if (e.target && CALC_FIELDS[e.target.id] && e.target.tagName === 'INPUT') updateCalc(e.target);
    if (e.target && e.target.id === 'trfind') {
        state.ui.trFind = e.target.value;
        const caret = e.target.selectionStart;
        render();
        const el = document.getElementById('trfind');
        if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch (err) { /* ignore */ } }
    }
    if (e.target && e.target.id === 'examyear') {
        // أول ما السنة تكمل ٤ أرقام بنحفظ على طول، من غير ما نستنى الطالب يلمس حاجة تانية
        const digits = String(e.target.value || '').replace(/\D/g, '');
        if (digits.length === 4) examSet('y', digits);
    }
    if (e.target && e.target.id === 'searchinput') {
        state.ui.search = e.target.value;
        render();
        const el = document.getElementById('searchinput');
        if (el) { el.focus(); const v = el.value; try { el.setSelectionRange(v.length, v.length); } catch (err) { /* ignore */ } }
    }
});

let wTimer = null;
let wClear = () => { if (wTimer) { clearTimeout(wTimer); wTimer = null; } };
document.addEventListener('pointerdown', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('.w') : null;
    if (!el) return;
    wClear();
    wTimer = setTimeout(() => { wTimer = null; showTerm(el.dataset.w || ''); }, 520);
}, true);
['pointerup', 'pointercancel', 'pointerleave', 'scroll'].forEach((ev) => document.addEventListener(ev, () => wClear(), true));

document.addEventListener('keydown', (e) => {
    if (e.target && e.target.id === 'askinput' && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const btn = document.querySelector('[data-action="ask-send"]');
        if (btn) btn.click();
    }
});

document.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.action === 'pick-file' && t.files && t.files[0]) {
        processFile(t.files[0]);
    } else if (t.dataset && t.dataset.action === 'pick-pdf' && t.files && t.files[0]) {
        processPdf(t.files[0]);
    } else if (t.dataset && t.dataset.action === 'pick-exam' && t.files && t.files[0]) {
        processExam(t.files[0]);
    } else if (t.id === 'calc-target') {
        updateCalc(t);
    } else if (t.id === 'examday' || t.id === 'exammonth' || t.id === 'examyear') {
        examSet(t.id === 'examday' ? 'd' : (t.id === 'exammonth' ? 'm' : 'y'), t.value);
    } else if (t.id === 'autodel') {
        state.settings.autoDeleteAudio = !!t.checked;
        saveSettings();
    } else if (t.id === 'warmmode') {
        state.settings.warm = !!t.checked;
        saveSettings();
        render();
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
        const tab = ['summary', 'points', 'cards', 'questions', 'transcript', 'map', 'compare', 'sheet', 'ask', 'slides', 'video'].includes(parts[2]) ? parts[2] : 'summary';
        return { name: 'lecture', id: parts[1], tab };
    }
    if (parts[0] === 'group') return { name: 'group', id: decodeURIComponent(parts[1] || ''), tab: 'summary' };
    if (parts[0] === 'settings') return { name: 'settings', id: null, tab: 'summary' };
    if (parts[0] === 'search') return { name: 'search', id: null, tab: 'summary' };
    if (parts[0] === 'library') return { name: 'library', id: null, tab: 'summary' };
    if (parts[0] === 'plan') return { name: 'plan', id: null, tab: 'summary' };
    if (parts[0] === 'review') return { name: 'review', id: null, tab: 'summary' };
    if (parts[0] === 'college') return { name: 'college', id: null, tab: 'summary' };
    if (parts[0] === 'exam') return { name: 'exam', id: null, tab: 'summary' };
    if (parts[0] === 'calc') return { name: 'calc', id: null, tab: 'summary' };
    if (parts[0] === 'bank') return { name: 'bank', id: null, tab: 'summary' };
    if (parts[0] === 'cram') return { name: 'cram', id: null, tab: 'summary' };
    if (parts[0] === 'mixed') return { name: 'mixed', id: null, tab: 'summary' };
    if (parts[0] === 'record') return { name: 'record', id: null, tab: 'summary' };
    return { name: 'home', id: null, tab: 'summary' };
}

window.addEventListener('hashchange', () => {
    state.route = routeFromHash();
    // لو الفتح جاي من «راجع» في المراجعة المتباعدة، سيب رقم الكارت زي ما هو
    if (!state.ui.keepCard) state.ui.cardIndex = 0;
    state.ui.keepCard = false;
    state.ui.flipped = false; state.ui.answers = {};
    render();
});

function boot() {
    loadSettings();
    loadLectures();
    loadPlan();
    loadSrs();
    loadMistakes();
    loadCalc();
    state.route = routeFromHash();
    render();
    refreshQuota();
    setTimeout(() => { backfillTitles(); }, 1500);
    registerSW();
    setInterval(() => { if (state.rec) render(); }, 1000);
    setInterval(() => checkForUpdate(false), 30 * 60 * 1000);
}
boot();

/* ---------------- لولو: زرار الدردشة العائم ---------------- */
const LULU_STORE = 'doctory.lulu.v1';
function luluLoad() {
    try {
        const o = JSON.parse(localStorage.getItem(LULU_STORE) || 'null');
        return { open: false, msgs: (o && Array.isArray(o.msgs)) ? o.msgs.slice(-60) : [], busy: false };
    } catch (e) { return { open: false, msgs: [], busy: false }; }
}
const lulu = luluLoad();
function luluSave() {
    try { localStorage.setItem(LULU_STORE, JSON.stringify({ open: lulu.open, msgs: lulu.msgs.slice(-60) })); } catch (e) { /* ignore */ }
}
function luluLecture() {
    const id = (state.route && state.route.id) || '';
    return (state.lectures || []).find((l) => l && l.id === id) || null;
}
function luluCtx(lec) {
    const d = (lec && lec.data) || {};
    const pages = d.pages || [];
    if (!pages.length) return '';
    return '\n\nسلايدات المحاضرة (كل سلايد برقمها):\n' + pages.map((p) => '[سلايد ' + p.n + '] ' + String(p.text || '').slice(0, 900)).join('\n');
}
function luluRender() {
    const panel = document.getElementById('lulu-panel');
    const body = document.getElementById('lulu-body');
    if (!panel || !body) return;
    panel.hidden = !lulu.open;
    const lec = luluLecture();
    const hint = lec
        ? 'أنا لولو. اسألني أي حاجة في «' + esc(lec.title || 'المحاضرة') + '» وهجاوبك من السلايدات والنص.'
        : 'افتح محاضرة الأول وأنا أجاوبك في أي حاجة فيها.';
    const sig = lulu.msgs.length + '|' + (lulu.busy ? 1 : 0) + '|' + (lulu.msgs.length ? '' : hint);
    if (sig === lulu._sig) return;
    lulu._sig = sig;
    if (!lulu.msgs.length) {
        body.innerHTML = '<div class="lulu-hint">' + hint + '</div>';
    } else {
        body.innerHTML = lulu.msgs.map((m) => '<div class="lulu-msg ' + (m.role === 'user' ? 'me' : 'bot') + '"><div class="lulu-txt" dir="auto">'
            + (m.role === 'user' ? esc(m.text) : rich(m.text || '')) + '</div></div>').join('')
            + (lulu.busy ? '<div class="lulu-msg bot"><div class="lulu-typing"><i></i><i></i><i></i></div></div>' : '');
    }
    body.scrollTop = body.scrollHeight;
}
async function luluSend() {
    const input = document.getElementById('lulu-input');
    const q = ((input && input.value) || '').trim();
    if (!q || lulu.busy) return;
    input.value = '';
    lulu.msgs.push({ role: 'user', text: q });
    lulu.busy = true; luluSave(); luluRender();
    const lec = luluLecture();
    try {
        if (!lec || !(lec.data || lec.rawText)) {
            lulu.msgs.push({ role: 'bot', text: 'افتح محاضرة الأول وأنا أجاوبك من سلايداتها ونصها.' });
        } else {
            const d = lec.data || {};
            const transcript = String(d.transcript || lec.rawText || '').slice(0, 60000);
            const question = q + luluCtx(lec);
            const history = lulu.msgs.slice(-7, -1).map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text }));
            const out = await callApi('/ask', { transcript, question, history });
            if (out && out.answer) lulu.msgs.push({ role: 'bot', text: out.answer });
            else if (out && out.queued) lulu.msgs.push({ role: 'bot', text: out.message || 'طلبك في الطابور، جاهز خلال ساعات.' });
            else lulu.msgs.push({ role: 'bot', text: 'مش قادرة أجاوب دلوقتي. جرّب تاني بعد شوية.' });
        }
    } catch (e) {
        lulu.msgs.push({ role: 'bot', text: 'مش قادر أوصل للسيرفر دلوقتي. اتأكد من النت وجرّب تاني — الشات محفوظ عندك.' });
    }
    lulu.busy = false; luluSave(); luluRender();
}
function luluMount() {
    if (document.getElementById('lulu-fab')) return;
    const wrap = document.createElement('div');
    wrap.id = 'lulu-wrap';
    wrap.innerHTML = '<button class="lulu-fab" id="lulu-fab" type="button" aria-label="لولو">لولو' + newBadge('chat') + '</button>'
        + '<section class="lulu-panel" id="lulu-panel" hidden>'
        + '<header class="lulu-head"><span class="lulu-title">لولو</span><button class="lulu-x" id="lulu-close" type="button" aria-label="اقفل">×</button></header>'
        + '<div class="lulu-body" id="lulu-body"></div>'
        + '<form class="lulu-form" id="lulu-form"><input id="lulu-input" type="text" placeholder="اسأل عن المحاضرة اللي فاتحة..." autocomplete="off" /><button type="submit" id="lulu-send">ابعت</button></form>'
        + '</section>';
    document.body.appendChild(wrap);
    document.getElementById('lulu-fab').addEventListener('click', () => { lulu.open = !lulu.open; luluSave(); luluRender(); });
    document.getElementById('lulu-close').addEventListener('click', () => { lulu.open = false; luluSave(); luluRender(); });
    document.getElementById('lulu-form').addEventListener('submit', (e) => { e.preventDefault(); luluSend(); });
    luluRender();
}
try { luluMount(); } catch (e) { /* ignore */ }
