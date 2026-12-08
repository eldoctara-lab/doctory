// دكتوري — سيرفر صغير بيخفي مفاتيح Groq ويحسب حد الاستخدام اليومي
const GROQ = 'https://api.groq.com/openai/v1';
const STT_MODEL = 'whisper-large-v3-turbo';
const LLM_MODEL = 'openai/gpt-oss-120b';
const PER_DEVICE = 3;
const GLOBAL_DAILY = 400; // سقف أمان عالي: القيد الحقيقي بقى طاقة المزوّدين + الطابور
const MAX_BONUS = 5;
const AD_MIN_SECONDS = 15;
const ASK_PER_DAY = 30;
const TERM_PER_DAY = 200;
const ORAL_PER_DAY = 20;



const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type,x-device,x-mime,x-sid,x-dur,x-job,x-part',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
};

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const today = () => new Date().toISOString().slice(0, 10);

const MAX_AUDIO_SEC = 900;      // ١٥ دقيقة للرفع الواحد
const CACHE_TTL = 2592000;      // ٣٠ يوم

async function sha256Hex(input) {
  try {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
    const h = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch (e) { return ''; }
}

async function cacheGetText(env, key) {
  if (!env.COUNTER || !key) return null;
  try { return await env.COUNTER.get(key); } catch (e) { return null; }
}

async function cachePutText(env, key, value, ttl) {
  if (!env.COUNTER || !key || !value) return;
  try { await env.COUNTER.put(key, value, { expirationTtl: ttl || CACHE_TTL }); } catch (e) { /* ignore */ }
}

async function readCount(env, key) {
  if (!env.COUNTER) return 0;
  return Number((await env.COUNTER.get(key)) || 0) || 0;
}

async function bump(env, key) {
  if (!env.COUNTER) return;
  await env.COUNTER.put(key, String((await readCount(env, key)) + 1), { expirationTtl: 172800 });
}

/* ---------- طابور الطلبات: أي طلب مش قادر يتنفذ بيتسجل ويتنفذ بعدين ---------- */
const QUEUE_TTL = 604800;      // ٧ أيام: الطلب يفضل متاح للمراجعة
const QUEUE_STALE_H = 24;      // بعد ٢٤ ساعة لازم يبان للمراجعة
const QUEUED_MSG = 'طلبك في الطابور، جاهز خلال ساعات.';

const GH_REPO = 'eldoctara-lab/pyramid-nights-releases';

// بلاغ فوري: issue في GitHub فيه id والنوع والتوقيت والسبب بس. مفيش نص ولا بيانات طالب.
async function notifyQueueIssue(env, meta) {
  const tok = env.GH_ISSUES_TOKEN;
  if (!tok) return false;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    const res = await fetch('https://api.github.com/repos/' + GH_REPO + '/issues', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + tok,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'doctory-queue',
      },
      body: JSON.stringify({
        title: meta.id + ' | ' + (meta.kind || 'request'),
        body: [
          '- id: ' + meta.id,
          '- kind: ' + (meta.kind || ''),
          '- at (UTC): ' + new Date(meta.ts).toISOString(),
          '- reason: ' + (meta.reason || '-'),
          '- age at filing: 0h',
        ].concat(Array.isArray(meta.extra) ? meta.extra : []).join('\n'),
      }),
      signal: ctl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      try { await env.COUNTER.put('ghlast', res.status + ' ' + (await res.text()).slice(0, 160)); } catch (e) { /* ignore */ }
      return false;
    }
    const out = await res.json().catch(() => null);
    if (out && out.number && env.COUNTER) {
      try { await env.COUNTER.put('rqgh:' + meta.id, String(out.number), { expirationTtl: QUEUE_TTL }); } catch (e) { /* ignore */ }
    }
    return true;
  } catch (e) { return false; }
}

// تقسيم نص الصوت لأجزاء <= 4000 حرف، والقطع عند آخر نهاية جملة قبل الحد (مش في نص جملة).
function splitTtsParts(text, max) {
  const t = String(text || '').replace(/\r/g, '').trim();
  const out = [];
  let rest = t;
  const ends = ['.', '!', '?', '؟', '؛', ';', '\n'];
  while (rest.length > max) {
    let cut = -1;
    for (let i = max; i > Math.floor(max * 0.4); i--) {
      if (ends.indexOf(rest[i - 1]) > -1) { cut = i; break; }
    }
    if (cut < 0) {
      const sp = rest.lastIndexOf(' ', max);
      cut = sp > Math.floor(max * 0.4) ? sp : max;
    }
    const piece = rest.slice(0, cut).trim();
    if (piece) out.push(piece);
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// صوت Gemini اتخنق (كوتا/مفتاح): الطلب بيتسجل في الطابور مرة واحدة لكل نص، وبيتفتح issue فورًا.
async function enqueueTtsOnce(env, text, voice, lang, reason) {
  const dedupe = 'qt:' + shortHash(String(text) + '|' + voice + '|' + lang);
  try {
    const seen = env.COUNTER ? await env.COUNTER.get(dedupe) : null;
    if (seen) return seen;
  } catch (e) { /* ignore */ }
  const id = await enqueueReq(env, 'tts', { text: String(text).slice(0, 800), voice, lang }, reason, 'tts');
  if (id && env.COUNTER) { try { await env.COUNTER.put(dedupe, id, { expirationTtl: 86400 }); } catch (e) { /* ignore */ } }
  return id;
}

async function enqueueReq(env, kind, payload, reason, device, extra, silent) {
  if (!env.COUNTER) return '';
  const id = 'rq-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const ts = Date.now();
  const meta = { id, kind: String(kind || '').slice(0, 20), ts, device: String(device || 'anon').slice(0, 40), reason: String(reason || '').slice(0, 120) };
  if (Array.isArray(extra) && extra.length) meta.extra = extra.slice(0, 8).map((x) => String(x).slice(0, 300));
  if (payload && typeof payload === 'object' && (payload.lecture || payload.title || payload.chars)) {
    meta.summary = [payload.lecture ? 'lec:' + String(payload.lecture).slice(0, 40) : '', payload.title ? String(payload.title).slice(0, 60) : '', payload.chars ? payload.chars + ' chars' : '', payload.estSec ? '~' + payload.estSec + 's' : ''].filter(Boolean).join(' · ').slice(0, 160);
  }
  try {
    await env.COUNTER.put('rq:' + id, JSON.stringify({ ...meta, payload: payload || null }), { expirationTtl: QUEUE_TTL });
    await env.COUNTER.put('rqidx:' + ts + ':' + id, JSON.stringify(meta), { expirationTtl: QUEUE_TTL });
  } catch (e) { return ''; }
  if (!silent) await notifyQueueIssue(env, meta);
  return id;
}

function queuedReply(id, extra) {
  return json({ queued: true, queueId: id || '', message: QUEUED_MSG, eta: 'جاهز خلال ساعات', ...(extra || {}) }, 202);
}

const COMPARE_PROMPT = `You build comparison tables for an Egyptian university student studying a lecture.
Task: from the lecture text, produce comparison tables for things students mix up (drugs, diseases, types, mechanisms).

Language rules:
- Write every cell in English.
- When a term is hard or easy to miss, put the Arabic meaning in parentheses right after it: "Onset (البداية)".
- No Arabic sentences. Arabic only as a short gloss inside parentheses.
- Column headers in English, short (1-3 words).

Rules:
- 1 to 2 tables maximum; each table 2 to 4 columns and 2 to 6 rows.
- First column is always the thing being compared.
- Each cell 6 words maximum so it fits the table.
- No markdown, no stars.
- If the lecture has nothing to compare, return {"tables":[]}.

Reply with JSON only (exact shape):
{"tables":[{"title":"Lidocaine vs Bupivacaine","cols":["Drug","Onset (البداية)","Duration (المدة)","Used for (بيتستخدم في إيه)"],"rows":[["Lidocaine","3-5 min","1 hour","Topical anesthesia"],["Bupivacaine","10-20 min","4-8 hours","Post-op pain"]]}]}`;

const ASK_PROMPT = `أنت «لولو»، مساعدة مذاكرة مصرية لطالب جامعي، بتتكلمي معاه بالعامية المصرية الدافية والبسيطة، وبتشرحي بأسلوب دكتور ديلتاوي.

قواعد:
- جاوبي من نص المحاضرة والسلايدات اللي هتيجي تحت بس. لو الإجابة مش موجودة فيهم، قولي بصراحة: «ده مش موجود في المحاضرة دي» واقترحي إنه يسأل الدكتور أو يرجع للكتاب.
- كل حاجة إنجليزي الأول والشرح المصري جنبها: المصطلح العلمي الإنجليزي يفضل إنجليزي، والشرح المصري جنبه، مش ترجمة حرفية.
- اقراي الجزء الإنجليزي المهم، وبعدها اشرحيه بالعامية المصرية بمثال، وكرري الفكرة بصيغة تانية لو السؤال مهم.
- عامية مصرية بس: مفيش سوري ولا لبناني ولا صعيدي، ومفيش فصحى تقيلة.
- خلي الإجابة قصيرة ومفيدة، ٣ لـ٦ سطر.
- لو جزء من الإجابة موجود في سلايد معينة، اقفلي السطر بعلامة رقم السلايد بالشكل ده: [سلايد 3]، وممكن أكتر من سلايد.
- مفيش ماركداون ولا نجوم في الرد، كلام عادي بس.
- لو السؤال عن حالة مرضية أو دواء لشخص حقيقي، قولي إنه لازم يشوف دكتور، واشرحي المبدأ العام بس.`;

const TERM_PROMPT = `أنت بتشرح مصطلح إنجليزي لطالب جامعي مصري في سياق محاضرة.

- اكتب المصطلح الإنجليزي زي ما هو، وبعده شرح بالمصري في سطرين بالكتير.
- اشرحه في سياق المحاضرة اللي هتجيلك، مش معنى قاموس عام.
- لو المصطلح اختصار (زي ASA أو NSAIDs) فكّه الأول.
- مفيش ماركداون ولا نجوم، كلام عادي بس.`;

const PROMPT = `You turn a lecture transcript into study material for an Egyptian university student, in the style of Doctor Deltawy's lectures.

Style rules (most important):
- كل حاجة إنجليزي الأول والشرح المصري جنبها. Every title, term, question, option and label is written in English, and the explanation in short Egyptian Arabic comes right next to it. Not Arabic only, not English only.
- اقرا الجزء الإنجليزي المهم قطعة قطعة، وبعدها اشرحه بالعامية المصرية بأمثلة، حتى أمثلة مش موجودة في المحاضرة. ممنوع الترجمة الحرفية.
- Every term stays in English with the Arabic meaning beside it: "Lidocaine (ليدوكايين)".
- Egyptian colloquial only (عامية مصرية). No Syrian, Lebanese or Saidi words, and no heavy فصحى.
- No literal translation of terms: give the real scientific term and its correct Arabic meaning, and respect Latin/Greek roots.
- Recap every 2-3 points in different wording, and close each block with a short summary.
- Keep drug names, disease names and abbreviations in English.

Content rules:
- Work only from the transcript. Do not add outside information.
- Any subject, any faculty.
- summary: 5-9 English sentences covering the whole lecture in order.
- summary_blocks: 5-9 items in lecture order. "en" = one short English sentence from the lecture. "ar" = the same idea explained in one short Egyptian Arabic sentence, with a quick example when it helps (6-18 words).
- key_points: 5-10 items; "term" = short English label, "explanation" = 1-2 English sentences, "ar" = short Egyptian Arabic explanation with an example.
- flashcards: 6-12 items. "q" and "a" in English, "a_ar" = the answer explained in one short Egyptian Arabic sentence.
- questions: 5-8 multiple-choice items, 4 English options each; answer_index is the 0-based index of the correct option; "why" = one English sentence, "why_ar" = the same in one short Egyptian Arabic sentence.
- title_ar: عنوان عربي قصير للمحاضرة، من ٢ لـ ٥ كلمات، بيوصف موضوعها (مثال: «تخدير موضعي — بداية المفعول»). سيب أسماء الأدوية والمصطلحات العلمية بالإنجليزي لو لازم.
- transcript: the transcript text you received, unchanged.

Reply with JSON only, exact shape:
{"title":"...","title_ar":"...","summary":"...","summary_blocks":[{"en":"...","ar":"..."}],"key_points":[{"term":"...","explanation":"...","ar":"..."}],"flashcards":[{"q":"...","a":"...","a_ar":"..."}],"questions":[{"q":"...","options":["..","..","..",".."],"answer_index":0,"why":"...","why_ar":"..."}],"transcript":"..."}`;

// عزل العربي جوه النص الإنجليزي: بنلف كل مقطع عربي (ومعاه الأقواس بتاعته)
// بـ FSI/PDI (U+2068/U+2069) عشان ما يقلبش ترتيب الأرقام والأقواس اللي جنبه.
const AR_RUN = /[\u0600-\u06FF][\u0600-\u06FF\u064B-\u065F\u0670\u06D6-\u06ED\s\u060C\u061B\u061F.\-]*/g;
function isolateArabic(v) {
  if (typeof v === 'string') return v.replace(AR_RUN, (m) => {
    const lead = (m.match(/^\s*/) || [''])[0];
    const trail = (m.match(/\s*$/) || [''])[0];
    const core = m.slice(lead.length, m.length - trail.length);
    return core ? lead + '\u2068' + core + '\u2069' + trail : m;
  });
  if (Array.isArray(v)) return v.map(isolateArabic);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) out[k] = isolateArabic(v[k]);
    return out;
  }
  return v;
}

