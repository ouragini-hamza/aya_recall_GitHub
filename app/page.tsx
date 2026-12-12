"use client";

import { useEffect, useMemo, useState } from "react";
import {
  countErrors,
  countResumed,
  calculateAccuracy,
  createTrainingState,
  finalizeTimedOutError,
  markWordResumed,
  onWordDone,
  setWordCurrent,
  swapPosition,
  type ErrorKind,
  type PlaceholderStyle,
  type Position,
  type Strictness,
  type TrainingState
} from "@/lib/training";

type Settings = {
  surah: string;
  fromVerse: number;
  toVerse: number;
  versesPerSession: number;
  sessions: number;
  strictness: Strictness;
  muted: boolean;
  placeholderStyle: PlaceholderStyle;
  swapPolicy: "archive" | "cancel";
  strictTest: boolean;
  showText: boolean;
  rememberPositionDecision: boolean;
};

const DEMO_WORDS = 12;

const errorLabels: Record<ErrorKind, string> = {
  substitution: "استبدال",
  deletion: "حذف",
  insertion: "إدراج"
};

const statusLabels = {
  hidden: "مخفية",
  current: "الكلمة الحالية",
  correct: "صحيحة",
  "red-placeholder": "تنبيه يحتاج مراجعة",
  "red-text": "خطأ مؤكد",
  "brown-resume": "استئناف",
  uncertain: "غير مؤكدة"
};

function makePosition(surah: string, fromVerse: number, toVerse: number): Position {
  return { id: `${surah}:${fromVerse}-${toVerse}`, surah, fromVerse, toVerse };
}

function wordClass(status: string, style: PlaceholderStyle): string {
  const base = `word-card status-${status}`;
  if (status === "hidden" || status === "red-placeholder") return `${base} placeholder-${style}`;
  return base;
}

