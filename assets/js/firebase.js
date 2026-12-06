import { initializeApp } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js";
    import { getAnalytics } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-analytics.js";
    import { getDatabase, ref, set, get, child, remove, update, push, onValue, serverTimestamp, runTransaction } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-database.js";
    import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, updateProfile } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";

    const firebaseConfig = {
        apiKey: "AIzaSyAdyumqIGFQNJYnlhEUGe_b7NMSdBQNsMA",
        authDomain: "rms-quiz-system-dbserver.firebaseapp.com",
        databaseURL: "https://rms-quiz-system-dbserver-default-rtdb.asia-southeast1.firebasedatabase.app",
        projectId: "rms-quiz-system-dbserver",
        storageBucket: "rms-quiz-system-dbserver.firebasestorage.app",
        messagingSenderId: "769519554299",
        appId: "1:769519554299:web:fcb6e641fb77dacffc2a5e",
        measurementId: "G-939JE1X57X"
    };

    const app = initializeApp(firebaseConfig);
    let analytics = null;
    try { analytics = getAnalytics(app); } catch (analyticsError) { console.warn('Analytics 初始化略過：', analyticsError); }
    const db = getDatabase(app);
    const auth = getAuth(app);
    const AUTH_SUFFIX = '@rms.com';
    const normalizeRmsEmail = value => {
        const input = String(value || '').trim().toLowerCase();
        return input.includes('@') ? input : `${input}${AUTH_SUFFIX}`;
    };
    // 專用新郵件路徑：所有 UID／寄件 email 均取自 Firebase Auth，不接受 UI 傳入的寄件身份。
    const linkedMailBase = 'rmsweb/linkedMail/mailboxes';
    function requireRmsMailUser() {
        const user = auth.currentUser;
        if (!user?.uid || !/^[^@]+@rms\.com$/i.test(user.email || '')) throw new Error('請先使用 ARN 帳號登入。');
        return user;
    }
    async function currentMailLink(user = requireRmsMailUser()) {
        const snap = await get(ref(db, `rmsweb/mailLinks/byUid/${user.uid}`));
        return snap.exists() ? snap.val() : null;
    }
    window.fbRmsMailLinkState = async function() {
        const user = requireRmsMailUser();
        return await currentMailLink(user);
    };
    window.fbRmsMailCreateChallenge = async function() {
        const user = requireRmsMailUser();
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        const code = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
        await update(ref(db), {
            [`rmsweb/mailLinks/challenges/${code}`]: { arnUid: user.uid, createdAt: serverTimestamp() },
            [`rmsweb/limits/${user.uid}/pair`]: serverTimestamp()
        });
        return { code, token: `${user.uid}:${code}`, expiresAt: Date.now() + 240000 };
    };
    window.fbRmsMailCancelChallenge = async function(code) {
        const user = requireRmsMailUser();
        if (!/^[a-f0-9]{64}$/i.test(String(code || ''))) return false;
        await remove(ref(db, `rmsweb/mailLinks/challenges/${code}`));
        return true;
    };
    window.fbRmsMailUnlink = async function() {
        const user = requireRmsMailUser(), link = await currentMailLink(user);
        if (!link?.peerUid) return false;
        await update(ref(db), {
            [`rmsweb/mailLinks/byUid/${user.uid}`]: null,
            [`rmsweb/mailLinks/byUid/${link.peerUid}`]: null
        });
        return true;
    };
    window.fbRmsMailSend = async function({ toUser, subject, body }) {
        const user = requireRmsMailUser();
        const name = String(toUser || '').trim().toLowerCase();
        if (!/^[a-z0-9_]{3,20}$/.test(name)) throw new Error('收件人帳號名稱格式不正確。');
        const [arnTarget, siteTarget] = await Promise.all([
            get(ref(db, `rmsweb/arnUsernames/${name}`)),
            get(ref(db, `rmsweb/usernames/${name}`))
        ]);
        if (arnTarget.exists() && siteTarget.exists() && arnTarget.val() !== siteTarget.val()) throw new Error('此帳號名稱在 ARN 與官網各有不同帳號，為避免寄錯，目前無法只用名稱寄送。請對方提供未重複的帳號名稱。');
        const target = arnTarget.exists() ? arnTarget : siteTarget;
        if (!target.exists()) throw new Error('找不到此帳號；對方需先在 ARN 或官網登入一次以加入新信索引。');
        const toUid = target.val();
        const id = push(ref(db, `${linkedMailBase}/${user.uid}`)).key;
        const common = {
            fromUid: user.uid, fromEmail: user.email, toUid, toUser: name,
            subject: String(subject || '').trim().slice(0, 80), body: String(body || '').trim().slice(0, 5000),
            at: serverTimestamp(), deleted: false
        };
        if (!common.subject || !common.body) throw new Error('請輸入主旨和郵件內容。');
        await update(ref(db), {
            [`${linkedMailBase}/${user.uid}/${id}`]: { ...common, box: 'out', read: true },
            [`${linkedMailBase}/${toUid}/${id}`]: { ...common, box: 'in', read: false },
            [`rmsweb/limits/${user.uid}/mail`]: serverTimestamp()
        });
        return id;
    };
    window.fbRmsMailList = async function() {
        const user = requireRmsMailUser(), link = await currentMailLink(user).catch(() => null);
        const owners = [...new Set([user.uid, link?.peerUid].filter(Boolean))];
        const snapshots = await Promise.all(owners.map(async mailboxUid => {
            const snap = await get(ref(db, `${linkedMailBase}/${mailboxUid}`));
            return [mailboxUid, snap.exists() ? snap.val() : {}];
        }));
        return snapshots.flatMap(([mailboxUid, rows]) => Object.entries(rows || {}).map(([id, m]) => ({
            id: `shared:${id}`, mailId: id, mailboxUid, shared: true, box: m.box, from: m.fromUid,
            fromUid: m.fromUid, fromUser: String(m.fromEmail || '').split('@')[0],
            fromName: String(m.fromEmail || '').split('@')[0], to: m.toUid, toUid: m.toUid,
            toUser: m.toUser, subject: m.subject, body: m.body, at: m.at,
            read: m.read, deleted: m.deleted, kind: 'user'
        })));
    };
    async function requireOwnLinkedMailbox(mailboxUid) {
        const user = requireRmsMailUser(), link = await currentMailLink(user).catch(() => null);
        if (mailboxUid !== user.uid && mailboxUid !== link?.peerUid) throw new Error('沒有權限執行此郵件操作。');
        return user;
    }
    window.fbRmsMailSetRead = async function(mailboxUid, id) {
        await requireOwnLinkedMailbox(mailboxUid);
        return update(ref(db, `${linkedMailBase}/${mailboxUid}/${id}`), { read: true });
    };
    window.fbRmsMailDelete = async function(mailboxUid, id) {
        await requireOwnLinkedMailbox(mailboxUid);
        return update(ref(db, `${linkedMailBase}/${mailboxUid}/${id}`), { deleted: true });
    };
    window.fbRmsMailSubscribe = function(callback) {
        const user = requireRmsMailUser();
        let offPeer = null;
        const offBox = onValue(ref(db, `${linkedMailBase}/${user.uid}`), callback);
        const offLink = onValue(ref(db, `rmsweb/mailLinks/byUid/${user.uid}`), snap => {
            offPeer?.(); offPeer = null;
            const peer = snap.val()?.peerUid;
            if (peer) offPeer = onValue(ref(db, `${linkedMailBase}/${peer}`), callback);
            callback();
        });
        return () => { offBox(); offPeer?.(); offLink(); };
    };
    const POINTS_PENDING_REQUESTS_KEY = 'arn_points_pending_requests_v1';
    function preparePointsRequest(action, payload, uid) {
        if (!['buy', 'transfer'].includes(action)) return null;
        const signature = JSON.stringify([uid, action, payload]);
        let cache = {};
        try { cache = JSON.parse(localStorage.getItem(POINTS_PENDING_REQUESTS_KEY) || '{}'); } catch (error) {}
        const id = cache[signature] || `arn_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
        cache[signature] = id;
        const keys = Object.keys(cache);
        if (keys.length > 100) keys.slice(0, keys.length - 100).forEach(key => delete cache[key]);
        try { localStorage.setItem(POINTS_PENDING_REQUESTS_KEY, JSON.stringify(cache)); } catch (error) {}
        return { signature, id, payload: { ...payload, requestId: id } };
    }
    function clearPointsRequest(request) {
        if (!request) return;
        try {
            const cache = JSON.parse(localStorage.getItem(POINTS_PENDING_REQUESTS_KEY) || '{}');
            if (cache[request.signature] === request.id) delete cache[request.signature];
            localStorage.setItem(POINTS_PENDING_REQUESTS_KEY, JSON.stringify(cache));
        } catch (error) {}
    }
    window.rmsAuthCurrentUser = () => auth.currentUser;
    window.rmsAuthSignIn = async (value, password) => {
        const result = await signInWithEmailAndPassword(auth, normalizeRmsEmail(value), password);
        return result.user;
    };
    window.rmsAuthRegister = async (value, password, displayName = '') => {
        const result = await createUserWithEmailAndPassword(auth, normalizeRmsEmail(value), password);
        if (displayName) await updateProfile(result.user, { displayName });
        return result.user;
    };
    window.rmsAuthUpsertProfile = async function(user) {
        if (!user?.uid || !user.email || !/@rms\.com$/i.test(user.email)) return;
        const username = user.email.replace(/@rms\.com$/i, '').toLowerCase();
        if (!/^[a-z0-9_]{3,20}$/.test(username)) throw new Error('ARN 帳號名稱格式不正確，無法加入新信收件索引。');
        // ARN 名稱索引獨立於官網 usernames/users，避免同名帳號互相覆寫或合併。
        await set(ref(db, `rmsweb/arnUsernames/${username}`), user.uid);
    };
    window.rmsAuthSignOut = () => auth.signOut();
    onAuthStateChanged(auth, () => window.rmsAuthNotify?.());
    // 不在 HTML 保存任何 AI Secret；全域 Key 應放在 Cloud Functions Secret Manager。
    window.EMBEDDED_GEMINI_API_KEY = '';
    window.EMBEDDED_GEMINI_MODEL = 'gemini-2.5-flash';
    const AI_PROXY_URL = 'https://asia-southeast1-rms-quiz-system-dbserver.cloudfunctions.net/aiProxy';

    async function callGemini(prompt, imageData) {
        const cfg = getEffectiveApiConfig();
        if (!cfg.enabled || !cfg.apiKey) {
            throw new Error('尚未設定可用的 API。請先設定本地 API，或由管理員啟用全域 API。');
        }
        let url, body, headers = { 'Content-Type': 'application/json' };
        if (cfg.provider === 'gemini') {
            const parts = [{ text: prompt }];
            if (imageData) parts.push({ inline_data: { mime_type: 'image/png', data: imageData.split(',')[1] } });
            url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model || 'gemini-flash-latest')}:generateContent`;
            headers['X-goog-api-key'] = cfg.apiKey;
            body = { contents: [{ parts }], generationConfig: { responseMimeType: 'application/json', temperature: 0.1 } };
        } else {
            url = cfg.endpoint || 'https://api.openai.com/v1/chat/completions';
            headers.Authorization = `Bearer ${cfg.apiKey}`;
            const content = [{ type: 'text', text: prompt }];
            if (imageData) content.push({ type: 'image_url', image_url: { url: imageData } });
            body = { model: cfg.model || 'gpt-4o-mini', messages: [{ role: 'user', content }], temperature: 0.1, response_format: { type: 'json_object' } };
        }
        const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
        const responseBody = await response.json();
        if (!response.ok) throw new Error(responseBody?.error?.message || `AI API 錯誤（HTTP ${response.status}）`);
        const text = (cfg.provider === 'gemini' ? responseBody?.candidates?.[0]?.content?.parts?.[0]?.text : responseBody?.choices?.[0]?.message?.content)?.replace(/^```json\s*/i, '').replace(/\s*```$/i, '').trim();
        if (!text) throw new Error('AI 沒有回傳有效內容');
        return JSON.parse(text);
    }

    window.testLocalApiConfig = async function(cfg) {
        if (!cfg || !cfg.apiKey) throw new Error('API Key 不得為空');
        const testPrompt = '只回傳 JSON：{"ok":true,"message":"API connection test passed"}';
        let url, headers = { 'Content-Type': 'application/json' }, body;
        if (cfg.provider === 'gemini') {
            url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model || 'gemini-flash-latest')}:generateContent`;
            headers['X-goog-api-key'] = cfg.apiKey;
            body = { contents: [{ parts: [{ text: testPrompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0 } };
        } else {
            url = cfg.endpoint || 'https://api.openai.com/v1/chat/completions';
            headers.Authorization = `Bearer ${cfg.apiKey}`;
            body = { model: cfg.model || 'gpt-4o-mini', messages: [{ role: 'user', content: testPrompt }], temperature: 0, response_format: { type: 'json_object' } };
        }
        const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
        const responseBody = await response.json();
        if (!response.ok) throw new Error(responseBody?.error?.message || `API 回應錯誤（HTTP ${response.status}）`);
        const content = cfg.provider === 'gemini' ? responseBody?.candidates?.[0]?.content?.parts?.[0]?.text : responseBody?.choices?.[0]?.message?.content;
        if (!content) throw new Error('API 沒有回傳有效內容');
        JSON.parse(String(content).replace(/^```json\s*/i, '').replace(/\s*```$/i, '').trim());
        return true;
    };

    window.gradeHandwritingWithFirebaseAI = async function(payload) {
        const prompt = `你是嚴謹的數學老師，請批改學生的手寫計算題。
題目：${payload.question}
標準答案：${payload.standardAnswer || '未提供'}
配分：${payload.maxScore}
評分規則：${payload.rubric}
請辨識手寫計算過程與最後答案，依正確性及步驟給分。只回傳 JSON，不要 Markdown，格式：{"recognizedAnswer":"","isCorrect":false,"score":0,"maxScore":${payload.maxScore},"feedback":""}`;
        const parsed = await callGemini(prompt, payload.imageData);
        parsed.maxScore = Number(payload.maxScore) || parsed.maxScore || 10;
        parsed.score = Math.max(0, Math.min(parsed.maxScore, Number(parsed.score) || 0));
        const email = localStorage.getItem('rms_device_registered') || 'anonymous';
        const key = `${Date.now()}_${email.replace(/[^a-zA-Z0-9]/g, '_')}`;
        if (window.fbSetData) {
            window.fbSetData(`handwritingGrades/${key}`, { ...parsed, question: payload.question, quizCode: document.getElementById('quiz-code').value.trim(), timestamp: new Date().toISOString() });
        }
        return parsed;
    };

    window.gradeShortAnswerWithGemini = async function(payload) {
        const prompt = `你是嚴謹的老師，請批改簡答題。題目：${payload.question}\n學生答案：${payload.studentAnswer}\n參考答案：${payload.standardAnswer || '未提供'}\n評分規則：${payload.rubric || '依內容正確性與關鍵概念給分'}\n配分：${payload.maxScore}\n只回傳 JSON：{"recognizedAnswer":"","isCorrect":false,"score":0,"maxScore":${payload.maxScore},"feedback":""}`;
        const parsed = await callGemini(prompt);
        parsed.maxScore = Number(payload.maxScore) || parsed.maxScore || 10;
        parsed.score = Math.max(0, Math.min(parsed.maxScore, Number(parsed.score) || 0));
        return parsed;
    };

    window.fbSetData = function(path, value) {
        set(ref(db, 'system_data/' + path), value).catch(err => {
            console.error("Firebase 寫入失敗: ", err);
        });
    };

    function toFirebaseChildKey(value) {
        return encodeURIComponent(String(value || '').trim().toLowerCase()).replace(/\./g, '%2E');
    }
    window.fbSaveQuizReviewSession = async function(email, session) {
        const userKey = toFirebaseChildKey(email);
        if (!userKey || !session || !session.code) throw new Error('複習進度資料不完整。');
        await set(ref(db, `system_data/quizReviewSessions/${userKey}`), session);
        return true;
    };
    window.fbClearQuizReviewSession = async function(email) {
        const userKey = toFirebaseChildKey(email);
        if (!userKey) throw new Error('缺少使用者帳號，無法清除複習進度。');
        await remove(ref(db, `system_data/quizReviewSessions/${userKey}`));
        return true;
    };

    window.fbClaimQuizReview = async function(email, quizCode, date) {
        const userKey = toFirebaseChildKey(email);
        const normalizedQuizCode = String(quizCode || '').trim();
        if (!userKey || !normalizedQuizCode || !date) throw new Error('缺少帳號、題庫或日期資料。');
        // 每位使用者每日只有一筆交易，確保跨裝置檢視不同題庫也共用同一額度。
        const reviewRef = ref(db, `system_data/quizReviewUsage/${userKey}`);
        const result = await runTransaction(reviewRef, current => {
            if (current && current.date === date) return;
            return { date, quizCode: normalizedQuizCode, viewedAt: new Date().toISOString() };
        }, { applyLocally: false });
        return { allowed: result.committed, usage: result.snapshot.val() || null };
    };

    window.fbPointsBankAction = async function(action, payload = {}) {
        if (!auth.currentUser) throw new Error('請先登入後再操作積分銀行。');
        const core = window.PointsBankCore;
        if (!core?.cleanPointsBank || !core?.doPointsAction) throw new Error('積分銀行交易核心尚未載入，請重新整理頁面。');
        const authUser = auth.currentUser;
        const actorEmail = String(authUser.email || '').trim();
        const actorRole = actorEmail.toLowerCase() === 'admin@rms.com' ? 'admin' : 'user';
        const pendingRequest = preparePointsRequest(action, payload, authUser.uid);
        const safePayload = { ...(pendingRequest?.payload || payload) };
        safePayload.email = actorEmail;
        safePayload.actorRole = actorRole;
        safePayload.actorEmail = actorRole === 'admin' ? actorEmail : '';
        delete safePayload.treasuryEmail;
        let outcome = { ok: false, reason: 'transaction_not_committed' };
        const now = Date.now();
        const transaction = await runTransaction(ref(db, 'system_data/pointsBank'), current => {
            const bank = core.cleanPointsBank(current);
            const before = JSON.stringify(bank);
            outcome = core.doPointsAction(bank, action, safePayload, now);
            const stateChanged = JSON.stringify(bank) !== before;
            if (!outcome.ok && !stateChanged) return;
            if (!outcome.changed && !stateChanged) return;
            return bank;
        }, { applyLocally: false });
        const state = core.cleanPointsBank(transaction.snapshot.val());
        if (outcome.ok && (outcome.changed || outcome.replayed)) clearPointsRequest(pendingRequest);
        return { ...outcome, committed: transaction.committed, state };
    };

    const dbRef = ref(db);
    get(child(dbRef, 'system_data')).then(async (snapshot) => {
        if (snapshot.exists()) {
            const data = snapshot.val();
            if (data && typeof data === 'object') delete data.pointsBank;
            window.initFirebaseData(data);
            if (window.__rmsFeatureData) window.__rmsFeatureData(data || {});
            window.rmsAuthNotify?.();
        } else {
            const initialData = {
                users: [],
                verifyCode: '981103970120',
                deviceLogoutCode: '000000',
                publicQuizzes: {},
                quizLimits: {},
                quizCodes: {},
                userQuizLimits: {},
                quizUsage: {},
                quizReviewUsage: {},
                quizReviewSessions: {},
                handwritingGrades: {},
                globalApiConfig: { enabled: false, provider: 'gemini', apiKey: '', model: 'gemini-flash-latest', endpoint: '' },
                testHistory: [],
                feedback: [],
                messageBoard: [],
                rmsMail: [],
                contests: [],
                timeGate: { enabled:false, start:'', end:'', message:'' },
                titlesCatalog: [],
                boardSettings: { enabled: true, maxLength: 1000, notice: '', bannedWords: ['髒話', '幹你娘', '操你媽', '廢物'] },
                externalLinks: [],
                adminAudit: []
            };
            set(ref(db, 'system_data'), initialData).catch(error => console.warn('Firebase 初始資料建立略過：', error));
            window.initFirebaseData(initialData);
            if (window.__rmsFeatureData) window.__rmsFeatureData(initialData || {});
            window.rmsAuthNotify?.();
        }
    }).catch((error) => {
        console.error("Firebase 讀取失敗，降級使用空資料: ", error);
        window.initFirebaseData(null);
        if (window.__rmsFeatureData) window.__rmsFeatureData({});
    });