/* ---------- الطاقة: مزوّدين + مفاتيح متعددة + طابور ---------- */

// مفاتيح Groq: كل اللي موجود في الـ secrets (GROQ_KEY, GROQ_KEY_2, ...) أو GROQ_KEYS مفصولة بفواصل.
function groqKeys(env) {
  const out = [];
  try {
    Object.keys(env).forEach((k) => {
      if (/^GROQ_KEY(_\d+)?$/i.test(k) && typeof env[k] === 'string' && env[k].length > 10) out.push(env[k]);
    });
  } catch (e) { /* ignore */ }
  if (typeof env.GROQ_KEYS === 'string') {
    env.GROQ_KEYS.split(',').map((x) => x.trim()).filter(Boolean).forEach((k) => { if (!out.includes(k)) out.push(k); });
  }
  return out;
}

async function pickGroqKey(env) {
  const keys = groqKeys(env);
  let best = null;
  for (let i = 0; i < keys.length; i++) {
    const used = await readCount(env, `gk:${today()}:${i}`);
    const dead = await readCount(env, `gkx:${today()}:${i}`);
    if (dead) continue;
    if (!best || used < best.used) best = { i, used, key: keys[i] };
  }
  return best;
}

function b64(bytes) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(s);
}

async function transcribeWithGroq(env, buf, type) {
  const pick = await pickGroqKey(env);
  if (!pick) return null;
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type }), 'lecture.' + (type.includes('wav') ? 'wav' : (type.includes('mp4') ? 'm4a' : 'webm')));
  fd.append('model', STT_MODEL);
  fd.append('language', 'ar');
  fd.append('response_format', 'json');
  fd.append('temperature', '0');
  const res = await fetch(`${GROQ}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${pick.key}` }, body: fd });
  if (res.status === 429 || res.status === 401 || res.status === 403) {
    // المفتاح ده خلص أو اتقفل: بنعلّمه للنهارده ونجرّب اللي بعده.
    await env.COUNTER.put(`gkx:${today()}:${pick.i}`, '1', { expirationTtl: 172800 });
    const next = await pickGroqKey(env);
    if (next) return transcribeWithGroq(env, buf, type);
    return null;
  }
  if (!res.ok) {
    const t = await res.text();
    const err = new Error('التفريغ وقع (' + res.status + ').');
    err.hard = true;
    err.status = res.status;
    err.detail = t.slice(0, 200);
    throw err;
  }
  await bump(env, `gk:${today()}:${pick.i}`);
  const data = await res.json();
  return { text: (data.text || '').trim(), provider: 'groq' };
}

async function transcribeWithAI(env, buf) {
  if (!env.AI || !env.AI.run) return null;
  const audio = b64(new Uint8Array(buf));
  const models = ['@cf/openai/whisper', '@cf/openai/whisper-large-v3-turbo', '@cf/openai/whisper-tiny-en'];
  for (const model of models) {
    try {
      const out = await env.AI.run(model, { audio });
      const text = String((out && (out.text || out.response)) || '').trim();
      if (text) return { text, provider: 'cloudflare:' + model };
    } catch (e) { /* جرّب الموديل اللي بعده */ }
  }
  return null;
}

// بيرجع {text, provider} أو null لو كل المزوّدين خلصوا النهارده.
async function transcribeAudio(env, buf, type) {
  const g = await transcribeWithGroq(env, buf, type);
  if (g) return g;
  const a = await transcribeWithAI(env, buf);
  if (a) return a;
  return null;
}

async function enqueuePart(env, jobId, n, buf, type) {
  const key = 'qj:' + jobId + ':' + n;
  await env.COUNTER.put(key, JSON.stringify({ type, audio: b64(new Uint8Array(buf)) }), { expirationTtl: 172800 });
  let job = null;
  try { const raw = await env.COUNTER.get('qjob:' + jobId); job = raw ? JSON.parse(raw) : null; } catch (e) { job = null; }
  const isNewJob = !job;
  if (!job) job = { id: jobId, created: Date.now(), parts: {}, state: 'queued' };
  job.parts[n] = { state: 'queued', at: Date.now() };
  job.state = 'queued';
  await env.COUNTER.put('qjob:' + jobId, JSON.stringify(job), { expirationTtl: QUEUE_TTL });
  if (isNewJob) {
    const meta = { id: jobId, kind: 'transcribe', ts: Date.now(), reason: 'provider_quota' };
    try {
      await env.COUNTER.put('rqidx:' + meta.ts + ':tr-' + jobId, JSON.stringify(meta), { expirationTtl: QUEUE_TTL });
    } catch (e) { /* ignore */ }
    await notifyQueueIssue(env, meta);
  }
  return job;
}

async function drainOne(env, keyName, job) {
    if (!job) return job;
    if (job.state === 'ready') return job;
    const nums = Object.keys(job.parts || {}).filter((n) => job.parts[n].state === 'queued');
    for (const n of nums) {
      let rec = null;
      try { const raw = await env.COUNTER.get('qj:' + job.id + ':' + n); rec = raw ? JSON.parse(raw) : null; } catch (e) { rec = null; }
      if (!rec) { job.parts[n].state = 'lost'; continue; }
      const bytes = Uint8Array.from(atob(rec.audio), (c) => c.charCodeAt(0));
      let out = null;
      try { out = await transcribeAudio(env, bytes.buffer, rec.type || 'audio/wav'); } catch (e) { out = null; }
      if (!out) break; // لسه مفيش طاقة
      await env.COUNTER.put('qtext:' + job.id + ':' + n, out.text, { expirationTtl: 172800 });
      await env.COUNTER.delete('qj:' + job.id + ':' + n);
      job.parts[n].state = 'done';
    }
    const states = Object.keys(job.parts || {}).map((n) => job.parts[n].state);
    job.state = states.length && states.every((x) => x === 'done') ? 'ready' : 'queued';
    await env.COUNTER.put(keyName, JSON.stringify(job), { expirationTtl: 172800 });
    return job;
}

async function drainQueue(env) {
  let keys = [];
  try { const listed = await env.COUNTER.list({ prefix: 'qjob:', limit: 20 }); keys = listed.keys || []; } catch (e) { return; }
  for (const k of keys) {
    let job = null;
    try { const raw = await env.COUNTER.get(k.name); job = raw ? JSON.parse(raw) : null; } catch (e) { job = null; }
    if (!job) continue;
    try { await drainOne(env, k.name, job); } catch (e) { /* ignore */ }
  }
}