export default function Home() {
  const [settings, setSettings] = useState<Settings>({
    surah: "",
    fromVerse: 1,
    toVerse: 5,
    versesPerSession: 3,
    sessions: 1,
    strictness: "normal",
    muted: false,
    placeholderStyle: "line",
    swapPolicy: "archive",
    strictTest: false,
    showText: false,
    rememberPositionDecision: false
  });
  const [session, setSession] = useState<TrainingState | null>(null);
  const [completed, setCompleted] = useState(false);
  const [currentWord, setCurrentWord] = useState(0);
  const [tipWord, setTipWord] = useState<number | null>(null);
  const [swapMessage, setSwapMessage] = useState("");

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSession((current) => {
        if (!current) return current;
        let next = current;
        current.words.forEach((_, index) => {
          next = finalizeTimedOutError(next, index, Date.now());
        });
        return next;
      });
    }, 300);
    return () => window.clearInterval(timer);
  }, []);

  const verseCount = Math.max(0, settings.toVerse - settings.fromVerse + 1);
  const candidates = useMemo(() => {
    if (!settings.surah.trim()) return [];
    const positions: Position[] = [];
    for (let offset = 0; offset < verseCount; offset += settings.versesPerSession) {
      const start = settings.fromVerse + offset;
      const end = Math.min(settings.toVerse, start + settings.versesPerSession - 1);
      positions.push(makePosition(settings.surah.trim(), start, end));
    }
    return positions;
  }, [settings.fromVerse, settings.surah, settings.toVerse, settings.versesPerSession, verseCount]);

  function update<K extends keyof Settings>(key: K, value: Settings[K]) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  function startSession() {
    if (!settings.surah.trim() || settings.toVerse < settings.fromVerse) return;
    const position = candidates[0] ?? makePosition(settings.surah.trim(), settings.fromVerse, settings.toVerse);
    setSession(setWordCurrent(createTrainingState(DEMO_WORDS, position, {
      muted: settings.muted,
      strictTest: settings.strictTest,
      rememberPositionDecision: settings.rememberPositionDecision
    }), 0));
    setCurrentWord(0);
    setCompleted(false);
    setTipWord(null);
    setSwapMessage("");
  }

  function completeDemoWord(kind: "correct" | "error") {
    if (!session) return;
    const wordIndex = Math.min(currentWord, session.words.length - 1);
    const judgment =
      kind === "correct"
        ? { kind: "correct" as const }
        : { kind: "error" as const, error: "substitution" as const, spoken: "محاكاة" };
    const result = onWordDone(session, wordIndex, judgment);
    setSession(result.state);
    if (currentWord + 1 < session.words.length) {
      const next = currentWord + 1;
      setCurrentWord(next);
      setSession((state) => (state ? setWordCurrent(state, next) : state));
    } else {
      setCompleted(true);
    }
  }

  function swapToNextPosition() {
    if (!session) return;
    const nextPosition = candidates.find(
      (position) => !session.visitedPositions.includes(position.id) && position.id !== session.currentPosition.id
    );
    if (!nextPosition) {
      setSwapMessage("لا يوجد موضع آخر غير مكرر داخل النطاق الذي اخترته.");
      return;
    }
    const hasErrors = countErrors(session) > 0;
    if (hasErrors && settings.swapPolicy === "archive" && !session.rememberPositionDecision) {
      const approved = window.confirm("سيُؤرشف الخطأ في التقرير النهائي قبل تبديل الموضع. هل تريد المتابعة؟");
      if (!approved) return;
    }
    const result = swapPosition(session, nextPosition, DEMO_WORDS, settings.swapPolicy);
    if (!result.ok) {
      setSwapMessage(
        result.reason === "strict-test"
          ? "تبديل الموضع معطل في وضع الاختبار الصارم."
          : result.reason === "limit"
            ? "وصلت إلى حد تبديل المواضع لهذه الجلسة."
            : result.reason === "cancelled"
              ? "أُلغي التبديل؛ لم يتغير الموضع الحالي."
              : "تعذر تبديل الموضع."
      );
      return;
    }
    setSession({
      ...setWordCurrent(result.state, 0),
      rememberPositionDecision: settings.rememberPositionDecision
    });
    setCurrentWord(0);
    setCompleted(false);
    setTipWord(null);
    setSwapMessage("تم تبديل الموضع دون بدء جلسة جديدة أو إصدار تنبيه صوتي.");
  }

  function resumePreviousWord() {
    if (!session || currentWord === 0) return;
    const prior = currentWord - 1;
    setSession(markWordResumed(session, prior));
  }

  function finishSession() {
    setCompleted(true);
  }

  function exportReport() {
    if (!session) return;
    const red = session.words.flatMap((word, index) =>
      (word.status === "red-placeholder" || word.status === "red-text") && word.error
        ? [`الكلمة ${index + 1}: ${errorLabels[word.error]}`]
        : []
    );
    const brown = session.words.flatMap((word, index) =>
      word.status === "brown-resume" ? [`الكلمة ${index + 1}: استئناف`] : []
    );
    const archived = session.archivedPositions.flatMap((position) =>
      position.errors.map((error) =>
        `${position.position.surah}، الآيات ${position.position.fromVerse}-${position.position.toVerse}: ${errorLabels[error.kind]}`
      )
    );
    const accuracy = calculateAccuracy(session);
    const content = [
      "تقرير تدريب التسميع — محاكاة واجهة، وليس تقييمًا صوتيًا",
      `الدقة المسجلة في المحاكاة: ${accuracy}%`,
      "",
      "الأخطاء الحمراء:",
      ...(red.length ? red : ["لا يوجد"]),
      "",
      "كلمات الاستئناف البنية:",
      ...(brown.length ? brown : ["لا يوجد"]),
      "",
      "أخطاء المواضع المتروكة المؤرشفة:",
      ...(archived.length ? archived : ["لا يوجد"]),
      "",
      "التقييم مساعد تعليمي وليس حكمًا شرعيًا."
    ].join("\n");
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "quranlab-training-report.txt";
    link.click();
    URL.revokeObjectURL(url);
  }

  if (session) {
    const accuracy = calculateAccuracy(session);
    return (
      <main className="app-shell">
        <header className="topbar">
          <a className="brand" href="#" aria-label="وِرد، الصفحة الرئيسية">
            <span className="brand-mark">و</span>
            <span>وِرد</span>
          </a>
          <span className="demo-badge"><span aria-hidden="true">●</span> محاكاة واجهة — لا يوجد تقييم صوت حقيقي</span>
        </header>
        {completed ? (
          <section className="report-card" aria-labelledby="report-heading">
            <div className="report-icon" aria-hidden="true">✓</div>
            <p className="eyebrow">انتهت الجولة التجريبية</p>
            <h1 id="report-heading">تقرير التدريب</h1>
            <p className="report-lead">هذا التقرير يعرض حالات المحاكاة فقط؛ لا توجد تلاوة مسجلة أو نتيجة من نموذج صوتي.</p>
            <div className="report-metrics">
              <div><strong>{accuracy}%</strong><span>دقة المحاكاة</span></div>
              <div><strong>{countErrors(session)}</strong><span>أخطاء حمراء</span></div>
              <div><strong>{countResumed(session)}</strong><span>كلمات استئناف</span></div>
            </div>
            <div className="report-sections">
              <div><h2>الأخطاء الحمراء</h2><p>{countErrors(session) ? `${countErrors(session)} كلمة — تفاصيلها محفوظة في حالات الجولة.` : "لا يوجد"}</p></div>
              <div><h2>كلمات الاستئناف البنية</h2><p>{countResumed(session) ? `${countResumed(session)} كلمة` : "لا يوجد"}</p></div>
              <div><h2>أخطاء مواضع متروكة مؤرشفة</h2><p>{session.archivedPositions.reduce((sum, item) => sum + item.errors.length, 0)}</p></div>
            </div>
            <p className="disclaimer">التقييم مساعد تعليمي وليس حكمًا شرعيًا. لا يحكم التطبيق على التجويد، ولا يغني عن المراجعة مع معلّم مؤهل.</p>
            <div className="button-row">
              <button className="button button-primary" onClick={startSession}>إعادة الجولة</button>
              <button className="button button-secondary" onClick={() => { setSession(null); setCompleted(false); }}>التالي: إعداد جلسة</button>
              <button className="button button-quiet" onClick={exportReport}>تصدير التقرير النصي</button>
            </div>
          </section>
        ) : (
          <section className="session-layout" aria-label="جلسة التدريب التجريبية">
            <div className="session-heading">
              <div>
                <p className="eyebrow">جلسة تجريبية · {session.currentPosition.surah || "السورة"}</p>
                <h1>الآيات {session.currentPosition.fromVerse}–{session.currentPosition.toVerse}</h1>
              </div>
              <button className="button button-quiet" onClick={finishSession}>إنهاء الجلسة</button>
            </div>
            <div className="session-status">
              <span className="listening-indicator"><i /> المحرك المحلي غير موصول</span>
              <span>التقدم التجريبي: {Math.min(currentWord, DEMO_WORDS)}/{DEMO_WORDS}</span>
              <button className="text-button" onClick={() => { update("muted", !settings.muted); setSession({ ...session, muted: !settings.muted }); }}>
                {settings.muted ? "الصوت مكتوم" : "كتم الصوت"}
              </button>
              <button className="text-button" onClick={() => update("showText", !settings.showText)}>
                {settings.showText ? "إخفاء النص" : "إظهار النص"}
              </button>
            </div>
            <div className="session-body">
              <div className="verse-card">
                <div className="verse-card-heading">
                  <span className="verse-number">۞</span>
                  <span>موضع التدريب · {session.currentPosition.fromVerse}–{session.currentPosition.toVerse}</span>
                  <span className="reference-tag">مرجع غير مهيأ</span>
                </div>
                <div className={`word-grid ${settings.showText ? "show-reference" : ""}`} aria-label="كلمات مرجعية غير متاحة">
                  {session.words.map((word, index) => (
                    <button
                      key={`${session.currentPosition.id}-${index}`}
                      className={wordClass(word.status, settings.placeholderStyle)}
                      aria-label={`${statusLabels[word.status]}، الكلمة ${index + 1}${word.error ? `، ${errorLabels[word.error]}` : ""}`}
                      onClick={() => word.status.startsWith("red") && setTipWord(tipWord === index ? null : index)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setTipWord(null);
                      }}
                    >
                      {settings.showText && word.status === "red-text" ? "مرجع غير متاح" : `${index + 1}`}
                    </button>
                  ))}
                </div>
                {tipWord !== null && session.words[tipWord] && (
                  <div className="error-tip" role="status">
                    <strong>تنبيه محاكاة</strong>
                    <span>المرجع: غير مهيأ</span>
                    <span>النوع: {session.words[tipWord].error ? errorLabels[session.words[tipWord].error as ErrorKind] : "غير متاح"}</span>
                    <span>المنطوق: {session.words[tipWord].spoken ?? "غير متاح"}</span>
                    <button className="text-button" onClick={() => setTipWord(null)}>إغلاق</button>
                  </div>
                )}
              </div>
              <aside className="session-aside">
                <div className="aside-card">
                  <p className="eyebrow">التحكم في التدريب</p>
                  <p className="muted-copy">عناصر التحكم أدناه تغيّر واجهة تجريبية فقط، ولا تتصل بالميكروفون أو بمحرك تعرف.</p>
                  <button className="button button-primary button-wide" onClick={() => completeDemoWord("correct")} disabled={currentWord >= DEMO_WORDS || session.paused}>
                    الكلمة التالية · محاكاة
                  </button>
                  <button className="button button-warning button-wide" onClick={() => completeDemoWord("error")} disabled={currentWord >= DEMO_WORDS || session.paused}>
                    محاكاة تنبيه خطأ
                  </button>
                  <button className="button button-secondary button-wide" onClick={resumePreviousWord} disabled={currentWord === 0}>
                    استئناف كلمة سابقة
                  </button>
                  <button className="button button-secondary button-wide" onClick={() => { setSession({ ...session, paused: !session.paused }); }}>
                    {session.paused ? "استئناف الواجهة" : "إيقاف مؤقت"}
                  </button>
                  <button className="button button-secondary button-wide" onClick={swapToNextPosition} disabled={session.strictTest || session.positionSwapCount >= session.maxPositionSwaps}>
                    تبديل الموضع
                  </button>
                  <button className="text-button report-false" onClick={() => setSwapMessage("تم تسجيل ملاحظة محلية: تنبيه خاطئ. لا تُرسل أي بيانات.")}>
                    تجاهل / الإبلاغ عن تنبيه خاطئ
                  </button>
                  {swapMessage && <p className="inline-message" role="status">{swapMessage}</p>}
                  <p className="swap-count">تبديلات الموضع: {session.positionSwapCount}/{session.maxPositionSwaps}</p>
                </div>
              </aside>
            </div>
            <p className="disclaimer">التقييم مساعد تعليمي وليس حكمًا شرعيًا. هذه المحاكاة لا تقيم التلاوة أو التجويد.</p>
          </section>
        )}
      </main>
    );
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="وِرد، الصفحة الرئيسية">
          <span className="brand-mark">و</span>
          <span>وِرد</span>
        </a>
        <span className="privacy-label"><span aria-hidden="true">◈</span> يعمل محليًا · لا رفع للصوت</span>
      </header>
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">تدريب هادئ، ومراجعة أوضح</p>
          <h1>وِرد<span>.</span><br />رفيقك في التسميع</h1>
          <p className="hero-description">تدرب على استذكار الآيات بإيقاعك. صُممت الحالات لتكون مساعدة ومحايدة عند عدم اليقين — لا حكمًا على التلاوة.</p>
          <div className="hero-note">
            <span aria-hidden="true">ⓘ</span>
            <p>محرك QuranLab SDK والمرجع القرآني غير موصولين بعد. وضع التجربة لا يستخدم الميكروفون ولا يقدم تقييمًا صوتيًا حقيقيًا.</p>
          </div>
        </div>
        <div className="setup-card">
          <div className="card-title-row">
            <div><p className="eyebrow">ابدأ على مهل</p><h2>إعداد جلسة التسميع</h2></div>
            <span className="step-pill">01 / الإعداد</span>
          </div>
          <div className="form-grid">
            <label className="field field-wide">
              <span>اسم السورة</span>
              <input value={settings.surah} onChange={(event) => update("surah", event.target.value)} placeholder="اكتب اسم السورة" autoComplete="off" />
            </label>
            <label className="field">
              <span>من الآية</span>
              <input type="number" min={1} value={settings.fromVerse} onChange={(event) => update("fromVerse", Number(event.target.value))} />
            </label>
            <label className="field">
              <span>إلى الآية</span>
              <input type="number" min={settings.fromVerse} value={settings.toVerse} onChange={(event) => update("toVerse", Number(event.target.value))} />
            </label>
            <label className="field">
              <span>آيات في كل جلسة</span>
              <select value={settings.versesPerSession} onChange={(event) => update("versesPerSession", Number(event.target.value))}>
                {[1, 2, 3, 5].map((count) => <option key={count} value={count}>{count} آية</option>)}
              </select>
            </label>
            <label className="field">
              <span>عدد الجلسات</span>
              <select value={settings.sessions} onChange={(event) => update("sessions", Number(event.target.value))}>
                {[1, 2, 3, 5].map((count) => <option key={count} value={count}>{count} {count === 1 ? "جلسة" : "جلسات"}</option>)}
              </select>
            </label>
            <label className="field field-wide">
              <span>صرامة المطابقة</span>
              <select value={settings.strictness} onChange={(event) => update("strictness", event.target.value as Strictness)}>
                <option value="easy">سهل</option><option value="normal">عادي</option><option value="strict">صارم</option>
              </select>
              <small>ترتبط العتبات بمعايرة النموذج عند تهيئة SDK؛ غير متاحة في هذا العرض.</small>
            </label>
            <fieldset className="field field-wide choice-field">
              <legend>مظهر الكلمة المخفية</legend>
              <label><input type="radio" name="placeholder" checked={settings.placeholderStyle === "line"} onChange={() => update("placeholderStyle", "line")} /> خط</label>
              <label><input type="radio" name="placeholder" checked={settings.placeholderStyle === "block"} onChange={() => update("placeholderStyle", "block")} /> مستطيل</label>
            </fieldset>
            <fieldset className="field field-wide choice-field">
              <legend>أخطاء الموضع المتروك</legend>
              <label><input type="radio" name="swap-policy" checked={settings.swapPolicy === "archive"} onChange={() => update("swapPolicy", "archive")} /> أرشفة افتراضيًا</label>
              <label><input type="radio" name="swap-policy" checked={settings.swapPolicy === "cancel"} onChange={() => update("swapPolicy", "cancel")} /> إلغاء التبديل</label>
            </fieldset>
            <div className="field field-wide toggles">
              <label className="toggle-row"><input type="checkbox" checked={settings.muted} onChange={(event) => update("muted", event.target.checked)} /><span>كتم التنبيه الصوتي</span></label>
              <label className="toggle-row"><input type="checkbox" checked={settings.strictTest} onChange={(event) => update("strictTest", event.target.checked)} /><span>وضع الاختبار الصارم <small>يعطل تبديل الموضع</small></span></label>
              <label className="toggle-row"><input type="checkbox" checked={settings.showText} onChange={(event) => update("showText", event.target.checked)} /><span>إظهار النص عند توفر مصدر موثوق</span></label>
              <label className="toggle-row"><input type="checkbox" checked={settings.rememberPositionDecision} onChange={(event) => update("rememberPositionDecision", event.target.checked)} /><span>تذكر قرار أرشفة الموضع</span></label>
            </div>
          </div>
          <button className="button button-primary button-wide start-button" onClick={startSession} disabled={!settings.surah.trim() || settings.toVerse < settings.fromVerse}>
            بدء المحاكاة <span aria-hidden="true">←</span>
          </button>
          <p className="setup-footnote">لن يبدأ تسجيل صوت. المرجع غير متوفر، لذا لن تظهر آيات أو أحكام حقيقية.</p>
        </div>
      </section>
      <section className="principles" aria-label="مبادئ التطبيق">
        <article><span className="principle-icon">⌁</span><div><h2>محلي أولًا</h2><p>لا تسجيل ولا إرسال أو تخزين للصوت على خادم.</p></div></article>
        <article><span className="principle-icon">◌</span><div><h2>الشك محايد</h2><p>الثقة المنخفضة لا تتحول إلى علامة خطأ أو تنبيه.</p></div></article>
        <article><span className="principle-icon">✳</span><div><h2>المتعلم في المركز</h2><p>أداة مساعدة للمراجعة، لا بديل عن المعلم.</p></div></article>
      </section>
      <footer className="page-footer"><span>وِرد · نموذج أولي تعليمي</span><span>لا تقييم للتجويد · لا حكم شرعي</span></footer>
    </main>
  );
}