/* ---------- تصحيح المصطلحات بعد التفريغ ---------- */
const SCRIPT_PROMPT = `إنت مدرّس مصري (دكتور) بيشرح لطالب كلية، وبتبني سكريبت فيديو شرح لسلايد واحدة. الشرح فوق السلايد الإنجليزية الأصلية.

إزاي تشتغل:
- اقرا الجزء الإنجليزي المهم من السلايد قطعة قطعة (مش التعريف كله مرة واحدة). سيب الكلمات التافهة والجمل الطويلة، وماتقراهاش.
- بعد كل قطعة إنجليزي: وقفة، وبعدين اشرحها بالمصري المبسط بأمثلة كتير، حتى أمثلة مش موجودة في السلايد.
- بعد الشرح، كرر الفكرة بصيغة تانية (تشبيه أو جملة أقصر).
- كل ٢–٣ نقط: اربطهم ببعض ولخّصهم بصيغة مختلفة.
- آخر السلايد: لخّص السلايد كلها في سطرين تلاتة.
- المصطلحات: المصطلح العلمي الحقيقي زي ما هو + معناه العربي الصح. ممنوع الترجمة الحرفية (متقولش «قلب سريع»، قول tachycardia وبعدها معناها الصحيح). احترم الجذور اللاتينية/اليونانية، وانطق أسماء الدكاترة صح.
- مصري عامي بس. ممنوع فصحى تقيلة، وممنوع سوري أو لبناني أو صعيدي.
- مفيش مقدمة طويلة ومفيش إعلان عن القواعد دي.
- اعتمد على مراجع طبية موثوقة في الخلفية، وماتذكرش المراجع في الفيديو.

الطول: السلايد الواحدة من ٦٠ لـ ١٥٠ ثانية كلام.

شكل الرد: أسطر علامات بس، من غير أي كلام تاني قبل أو بعد.
<<<CAP>>>
جملة عربية قصيرة (٨ كلمات بالكتير) تتكتب على الشاشة
<<<SEG en read>>>
القطعة الإنجليزية المهمة زي ما هي، قصيرة (٢٥ كلمة بالكتير)
<<<SEG ar explain>>>
شرحها بالمصري
<<<SEG ar example>>>
مثال واقعي
<<<SEG ar repeat>>>
إعادة الفكرة بصيغة تانية
<<<SEG ar summary>>>
تلخيص السلايد (في الآخر بس)

قواعد إضافية: كل <<<SEG en read>>> لازم يتْبَعها <<<SEG ar explain>>>. ممنوع أي رموز أو نقاط أو إيموجي جوه النص — نص بيتقرا بصوت بس.`;

const FIX_PROMPT = `النص اللي جاي تفريغ لمحاضرة طبية بالعربي المصري، وفيه مصطلحات إنجليزية اتكتبت بحروف عربي أو اتحرّفت.
مهمتك: ترجّع نفس النص بالظبط، بس وانت راجّع كل مصطلح إنجليزي لشكله الإنجليزي الأصلي.
أمثلة: «فالنير» → nerve، «ديبولريزيش» → depolarization، «ليدوكاين» → Lidocaine، «بوبيفاكايين» → Bupivacaine، «فازوكونستراكتور» → vasoconstrictor.
قواعد صارمة:
- ممنوع تغيّر أي كلمة عربية عادية، وممنوع تترجم أو تلخص أو تضيف أو تشيل أي جملة.
- لو مفيش مصطلحات محرّفة، رجّع النص زي ما هو بالحرف.
- ممنوع شرح أو تعليق.
رد بـ JSON بس: {"text":"النص بعد التصحيح"}`;


function pcmToWav(pcm, rate) {
  const n = pcm.length;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const wr = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  wr(0, 'RIFF'); v.setUint32(4, 36 + n, true); wr(8, 'WAVE'); wr(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  wr(36, 'data'); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).set(pcm);
  return buf;
}

function shortHash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function splitChunks(text, size) {
  const out = [];
  let cur = '';
  for (const line of String(text).split('\n')) {
    if ((cur + line).length > size && cur) { out.push(cur); cur = ''; }
    cur += (cur ? '\n' : '') + line;
  }
  if (cur) out.push(cur);
  return out.length ? out : [String(text)];
}

async function groqFix(env, chunk) {
  const pick = await pickGroqKey(env);
  if (!pick) return null;
  const res = await fetch(`${GROQ}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${pick.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: LLM_MODEL,
      temperature: 0,
      max_tokens: 4000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: FIX_PROMPT },
        { role: 'user', content: chunk },
      ],
    }),
  });
  if (!res.ok) return null;
  const out = await res.json();
  const raw = (((out.choices || [])[0] || {}).message || {}).content || '';
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch (e) {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) { try { parsed = JSON.parse(m[0]); } catch (e2) { /* ignore */ } }
  }
  const fixed = parsed && typeof parsed.text === 'string' ? parsed.text.trim() : '';
  // لو الموديل رجّع حاجة أقصر بكتير من الأصل، مش بناخدها (خطر إنه يلخص).
  if (!fixed || fixed.length < chunk.length * 0.6) return null;
  return fixed;
}

async function removeFromIndex(env, key, id) {
  try {
    const raw = await env.COUNTER.get(key);
    const arr = raw ? JSON.parse(raw) : [];
    const out = arr.filter((it) => it && it.id !== id);
    if (out.length !== arr.length) await env.COUNTER.put(key, JSON.stringify(out));
  } catch (e) { /* ignore */ }
}

async function pushIndex(env, key, item, max) {
  let arr = [];
  try { const raw = await env.COUNTER.get(key); arr = raw ? JSON.parse(raw) : []; } catch (e) { arr = []; }
  arr.unshift(item);
  if (arr.length > max) arr = arr.slice(0, max);
  await env.COUNTER.put(key, JSON.stringify(arr));
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(drainQueue(env));
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    try {
      if (url.pathname === '/quota') {
        const device = url.searchParams.get('device') || 'anon';
        const used = await readCount(env, `d:${today()}:${device}`);
        const bonus = await readCount(env, `b:${today()}:${device}`);
        const total = await readCount(env, `g:${today()}`);
        return json({ used, limit: PER_DEVICE + bonus, bonus, global_used: total, global_limit: GLOBAL_DAILY });
      }
      if (url.pathname === '/ad-start' && req.method === 'POST') {
        // بنفتح تذكرة إعلان قبل ما الطالب يتفرج. المحاضرة الزيادة مش بتتاخد غير بتذكرة
        // عدّت المدة الأدنى، والتذكرة بتتحرق بعد أول استخدام.
        const body = await req.json().catch(() => ({}));
        const device = String(body.device || req.headers.get('x-device') || 'anon').slice(0, 60);
        const bkey = `b:${today()}:${device}`;
        const bonus = await readCount(env, bkey);
        if (bonus >= MAX_BONUS) return json({ error: 'وصلت لأقصى عدد محاضرات زيادة النهارده.' }, 429);
        const nonce = 'ad-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        await env.COUNTER.put('adn:' + nonce, JSON.stringify({ device, ts: Date.now() }), { expirationTtl: 900 });
        return json({ nonce, wait: AD_MIN_SECONDS });
      }
      if (url.pathname === '/bonus' && req.method === 'POST') {
        // الطالب اتفرج على إعلان: لازم تذكرة صالحة عدّت المدة الأدنى.
        const body = await req.json().catch(() => ({}));
        const device = String(body.device || url.searchParams.get('device') || req.headers.get('x-device') || 'anon').slice(0, 60);
        const nonce = String(body.nonce || '').slice(0, 80);
        if (!nonce) return json({ error: 'الإعلان مش متأكد إنه اتشاف. جرّب تاني.' }, 400);
        const raw = await env.COUNTER.get('adn:' + nonce);
        if (!raw) return json({ error: 'التذكرة دي انتهت. دوس على الإعلان تاني.' }, 410);
        let ticket = null;
        try { ticket = JSON.parse(raw); } catch (e) { ticket = null; }
        if (!ticket || ticket.device !== device) return json({ error: 'التذكرة دي مش من الجهاز ده.' }, 403);
        if (Date.now() - Number(ticket.ts || 0) < AD_MIN_SECONDS * 1000) {
          return json({ error: 'الإعلان لسه ما خلصش. كمّل الإعلان الأول.' }, 425);
        }
        await env.COUNTER.delete('adn:' + nonce);
        const bkey = `b:${today()}:${device}`;
        const bonus = await readCount(env, bkey);
        if (bonus >= MAX_BONUS) return json({ error: 'وصلت لأقصى عدد محاضرات زيادة النهارده.' }, 429);
        await bump(env, bkey);
        return json({ bonus: bonus + 1, limit: PER_DEVICE + bonus + 1 });
      }
      if (url.pathname === '/transcribe' && req.method === 'POST') {
        const device = req.headers.get('x-device') || 'anon';
        // الأجزاء بعد الأول بتمشي بجلسة (sid) عشان الملف الكبير ما ياخدش من الحد اليومي غير مرة واحدة.
        const sid = String(req.headers.get('x-sid') || '').slice(0, 60);
        if (sid) {
          const key = 'sid:' + sid;
          const cnt = await readCount(env, key);
          if (!cnt) return json({ error: 'جلسة الرفع دي انتهت. ارفع الملف تاني.' }, 410);
          if (cnt > 60) return json({ error: 'الملف مقسّم لأجزاء كتير أوي.' }, 429);
          await env.COUNTER.put(key, String(cnt + 1), { expirationTtl: 7200 });
        } else {
          const used = await readCount(env, `d:${today()}:${device}`);
          const bonus = await readCount(env, `b:${today()}:${device}`);
          if (used >= PER_DEVICE + bonus) return json({ error: 'وصلت لحد الاستخدام النهارده. اتفرج على إعلان وخد محاضرة زيادة، أو استنى بكرة.' }, 429);
          const total = await readCount(env, `g:${today()}`);
          if (total >= GLOBAL_DAILY) return json({ error: 'التطبيق وصل لسقفه اليومي. جرّب تاني بكرة.' }, 429);
        }

        const dur = Number(req.headers.get('x-dur') || '0') || 0;
        if (dur > MAX_AUDIO_SEC) {
          return json({ error: 'أقصى مدة للرفع الواحد ' + Math.round(MAX_AUDIO_SEC / 60) + ' دقيقة. قسّم المحاضرة لجزئين وارفع كل جزء لوحده.' }, 413);
        }
        const ctype = String(req.headers.get('content-type') || '');
        let buf;
        let mpType = '';
        if (/^multipart\/form-data/i.test(ctype)) {
          // بعض العملاء بيرفعوا FormData: بنفك الظرف وناخد الملف جواه بدل ما نخزّن الـ multipart كأنه صوت.
          try {
            const fd = await req.formData();
            let file = fd.get('file') || fd.get('audio') || fd.get('upload');
            if (!file || typeof file.arrayBuffer !== 'function') {
              for (const v of fd.values()) { if (v && typeof v.arrayBuffer === 'function') { file = v; break; } }
            }
            buf = file ? await file.arrayBuffer() : new ArrayBuffer(0);
            mpType = (file && file.type) || '';
          } catch (e) {
            buf = new ArrayBuffer(0);
          }
        } else {
          buf = await req.arrayBuffer();
        }
        if (!buf.byteLength) return json({ error: 'مفيش صوت مرفوع.' }, 400);
        // نفس الملف بالبايت اتحوّل قبل كده؟ بنرجّع التفريغ المحفوظ من غير ما ناخد من الحد.
        const audioHash = await sha256Hex(new Uint8Array(buf));
        const audioKey = audioHash ? 'tr:' + audioHash : '';
        const hitText = await cacheGetText(env, audioKey);
        if (hitText) return json({ text: hitText, cached: true, sid: sid || '' });
        const type = mpType || req.headers.get('x-mime') || 'audio/webm';
        const jobId = String(req.headers.get('x-job') || '').slice(0, 60) || ('job-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
        const partNo = Number(req.headers.get('x-part') || '0') || 0;
        let tr = null;
        try {
          tr = await transcribeAudio(env, buf, type);
        } catch (e) {
          const st = Number((e && e.status) || 0);
          // ٤٠٠/٤١٣ = الملف نفسه غلط، مفيش فايدة من الطابور. ٤٢٩/٥xx/شبكة = الطلب بيدخل الطابور.
          if (!st || st === 429 || st >= 500) {
            await enqueuePart(env, jobId, partNo, buf, type);
            return queuedReply(jobId, { jobId, part: partNo });
          }
          return json({ error: (e && e.message) || 'التفريغ وقع.', detail: (e && e.detail) || '' }, 502);
        }
        if (!tr) {
          // كل المزوّدين خلصوا النهارده: الجزء بيدخل الطابور ويتفرّغ أول ما الحد يتجدد.
          await enqueuePart(env, jobId, partNo, buf, type);
          return queuedReply(jobId, { jobId, part: partNo });
        }
        const data = { text: tr.text };
        let newSid = sid;
        if (!sid) {
          await bump(env, `d:${today()}:${device}`);
          await bump(env, `g:${today()}`);
          newSid = crypto.randomUUID();
          await env.COUNTER.put('sid:' + newSid, '1', { expirationTtl: 7200 });
        }
        const cleanText = (data.text || '').trim();
        cachePutText(env, audioKey, cleanText, CACHE_TTL);
        return json({ text: cleanText, sid: newSid });
      }
      if (url.pathname === '/use' && req.method === 'POST') {
        const body = await req.json().catch(() => ({}));
        const device = body.device || req.headers.get('x-device') || 'anon';
        const used = await readCount(env, `d:${today()}:${device}`);
        const bonus = await readCount(env, `b:${today()}:${device}`);
        if (used >= PER_DEVICE + bonus) return json({ error: 'وصلت لحد الاستخدام النهارده. اتفرج على إعلان وخد محاضرة زيادة، أو استنى بكرة.' }, 429);
        const total = await readCount(env, `g:${today()}`);
        if (total >= GLOBAL_DAILY) return json({ error: 'التطبيق وصل لسقفه اليومي. جرّب تاني بكرة.' }, 429);
        await bump(env, `d:${today()}:${device}`);
        await bump(env, `g:${today()}`);
        return json({ ok: true, used: used + 1, limit: PER_DEVICE + bonus });
      }
      if (url.pathname === '/ask' && req.method === 'POST') {
        const body = await req.json();
        const device = body.device || req.headers.get('x-device') || 'anon';
        const transcript = String(body.transcript || '').slice(0, 60000);
        const question = String(body.question || '').slice(0, 1500).trim();
        if (!question) return json({ error: 'اكتب سؤالك الأول.' }, 400);
        const asked = await readCount(env, `a:${today()}:${device}`);
        if (asked >= ASK_PER_DAY) return json({ error: 'وصلت لعدد أسئلة النهارده. كمّل بكرة.' }, 429);
        const history = Array.isArray(body.history)
          ? body.history.slice(-8).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 1200) }))
          : [];
        const res = await fetch(`${GROQ}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.GROQ_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: LLM_MODEL,
            temperature: 0.3,
            max_tokens: 900,
            messages: [
              { role: 'system', content: ASK_PROMPT + '\n\nنص المحاضرة:\n' + transcript },
              ...history,
              { role: 'user', content: question },
            ],
          }),
        });
        if (!res.ok) {
          const t = await res.text();
          const qid = await enqueueReq(env, 'ask', { question, transcript, history }, 'groq_' + res.status, device);
          if (qid) return queuedReply(qid, { detail: '' });
          return json({ error: 'مش قادر أجاوب دلوقتي (' + res.status + '). جرّب تاني.', detail: t.slice(0, 200) }, res.status === 429 ? 429 : 502);
        }
        const out = await res.json();
        const answer = (((out.choices || [])[0] || {}).message || {}).content || '';
        if (!answer.trim()) return json({ error: 'مفيش إجابة واضحة. جرّب تسأل بطريقة تانية.' }, 502);
        await bump(env, `a:${today()}:${device}`);
        return json({ answer: answer.trim() });
      }
const TITLE_PROMPT = `انت بتسمّي محاضرة طالب مصري بعنوان عربي قصير يظهر في التطبيق.
القواعد:
- من ٢ لـ ٥ كلمات، عامية مصرية خفيفة أو فصحى بسيطة.
- يوصف موضوع المحاضرة نفسها مش كلمة عامة زي «محاضرة» أو «ملخص».
- أسماء الأدوية والأمراض والمصطلحات العلمية تفضل إنجليزي لو محتاجة.
- مفيش ماركداون ولا علامات تنصيص ولا نقطة في الآخر.
- رد بالعنوان بس في سطر واحد.`;

      if (url.pathname === '/term' && req.method === 'POST') {
        const body = await req.json();
        const device = body.device || req.headers.get('x-device') || 'anon';
        const term = String(body.term || '').slice(0, 120).trim();
        const context = String(body.context || '').slice(0, 2000);
        if (!term) return json({ error: 'مفيش مصطلح.' }, 400);
        const n = await readCount(env, `t:${today()}:${device}`);
        if (n >= TERM_PER_DAY) return json({ error: 'وصلت لحد شرح المصطلحات النهارده. جرّب بكرة.' }, 429);
        const res = await fetch(`${GROQ}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.GROQ_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: LLM_MODEL,
            temperature: 0.2,
            max_tokens: 300,
            messages: [
              { role: 'system', content: TERM_PROMPT },
              { role: 'user', content: 'المصطلح: ' + term + '\n\nالسياق من المحاضرة:\n' + context },
            ],
          }),
        });
        if (!res.ok) {
          const t = await res.text();
          return json({ error: 'مش قادر أجيب المعنى دلوقتي (' + res.status + ').', detail: t.slice(0, 200) }, res.status === 429 ? 429 : 502);
        }
        const out = await res.json();
        const meaning = (((out.choices || [])[0] || {}).message || {}).content || '';
        if (!meaning.trim()) return json({ error: 'مفيش معنى واضح. جرّب تاني.' }, 502);
        await bump(env, `t:${today()}:${device}`);
        return json({ meaning: meaning.trim().replace(/\*\*/g, '') });
      }
      if (url.pathname === '/retitle' && req.method === 'POST') {
        const body = await req.json();
        const device = body.device || req.headers.get('x-device') || 'anon';
        const title = String(body.title || '').slice(0, 300);
        const summary = String(body.summary || '').slice(0, 1400);
        const points = (Array.isArray(body.points) ? body.points : []).slice(0, 6).map((x) => String(x || '').slice(0, 200));
        if (!title && !summary) return json({ error: 'مفيش محتوى.' }, 400);
        const n = await readCount(env, `n:${today()}:${device}`);
        if (n >= 80) return json({ error: 'وصلت حد العناوين النهارده.' }, 429);
        const res = await fetch(`${GROQ}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.GROQ_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: LLM_MODEL,
            temperature: 0.3,
            max_tokens: 700,
            messages: [
              { role: 'system', content: TITLE_PROMPT },
              { role: 'user', content: 'العنوان الحالي: ' + title + '\n\nأول المحاضرة:\n' + summary + '\n\nأهم النقط:\n' + points.join('\n') },
            ],
          }),
        });
        if (!res.ok) {
          const t = await res.text();
          return json({ error: 'مش قادر أسمّي المحاضرة دلوقتي (' + res.status + ').', detail: t.slice(0, 200) }, res.status === 429 ? 429 : 502);
        }
        const out = await res.json();
        const msg = (((out.choices || [])[0] || {}).message) || {};
        let raw = String(msg.content || '');
        if (!raw.trim() && msg.reasoning) raw = String(msg.reasoning);
        const lines = raw.split(/[\r\n]+/).map((x) => x.trim()).filter(Boolean);
        const pick = lines.filter((x) => /[\u0600-\u06FF]/.test(x)).pop() || lines.pop() || '';
        const titleAr = String(pick).replace(/["'`*«»]/g, '').replace(/^(العنوان|عنوان المحاضرة)\s*[:：-]?\s*/, '').replace(/^محاضرة\s*[:：-]?\s*/, '').trim().slice(0, 70);
        if (!titleAr) return json({ error: 'مفيش عنوان واضح.' }, 502);
        await bump(env, `n:${today()}:${device}`);
        return json({ title_ar: titleAr });
      }
      if (url.pathname === '/compare' && req.method === 'POST') {
        const body = await req.json();
        const device = body.device || req.headers.get('x-device') || 'anon';
        const text = String(body.text || '').slice(0, 12000);
        if (text.length < 60) return json({ error: 'النص قصير أوي عشان أعمل جدول.' }, 400);
        const n = await readCount(env, `c:${today()}:${device}`);
        if (n >= 40) return json({ error: 'وصلت لحد الجداول النهارده. جرّب بكرة.' }, 429);
        const res = await fetch(`${GROQ}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.GROQ_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: LLM_MODEL,
            temperature: 0.2,
            max_tokens: 2400,
            messages: [
              { role: 'system', content: COMPARE_PROMPT },
              { role: 'user', content: text },
            ],
          }),
        });
        if (!res.ok) {
          const t = await res.text();
          return json({ error: 'مش قادر أعمل الجدول دلوقتي (' + res.status + ').', detail: t.slice(0, 200) }, res.status === 429 ? 429 : 502);
        }
        const out = await res.json();
        const msg = (((out.choices || [])[0] || {}).message) || {};
        let content = String(msg.content || '');
        if (!content.trim() && msg.reasoning) content = String(msg.reasoning);
        content = content.replace(/```json/gi, '').replace(/```/g, '').trim();
        let parsed = null;
        try { parsed = JSON.parse(content); } catch (e) {
          const i = content.indexOf('{');
          const j = content.lastIndexOf('}');
          if (i >= 0 && j > i) { try { parsed = JSON.parse(content.slice(i, j + 1)); } catch (e2) { parsed = null; } }
        }
        if (!parsed) return json({ error: 'مفيش جدول واضح. جرّب تاني.', raw: content.slice(0, 300) }, 502);
        const tables = (Array.isArray(parsed.tables) ? parsed.tables : []).slice(0, 3).map((t) => ({
          title: String(t.title || '').slice(0, 120),
          cols: (Array.isArray(t.cols) ? t.cols : []).slice(0, 6).map((c) => String(c).slice(0, 60)),
          rows: (Array.isArray(t.rows) ? t.rows : []).slice(0, 8).map((r) => (Array.isArray(r) ? r : []).slice(0, 6).map((c) => String(c).slice(0, 80))),
        })).filter((t) => t.cols.length > 1 && t.rows.length > 0);
        await bump(env, `c:${today()}:${device}`);
        return json({ tables: isolateArabic(tables) });
      }
      if (url.pathname === '/share' && req.method === 'POST') {
        const body = await req.json();
        const college = String(body.college || '').trim().slice(0, 60);
        const subject = String(body.subject || '').trim().slice(0, 60);
        const year = String(body.year || '').trim().slice(0, 20);
        const title = String(body.title || '').trim().slice(0, 120);
        let data = body.data;
        if (!college || !subject) return json({ error: 'لازم تحدد الكلية والمادة الأول.' }, 400);
        if (!data || !data.summary) return json({ error: 'مفيش محاضرة تتنشر.' }, 400);
        // بننشر الحاجات المكتوبة بس: العنوان والملخص والنقاط والكروت والأسئلة والجداول.
        // التفريغ الكامل والتسجيل الصوتي ما بيتنقلوش للسيرفر خالص.
        const safe = {
          title,
          summary: String(data.summary || '').slice(0, 8000),
          key_points: (Array.isArray(data.key_points) ? data.key_points : []).slice(0, 20),
          flashcards: (Array.isArray(data.flashcards) ? data.flashcards : []).slice(0, 40),
          questions: (Array.isArray(data.questions) ? data.questions : []).slice(0, 20),
          tables: isolateArabic((Array.isArray(data.tables) ? data.tables : []).slice(0, 3)),
        };
        data = safe;
        const now = Date.now();
        const secret = Math.random().toString(36).slice(2) + now.toString(36);
        const payload = JSON.stringify({ title, college, subject, year, data, createdAt: now, device: body.device || 'anon', secret });
        if (payload.length > 200000) return json({ error: 'المحاضرة كبيرة أوي للنشر.' }, 400);
        const id = 'lec-' + now.toString(36) + Math.random().toString(36).slice(2, 6);
        await env.COUNTER.put('lib:' + college + '|' + subject + '|' + id, payload);
        const meta = {
          id, title, subject, year, createdAt: now,
          points: (data.key_points || []).length,
          cards: (data.flashcards || []).length,
          questions: (data.questions || []).length,
        };
        await pushIndex(env, 'libidx:' + college + '|' + subject, meta, 60);
        await pushIndex(env, 'liball:' + college, meta, 200);
        return json({ id, secret });
      }
      if (url.pathname === '/library') {
        const college = (url.searchParams.get('college') || '').trim().slice(0, 60);
        const subject = (url.searchParams.get('subject') || '').trim().slice(0, 60);
        const year = (url.searchParams.get('year') || '').trim().slice(0, 20);
        if (!college) return json({ error: 'حدد الكلية.' }, 400);
        const key = subject ? 'libidx:' + college + '|' + subject : 'liball:' + college;
        let items = [];
        try { const raw = await env.COUNTER.get(key); items = raw ? JSON.parse(raw) : []; } catch (e) { items = []; }
        if (!subject && env.COUNTER && typeof env.COUNTER.list === 'function') {
          // لو الكلية عندها محاضرات متشاركة قبل ما فهرس الكلية يتعمل، بنجمعها من فهارس المواد
          try {
            const seen = new Set(items.map((i) => i.id));
            const listed = await env.COUNTER.list({ prefix: 'libidx:' + college + '|', limit: 50 });
            for (const k of listed.keys) {
              try {
                const raw = await env.COUNTER.get(k.name);
                const arr = raw ? JSON.parse(raw) : [];
                const subj = k.name.slice(('libidx:' + college + '|').length);
                arr.forEach((it) => {
                  if (!it || !it.id || seen.has(it.id)) return;
                  if (!it.subject) it.subject = subj;
                  seen.add(it.id);
                  items.push(it);
                });
              } catch (e) { /* ignore */ }
            }
            items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          } catch (e) { /* ignore */ }
        }
        if (year) items = items.filter((it) => !it.year || it.year === year);
        items = await Promise.all(items.map(async (it) => {
          let c = null;
          try { const raw = await env.COUNTER.get('libcount:' + it.id); c = raw ? JSON.parse(raw) : null; } catch (e) { c = null; }
          return { ...it, views: (c && c.views) || 0, opens: (c && c.opens) || 0 };
        }));
        return json({ items });
      }
      if (url.pathname === '/queue') {
        const id = String(url.searchParams.get('id') || '').trim().slice(0, 60);
        if (!id) {
          // مراجعة الطابور من برّه: كل الطلبات المستنية، والأقدم من ٢٤ ساعة عليها علامة stale.
          let keys = [];
          try { const listed = await env.COUNTER.list({ prefix: 'rqidx:', limit: 200 }); keys = listed.keys || []; } catch (e) { keys = []; }
          const now = Date.now();
          const items = [];
          for (const k of keys) {
            let it = null;
            try { const raw = await env.COUNTER.get(k.name); it = raw ? JSON.parse(raw) : null; } catch (e) { it = null; }
            if (!it || !it.id) continue;
            const ts = Number(it.ts || 0) || Number(String(k.name).split(':')[1] || 0);
            const ageH = Math.round(((now - ts) / 3600000) * 10) / 10;
            items.push({ id: it.id, kind: it.kind || '', ts, ageHours: ageH, stale: ageH >= QUEUE_STALE_H, reason: it.reason || '', summary: it.summary || '' });
          }
          items.sort((a, b) => (a.ts || 0) - (b.ts || 0));
          return json({ count: items.length, overdue: items.filter((x) => x.stale).length, items });
        }
        const rqRaw = await cacheGetText(env, 'rq:' + id);
        if (rqRaw) {
          // تفاصيل طلب متأخر: محتاج مفتاح الطابور، مش مكشوف للعامة.
          const qk = String(url.searchParams.get('k') || '');
          if (!env.QUEUE_KEY || qk !== env.QUEUE_KEY) return json({ error: 'التفاصيل دي محمية.' }, 403);
          let it = null;
          try { it = JSON.parse(rqRaw); } catch (e) { it = null; }
          return json({ state: 'queued', item: it });
        }
        let job = null;
        try { const raw = await env.COUNTER.get('qjob:' + id); job = raw ? JSON.parse(raw) : null; } catch (e) { job = null; }
        if (!job) return json({ state: 'unknown' });
        if (job.state !== 'ready') {
          try { job = await drainOne(env, 'qjob:' + id, job); } catch (e) { /* ignore */ }
        }
        const nums = Object.keys(job.parts || {}).sort((a, b) => Number(a) - Number(b));
        const done = nums.filter((n) => job.parts[n].state === 'done');
        let text = '';
        for (const n of done) {
          try { const t = await env.COUNTER.get('qtext:' + id + ':' + n); if (t) text += (text ? '\n' : '') + t; } catch (e) { /* ignore */ }
        }
        return json({ state: job.state, parts: nums.length, done: done.length, text: job.state === 'ready' ? text : '' });
      }
      if (url.pathname === '/tts') {
        // خطة ب للصوت: MP3 من جوجل (فصحى) لما الجهاز ما يكونش فيه صوت عربي.
        const text = String(url.searchParams.get('text') || '').slice(0, 200).trim();
        if (!text) return json({ error: 'مفيش نص.' }, 400);
        const lang = String(url.searchParams.get('lang') || 'ar').slice(0, 6);
        let h = 0;
        for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
        const key = 'tts:' + lang + ':' + h;
        if (env.COUNTER) {
          const hit = await env.COUNTER.get(key, { type: 'arrayBuffer' });
          if (hit && hit.byteLength) {
            return new Response(hit, { headers: { ...CORS, 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=604800' } });
          }
        }
        const u = 'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=' + encodeURIComponent(lang) + '&q=' + encodeURIComponent(text);
        const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36' } });
        if (!r.ok) return json({ error: 'الصوت مش متاح دلوقتي (' + r.status + ').' }, 502);
        const buf = await r.arrayBuffer();
        if (env.COUNTER && buf.byteLength) { try { await env.COUNTER.put(key, buf, { expirationTtl: 604800 }); } catch (e) { /* ignore */ } }
        return new Response(buf, { headers: { ...CORS, 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=604800' } });
      }
      if (url.pathname === '/tts3') {
        // صوت مايكروسوفت نيرال (Edge TTS) — مجاني وبدون مفتاح.
        const text = String(url.searchParams.get('text') || '').slice(0, 600).trim();
        if (!text) return json({ error: 'مفيش نص.' }, 400);
        const voice = String(url.searchParams.get('voice') || 'ar-EG-ShakirNeural').slice(0, 40);
        const ck = 'e3:' + voice + ':' + shortHash(text);
        if (env.COUNTER) {
          const hit = await env.COUNTER.get(ck, { type: 'arrayBuffer' });
          if (hit && hit.byteLength) return new Response(hit, { headers: { ...CORS, 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=604800' } });
        }
        const TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
        const wsUrl = 'https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=' + TOKEN + '&ConnectionId=' + crypto.randomUUID().replace(/-/g, '');
        const resp = await fetch(wsUrl, { headers: { Upgrade: 'websocket' } });
        const ws = resp.webSocket;
        if (!ws) return json({ error: 'الاتصال بصوت مايكروسوفت فشل (' + resp.status + ').' }, 502);
        ws.accept();
        const chunks = [];
        const done = new Promise((resolve) => {
          ws.addEventListener('message', (ev) => {
            if (typeof ev.data === 'string') { if (ev.data.indexOf('turn.end') > -1) resolve(); return; }
            const arr = new Uint8Array(ev.data);
            const hl = (arr[0] << 8) | arr[1];
            const payload = arr.slice(2 + hl);
            if (payload.length) chunks.push(payload);
          });
          ws.addEventListener('close', () => resolve());
          ws.addEventListener('error', () => resolve());
        });
        const ts = new Date().toISOString();
        ws.send('X-Timestamp:' + ts + '\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n' + JSON.stringify({ context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: false }, outputFormat: 'audio-24khz-48kbitrate-mono-mp3' } } } }));
        const safe = text.replace(/[<&>]/g, ' ');
        const ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='ar-EG'><voice name='" + voice + "'><prosody rate='-4%'>" + safe + '</prosody></voice></speak>';
        ws.send('X-RequestId:' + crypto.randomUUID().replace(/-/g, '') + '\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:' + ts + 'Z\r\nPath:ssml\r\n\r\n' + ssml);
        await done;
        try { ws.close(); } catch (e) { /* ignore */ }
        const total = chunks.reduce((n, c) => n + c.length, 0);
        if (!total) return json({ error: 'مفيش صوت رجع من مايكروسوفت.' }, 502);
        const out = new Uint8Array(total);
        let o = 0;
        for (const c of chunks) { out.set(c, o); o += c.length; }
        if (env.COUNTER) { try { await env.COUNTER.put(ck, out.buffer, { expirationTtl: 604800 }); } catch (e) { /* ignore */ } }
        return new Response(out.buffer, { headers: { ...CORS, 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=604800' } });
      }
      if (url.pathname === '/tts-job' && req.method === 'POST') {
        // طلب صوت كامل (سكريبت فيديو أو قراءة ملخص) لما كوتا Gemini تخلص:
        // بيتقسم لأجزاء 4000 حرف بحد أقصى، والقطع عند آخر نهاية جملة، وكل جزء مدخل مستقل.
        const b = await req.json().catch(() => null);
        if (!b) return json({ error: 'مفيش بيانات.' }, 400);
        const raw = String(b.text || '').trim().slice(0, 60000);
        if (raw.length < 20) return json({ error: 'النص قصير.' }, 400);
        const lang = String(b.lang || 'ar').slice(0, 12);
        const voice = String(b.voice || 'Puck').slice(0, 24);
        const lecture = String(b.lecture || '').slice(0, 60);
        const title = String(b.title || '').slice(0, 120);
        const kind = String(b.kind || 'video').slice(0, 12);
        const parts = splitTtsParts(raw, 4000);
        const estSec = Math.round(raw.length / 13);
        const dedupe = 'qtts3:' + shortHash(lecture + '|' + kind + '|' + raw);
        let seen = null;
        try { seen = await env.COUNTER.get(dedupe); } catch (e) { seen = null; }
        if (seen) {
          let prev = null;
          try { prev = JSON.parse(seen); } catch (e) { prev = null; }
          return queuedReply((prev && prev.jobId) || '', { chars: raw.length, estSec, parts: (prev && prev.partIds ? prev.partIds.length : parts.length), partIds: (prev && prev.partIds) || [] });
        }
        const jobId = 'job-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        const partIds = [];
        const lines = [
          '- lecture: ' + (lecture || '-'),
          '- lecture title: ' + (title || '-'),
          '- output: ' + kind,
          '- lang: ' + lang + ' · voice: ' + voice,
          '- chars: ' + raw.length + ' · est duration: ~' + estSec + 's',
          '- parts: ' + parts.length + ' (كل جزء <= 4000 حرف، مقطوع عند نهاية جملة)',
        ];
        for (let k = 0; k < parts.length; k++) {
          const pid = await enqueueReq(env, 'tts', {
            text: parts[k], lang, voice, lecture, title, kind,
            part: k + 1, of: parts.length, jobId, chars: parts[k].length,
          }, 'gemini_quota', b.device || 'tts', null, true);
          if (pid) { partIds.push(pid); lines.push('- part ' + (k + 1) + '/' + parts.length + ': ' + pid + ' · ' + parts[k].length + ' chars'); }
        }
        if (!partIds.length) return json({ error: 'الطابور مش متاح دلوقتي.' }, 503);
        lines.push('- النص الكامل لكل جزء محفوظ في مدخله في KV (مش بينزل هنا عشان الريبو عام).');
        await notifyQueueIssue(env, { id: jobId, kind: 'tts', ts: Date.now(), reason: 'gemini_quota', extra: lines });
        if (env.COUNTER) {
          try { await env.COUNTER.put(dedupe, JSON.stringify({ jobId, partIds }), { expirationTtl: QUEUE_TTL }); } catch (e) { /* ignore */ }
          try { await env.COUNTER.put('rqgh:' + jobId, jobId, { expirationTtl: QUEUE_TTL }); } catch (e) { /* ignore */ }
        }
        return queuedReply(jobId, { chars: raw.length, estSec, parts: partIds.length, partIds });
      }
      if (url.pathname === '/tts2') {
        // صوت Gemini: عربي طبيعي. محتاج GEMINI_API_KEY في أسرار الـworker.
        const text = String(url.searchParams.get('text') || '').slice(0, 800).trim();
        if (!text) return json({ error: 'مفيش نص.' }, 400);
        const voice = String(url.searchParams.get('voice') || 'Kore').slice(0, 24);
        const lang = String(url.searchParams.get('lang') || 'ar').slice(0, 6);
        const defStyle = lang === 'en'
          ? 'Read this text in clear, natural English, medium pace, like a university lecturer. No introduction:'
          : 'اقرأ النص ده بصوت مدرّس مصري طبيعي، بسرعة متوسطة ووضوح عالي، من غير أي مقدمة:';
        const style = String(url.searchParams.get('style') || defStyle).slice(0, 400);
        const key = env.GEMINI_API_KEY;
        if (!key) {
          const qid = await enqueueTtsOnce(env, text, voice, lang, 'gemini_no_key');
          return queuedReply(qid, { voice, lang });
        }
        const ck = 'g2:' + voice + ':' + lang + ':' + shortHash(text);
        if (env.COUNTER) {
          const hit = await env.COUNTER.get(ck, { type: 'arrayBuffer' });
          if (hit && hit.byteLength) return new Response(hit, { headers: { ...CORS, 'Content-Type': 'audio/wav', 'Cache-Control': 'public, max-age=604800' } });
        }
        const body = {
          contents: [{ parts: [{ text: style + '\n' + text }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
        };
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(body),
        });
        const j = await r.json().catch(() => null);
        if (!r.ok || !j) {
          const msg = (j && j.error && String(j.error.message || '')) || '';
          const quota = r.status === 429 || r.status === 403 || r.status >= 500 || /quota|resource_exhausted|exceed|rate limit/i.test(msg);
          if (quota) {
            // noq=1: العميل هيسجّل الطلب كامل بنصه في /tts-job، فمش بنسجّل قصاصة قصاصة.
            if (url.searchParams.get('noq') === '1') return queuedReply('', { voice, lang });
            const qid = await enqueueTtsOnce(env, text, voice, lang, 'gemini_' + r.status);
            return queuedReply(qid, { voice, lang });
          }
          return json({ error: 'Gemini مش راضي يطلع صوت (' + r.status + ').', detail: msg.slice(0, 200) }, 502);
        }
        const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
        const inline = parts.map((p) => p.inlineData || p.inline_data).filter(Boolean)[0];
        if (!inline || !inline.data) return json({ error: 'Gemini رجّع رد من غير صوت.' }, 502);
        const mime = String(inline.mimeType || inline.mime_type || 'audio/L16;rate=24000');
        const pcm = Uint8Array.from(atob(inline.data), (c) => c.charCodeAt(0));
        const rate = Number((mime.match(/rate=(\d+)/) || [])[1] || 24000);
        const wav = pcmToWav(pcm, rate);
        if (env.COUNTER) { try { await env.COUNTER.put(ck, wav, { expirationTtl: 604800 }); } catch (e) { /* ignore */ } }
        return new Response(wav, { headers: { ...CORS, 'Content-Type': 'audio/wav', 'Cache-Control': 'public, max-age=604800' } });
      }
      if (url.pathname === '/fixterms' && req.method === 'POST') {
        const body = await req.json();
        const text = String(body.text || '').slice(0, 60000);
        if (text.trim().length < 20) return json({ text, changed: 0, cached: 0 });
        const chunks = splitChunks(text, 2500);
        const out = [];
        let changed = 0, cached = 0;
        for (const c of chunks) {
          const key = 'ft:' + shortHash(c);
          let fixed = null;
          try { fixed = await env.COUNTER.get(key); } catch (e) { fixed = null; }
          if (fixed) { cached++; } else {
            fixed = await groqFix(env, c);
            if (fixed) { try { await env.COUNTER.put(key, fixed, { expirationTtl: 2592000 }); } catch (e) { /* ignore */ } }
          }
          const use = fixed || c;
          if (use !== c) changed++;
          out.push(use);
        }
        return json({ text: out.join('\n'), chunks: chunks.length, changed, cached });
      }
      if (url.pathname === '/group' && req.method === 'GET') {
        // مذاكرة جماعية: أسئلة كل المحاضرات المتشاركة في نفس الكلية والمادة.
        // مفيش تفريغ ولا تسجيل ولا أسماء — أسئلة + عدّاد إجابات مجمّع بس.
        const college = (url.searchParams.get('college') || '').trim().slice(0, 60);
        const subject = (url.searchParams.get('subject') || '').trim().slice(0, 60);
        if (!college || !subject) return json({ error: 'حدد الكلية والمادة.' }, 400);
        let items = [];
        try { const raw = await env.COUNTER.get('libidx:' + college + '|' + subject); items = raw ? JSON.parse(raw) : []; } catch (e) { items = []; }
        items = items.slice(0, 40);
        const out = [];
        for (const it of items) {
          let rec = null;
          try { const raw = await env.COUNTER.get('lib:' + college + '|' + subject + '|' + it.id); rec = raw ? JSON.parse(raw) : null; } catch (e) { rec = null; }
          const qs = (rec && rec.data && Array.isArray(rec.data.questions)) ? rec.data.questions : [];
          qs.slice(0, 8).forEach((q, i) => {
            const qq = String(q.q || '').trim();
            const opts = Array.isArray(q.options) ? q.options.slice(0, 4).map((o) => String(o).slice(0, 160)) : [];
            if (!qq || opts.length < 2) return;
            out.push({ qid: it.id + '-' + i, q: qq.slice(0, 400), options: opts, answer_index: Number(q.answer_index) || 0, why: String(q.why || '').slice(0, 400), lecture: String(it.title || '').slice(0, 120) });
          });
          if (out.length >= 40) break;
        }
        const stats = [];
        for (const q of out) {
          let c = null;
          try { const raw = await env.COUNTER.get('gq:' + q.qid); c = raw ? JSON.parse(raw) : null; } catch (e) { c = null; }
          stats.push({ ...q, n: (c && c.n) || 0, ok: (c && c.ok) || 0 });
        }
        return json({ questions: isolateArabic(stats), lectures: items.length });
      }
      if (url.pathname === '/group/answer' && req.method === 'POST') {
        const body = await req.json();
        const qid = String(body.qid || '').trim().slice(0, 80);
        const device = String(body.device || req.headers.get('x-device') || '').trim().slice(0, 40);
        if (!qid || !device) return json({ error: 'ناقص بيانات.' }, 400);
        const seenKey = 'ga:' + today() + ':' + qid + ':' + device;
        if (await readCount(env, seenKey)) return json({ ok: true, counted: false });
        await env.COUNTER.put(seenKey, '1', { expirationTtl: 172800 });
        let cur = { n: 0, ok: 0 };
        try { const raw = await env.COUNTER.get('gq:' + qid); cur = raw ? JSON.parse(raw) : cur; } catch (e) { cur = { n: 0, ok: 0 }; }
        cur.n = (cur.n || 0) + 1;
        if (body.ok) cur.ok = (cur.ok || 0) + 1;
        await env.COUNTER.put('gq:' + qid, JSON.stringify(cur));
        return json({ ok: true, counted: true, n: cur.n, correct: cur.ok });
      }
      if (url.pathname === '/hit' && req.method === 'POST') {
        const body = await req.json();
        const id = String(body.id || '').trim().slice(0, 60);
        const kind = body.kind === 'open' ? 'open' : 'view';
        const device = String(body.device || '').trim().slice(0, 40) || 'anon';
        if (!/^lec-[a-z0-9]{4,}$/i.test(id)) return json({ error: 'معرّف مش صح.' }, 400);
        const seenKey = 'seen:' + kind + ':' + id + ':' + device;
        const seen = await env.COUNTER.get(seenKey);
        if (seen) return json({ ok: true, counted: false });
        await env.COUNTER.put(seenKey, '1', { expirationTtl: 60 * 60 * 24 * 30 });
        const cKey = 'libcount:' + id;
        let c = { views: 0, opens: 0 };
        try { const raw = await env.COUNTER.get(cKey); if (raw) c = JSON.parse(raw); } catch (e) { /* ignore */ }
        if (kind === 'open') c.opens = (c.opens || 0) + 1;
        else c.views = (c.views || 0) + 1;
        await env.COUNTER.put(cKey, JSON.stringify(c));
        return json({ ok: true, counted: true, views: c.views || 0, opens: c.opens || 0 });
      }
      if (url.pathname === '/unshare' && req.method === 'POST') {
        const body = await req.json();
        const id = String(body.id || '').slice(0, 60);
        const college = String(body.college || '').trim().slice(0, 60);
        const subject = String(body.subject || '').trim().slice(0, 60);
        const secret = String(body.secret || '');
        if (!id || !college || !subject) return json({ error: 'ناقص بيانات.' }, 400);
        const key = 'lib:' + college + '|' + subject + '|' + id;
        const raw = await env.COUNTER.get(key);
        if (!raw) return json({ ok: true, gone: true });
        let obj = {};
        try { obj = JSON.parse(raw); } catch (e) { obj = {}; }
        if (obj.secret && obj.secret !== secret) return json({ error: 'المشاركة دي مش من الجهاز ده.' }, 403);
        await env.COUNTER.delete(key);
        await removeFromIndex(env, 'libidx:' + college + '|' + subject, id);
        await removeFromIndex(env, 'liball:' + college, id);
        await env.COUNTER.delete('libcount:' + id);
        return json({ ok: true });
      }
      if (url.pathname === '/answer' && req.method === 'POST') {
        const device = req.headers.get('x-device') || 'anon';
        const used = await readCount(env, `oa:${today()}:${device}`);
        if (used >= ORAL_PER_DAY) return json({ error: 'خلصت تسميع النهارده. جرّب تاني بكرة.' }, 429);
        const q = (url.searchParams.get('q') || '').slice(0, 400);
        const expected = (url.searchParams.get('expected') || '').slice(0, 400);
        const why = (url.searchParams.get('why') || '').slice(0, 600);
        const buf = await req.arrayBuffer();
        if (!buf.byteLength) return json({ error: 'مفيش صوت مرفوع.' }, 400);
        const type = req.headers.get('x-mime') || 'audio/webm';
        const fd = new FormData();
        fd.append('file', new Blob([buf], { type }), 'answer.' + (type.includes('mp4') ? 'm4a' : 'webm'));
        fd.append('model', STT_MODEL);
        fd.append('language', 'ar');
        fd.append('response_format', 'json');
        fd.append('temperature', '0');
        const st = await fetch(`${GROQ}/audio/transcriptions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.GROQ_KEY}` },
          body: fd,
        });
        if (!st.ok) return json({ error: 'مش سامع كويس. جرّب تسجل تاني.' }, 502);
        const stj = await st.json();
        const transcript = (stj.text || '').trim();
        if (transcript.length < 2) return json({ transcript: '', verdict: 'غلط', feedback: 'مسمعتش إجابة واضحة. جرّب تسجل تاني.' });
        const prompt = 'أنت بتصحح إجابة طالب جامعي مصري على سؤال في محاضرة.\n'
          + 'السؤال: ' + q + '\n'
          + 'الإجابة الصح: ' + expected + '\n'
          + (why ? 'سبب الإجابة: ' + why + '\n' : '')
          + 'اللي الطالب قاله (متفريغ من صوته): ' + transcript + '\n\n'
          + 'قواعد:\n- verdict واحدة من: "صح" أو "ناقص" أو "غلط".\n'
          + '- feedback بالمصري، سطرين بالكتير: لو صح أكد له، لو ناقص قول إيه اللي ناقص، لو غلط وضّح الصح إيه.\n'
          + '- متألفش حاجة مش في الإجابة الصح.\n- مفيش ماركداون.\n'
          + 'رد بـ JSON بس: {"verdict":"...","feedback":"..."}';
        const res = await fetch(`${GROQ}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.GROQ_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: LLM_MODEL,
            temperature: 0.2,
            max_tokens: 400,
            response_format: { type: 'json_object' },
            messages: [{ role: 'user', content: prompt }],
          }),
        });
        if (!res.ok) return json({ transcript, verdict: 'ناقص', feedback: 'سمعتك، بس مش قادر أصحح دلوقتي. جرّب تاني.' });
        const out = await res.json();
        const raw = (((out.choices || [])[0] || {}).message || {}).content || '';
        let g = null;
        try { g = JSON.parse(raw); } catch (e) {
          const m = raw.match(/\{[\s\S]*\}/);
          if (m) { try { g = JSON.parse(m[0]); } catch (e2) { /* ignore */ } }
        }
        if (!g) g = { verdict: 'ناقص', feedback: 'سمعت إجابتك، راجع الإجابة الصح وقولها تاني.' };
        await bump(env, `oa:${today()}:${device}`);
        return json({ transcript, verdict: String(g.verdict || 'ناقص').slice(0, 20), feedback: String(g.feedback || '').slice(0, 400) });
      }
      if (url.pathname === '/lecture') {
        const id = (url.searchParams.get('id') || '').slice(0, 60);
        const college = (url.searchParams.get('college') || '').slice(0, 60);
        let subject = (url.searchParams.get('subject') || '').slice(0, 60);
        if (!id || !college) return json({ error: 'ناقص بيانات.' }, 400);
        if (!subject) {
          try {
            const raw = await env.COUNTER.get('liball:' + college);
            const arr = raw ? JSON.parse(raw) : [];
            const hit = arr.find((it) => it && it.id === id);
            if (hit && hit.subject) subject = hit.subject;
          } catch (e) { /* ignore */ }
        }
        if (!subject) return json({ error: 'ناقص بيانات.' }, 400);
        const raw = await env.COUNTER.get('lib:' + college + '|' + subject + '|' + id);
        if (!raw) return json({ error: 'المحاضرة مش موجودة.' }, 404);
        const obj = JSON.parse(raw);
        return json({ title: obj.title, data: obj.data });
      }
      if (url.pathname === '/exam' && req.method === 'POST') {
        const body = await req.json();
        const text = String(body.text || '').slice(0, 26000);
        if (text.length < 100) return json({ error: 'النص اللي في الملف قصير أوي. ارفع امتحان أوضح.' }, 400);
        const prompt = 'أنت بتحلل امتحان قديم لطالب جامعي مصري عشان تعرف المتوقع في الامتحان الجاي.\n'
          + 'النص اللي تحت هو امتحان سنة فاتت (ممكن يكون أكتر من سنة).\n\n'
          + 'المطلوب:\n'
          + '1) repeated: الأسئلة أو الصيغ اللي بتتكرر، كل واحدة بشكل سؤال قصير، ورقم times = كام مرة اتكررت (لو مرة واحدة سيبه 1).\n'
          + '2) topics: المواضيع اللي بتيجي كل سنة، كل واحدة topic + why (ليه متوقعة).\n'
          + '3) mock: امتحان تجريبي 8 أسئلة اختيار من متعدد على نفس نمط الأسئلة، كل سؤال q + options (4) + answer_index + why.\n\n'
          + 'قواعد: بالعامية المصرية في الشرح، والمصطلح العلمي الإنجليزي يفضل إنجليزي. متألفش معلومات مش في النص. مفيش ماركداون.\n'
          + 'رد بـ JSON بس بالشكل: {"repeated":[{"q":"...","times":2}],"topics":[{"topic":"...","why":"..."}],"mock":[{"q":"...","options":["..","..","..",".."],"answer_index":0,"why":"..."}]}';
        const callModel = async (jsonMode) => {
          const payload = {
            model: LLM_MODEL,
            temperature: 0.2,
            max_tokens: 4000,
            messages: [
              { role: 'system', content: prompt },
              { role: 'user', content: text },
            ],
          };
          if (jsonMode) payload.response_format = { type: 'json_object' };
          return fetch(`${GROQ}/chat/completions`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${env.GROQ_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
        };
        let res = await callModel(true);
        if (!res.ok) res = await callModel(false);
        if (!res.ok) {
          const t = await res.text();
          return json({ error: 'التحليل وقع (' + res.status + '). جرّب تاني.', detail: t.slice(0, 200) }, res.status === 429 ? 429 : 502);
        }
        const out = await res.json();
        const raw = (((out.choices || [])[0] || {}).message || {}).content || '';
        let data = null;
        try { data = JSON.parse(raw); } catch (e) {
          const m = raw.match(/\{[\s\S]*\}/);
          if (m) { try { data = JSON.parse(m[0]); } catch (e2) { /* ignore */ } }
        }
        if (!data) {
          const qid = await enqueueReq(env, 'analyze', { transcript: text.slice(0, 120000) }, 'bad_model_output', body.device || req.headers.get('x-device'));
          if (qid) return queuedReply(qid);
          return json({ error: 'التحليل رجع رد مش مفهوم. جرّب تاني.' }, 502);
        }
        return json({
          repeated: Array.isArray(data.repeated) ? data.repeated.slice(0, 20) : [],
          topics: Array.isArray(data.topics) ? data.topics.slice(0, 20) : [],
          mock: Array.isArray(data.mock) ? data.mock.slice(0, 15) : [],
        });
      }
      if (url.pathname === '/gh-upload' && req.method === 'POST') {
        // بيرفع فيديو لميديا GitHub release من غير ما التوكين يعدي على المتصفح.
        if (!env.GITHUB_TOKEN) return json({ error: 'مفيش توكين جيت هاب على السيرفر.' }, 503);
        const name = url.searchParams.get('name') || 'video.mp4';
        const tag = url.searchParams.get('tag') || ('asset-' + Date.now());
        const H = { Authorization: 'token ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'doctory-worker' };
        const rel = await fetch('https://api.github.com/repos/eldoctara-lab/pyramid-nights-releases/releases', {
          method: 'POST',
          headers: { ...H, 'Content-Type': 'application/json' },
          body: JSON.stringify({ tag_name: tag, name: tag, body: 'Doctory render' }),
        });
        const relJson = await rel.json();
        if (!rel.ok) return json({ error: 'الـrelease وقع.', detail: relJson.message }, 502);
        const upUrl = relJson.upload_url.split('{')[0] + '?name=' + encodeURIComponent(name);
        const up = await fetch(upUrl, { method: 'POST', headers: { ...H, 'Content-Type': 'video/mp4' }, body: req.body });
        const upJson = await up.json();
        if (!up.ok) return json({ error: 'الرفع وقع.', detail: upJson.message }, 502);
        return json({ url: upJson.browser_download_url, size: upJson.size });
      }
      if (url.pathname === '/script' && req.method === 'POST') {
        // سكريبت شرح لكل سلايد: مصري مبسط، ٦٠-٩٠ ثانية، مثال + إعادة + وصلة للسلايد اللي بعده.
        const body = await req.json();
        const title = String(body.title || '').slice(0, 300);
        const text = String(body.text || '').slice(0, 6000);
        const prev = String(body.prev || '').slice(0, 200);
        const next = String(body.next || '').slice(0, 200);
        const total = Math.max(1, Math.min(60, Number(body.total) || 1));
        const idx = Math.max(1, Math.min(total, Number(body.index) || 1));
        if (text.trim().length < 10 && title.trim().length < 3) {
          return json({ error: 'السلايد مفيهاش كلام كفاية.' }, 400);
        }
        const cacheKey = 'scr2:' + shortHash(title + '|' + text + '|' + prev + '|' + next + '|' + idx);
        if (env.COUNTER) {
          const hit = await env.COUNTER.get(cacheKey);
          if (hit) { try { return json(JSON.parse(hit)); } catch (e) { /* ignore */ } }
        }
        const userMsg = [
          'السلايد رقم ' + idx + ' من ' + total + '.',
          title ? 'عنوانها: ' + title : '',
          prev ? 'السلايد اللي قبلها: ' + prev : '',
          next ? 'السلايد اللي بعدها: ' + next : '',
          'نص السلايد:',
          text || '(السلايد عنوانها بس)',
        ].filter(Boolean).join('\n');
        let res = null;
        let lastStatus = 0;
        for (let attempt = 0; attempt < 5; attempt++) {
          const pick = await pickGroqKey(env);
          if (!pick) return json({ error: 'مفيش مفتاح شغال دلوقتي.' }, 503);
          res = await fetch(`${GROQ}/chat/completions`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${pick.key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: LLM_MODEL,
              temperature: 0.5,
              max_tokens: 2000,
              messages: [
                { role: 'system', content: SCRIPT_PROMPT },
                { role: 'user', content: userMsg },
              ],
            }),
          });
          if (res.ok) break;
          lastStatus = res.status;
          if (res.status !== 429 && res.status < 500) break;
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
        if (!res || !res.ok) {
          const t = res ? await res.text() : '';
          return json({ error: 'السكريبت وقع (' + lastStatus + '). جرّب تاني.', detail: t.slice(0, 200) }, lastStatus === 429 ? 429 : 502);
        }
        const out = await res.json();
        const raw = (((out.choices || [])[0] || {}).message || {}).content || '';
        const capM = raw.split('<<<CAP>>>')[1] || '';
        const caption = String(capM.split('<<<SEG')[0] || '').replace(/<<<[^>]*>>>/g, '').trim().slice(0, 120);
        const segments = [];
        const re = /<<<SEG\s+(en|ar)\s+(read|explain|example|repeat|summary)>>>/g;
        const marks = [];
        let m;
        while ((m = re.exec(raw)) !== null) marks.push({ lang: m[1], kind: m[2], at: m.index, end: re.lastIndex });
        for (let i = 0; i < marks.length; i++) {
          const stop = i + 1 < marks.length ? marks[i + 1].at : raw.length;
          const txt = String(raw.slice(marks[i].end, stop)).replace(/<<<[^>]*>>>/g, '').replace(/\s+/g, ' ').trim();
          if (txt) segments.push({ lang: marks[i].lang, kind: marks[i].kind, text: txt });
        }
        const say = segments.filter((s) => s.lang === 'ar').map((s) => s.text).join(' ');
        const chars = segments.reduce((n, s) => n + s.text.length, 0);
        if (!segments.length || say.length < 60) return json({ error: 'السكريبت قصير أوي. جرّب تاني.' }, 502);
        const payload = { index: idx, title, segments, say, caption, chars };
        if (env.COUNTER) { try { await env.COUNTER.put(cacheKey, JSON.stringify(payload), { expirationTtl: 2592000 }); } catch (e) { /* ignore */ } }
        return json(payload);
      }
      if (url.pathname === '/analyze' && req.method === 'POST') {
        const body = await req.json();
        const text = String(body.transcript || '').slice(0, 120000);
        if (text.length < 20) return json({ error: 'النص قصير جدًا للتحليل.' }, 400);
        const textKey = 'an:' + (await sha256Hex(text));
        const cachedAnalysis = await cacheGetText(env, textKey);
        if (cachedAnalysis) {
          try { return json({ data: JSON.parse(cachedAnalysis), cached: true }); } catch (e) { /* ignore */ }
        }
        const res = await fetch(`${GROQ}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.GROQ_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: LLM_MODEL,
            temperature: 0.2,
            max_tokens: 6000,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: PROMPT },
              { role: 'user', content: text },
            ],
          }),
        });
        if (!res.ok) {
          const t = await res.text();
          const qid = await enqueueReq(env, 'analyze', { transcript: text.slice(0, 120000) }, 'groq_' + res.status, body.device || req.headers.get('x-device'));
          if (qid) return queuedReply(qid, { detail: '' });
          return json({ error: 'التحليل وقع (' + res.status + '). جرّب تاني.', detail: t.slice(0, 300) }, res.status === 429 ? 429 : 502);
        }
        const out = await res.json();
        const raw = (((out.choices || [])[0] || {}).message || {}).content || '';
        let data = null;
        try { data = JSON.parse(raw); } catch (e) {
          const m = raw.match(/\{[\s\S]*\}/);
          if (m) { try { data = JSON.parse(m[0]); } catch (e2) { /* ignore */ } }
        }
        if (!data) return json({ error: 'التحليل رجع رد مش مفهوم. جرّب تاني.' }, 502);
        // بنضمن إن الشكل ثابت: summary + key_points + flashcards + questions دايمًا موجودين.
        const asStr = (v) => (typeof v === 'string' ? v.trim() : '');
        const asArr = (v) => (Array.isArray(v) ? v : []);
        const keyPoints = asArr(data.key_points || data.keyPoints || data.points);
        const flashcards = asArr(data.flashcards || data.cards);
        const questions = asArr(data.questions || data.quiz);
        let summary = asStr(data.summary) || asStr(data['الملخص']) || asStr(data.overview) || asStr(data.text);
        if (!summary && !keyPoints.length && !flashcards.length && !questions.length) {
          return json({ error: 'الصوت مش واضح كفاية والتحليل مرجعش حاجة مفهومة. جرّب تسجيل أوضح.' }, 502);
        }
        if (!summary) summary = asStr(data.title) || 'المحاضرة اتفرغت، بس الملخص طلع مختصر. بص على النقط والكروت.';
        const blocks = asArr(data.summary_blocks || data.summaryBlocks)
          .map((b) => ({ en: asStr(b && b.en), ar: asStr(b && b.ar) }))
          .filter((b) => b.en || b.ar)
          .slice(0, 12);
        const result = {
          title: asStr(data.title),
          summary: isolateArabic(summary),
          summary_blocks: isolateArabic(blocks),
          key_points: isolateArabic(keyPoints),
          flashcards: isolateArabic(flashcards),
          questions: isolateArabic(questions),
          transcript: asStr(data.transcript),
        };
        cachePutText(env, textKey, JSON.stringify(result), CACHE_TTL);
        return json({ data: result });
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: 'حصل خطأ في السيرفر.' }, 500);
    }
  },
};
