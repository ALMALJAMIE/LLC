import { useState } from 'react';
import { CircleAlert, Loader2, Upload } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { uploadMedia } from '../../lib/media';
import { parseQuiz, type Parsed } from '../../lib/questions';
import { Field, Modal, btnGhost, btnPrimary, inputCls, toast } from '../../components/ui';
import type { LessonData, LessonKind } from './LessonView';

// A course file is JSON: { format: 'llc-course', version: 1, course, media: { name: data URL }, units: [{ title, lessons }] }.
// Text may point to a picture in `media` as  ![alt](media:name)  and an element's file_url as  media:name .
// Quizzes are written in the same text format as the quiz editor. Elements marked "draft" stay hidden from students.
type El = { title: string; kind: LessonKind; content?: string; quiz?: string; data?: LessonData; file_url?: string; video_url?: string; duration_min?: number; status?: 'draft' | 'approved' };
type CourseFile = {
  course: { code: string; title: string; description?: string; category?: string; level?: string; delivery?: string; units_count?: number; duration_weeks?: number };
  media: Record<string, string>;
  units: { title: string; summary?: string; topics?: string[]; pages?: string; lessons: El[] }[];
};
type Ready = { file: CourseFile; quizzes: Map<El, Parsed> };

const IMPORT_KINDS: LessonKind[] = ['text', 'video', 'image', 'audio', 'pdf', 'pptx', 'docx', 'quiz', 'vocabulary', 'writing', 'speaking'];
const REF = /media:([\w.-]+)/g;
const refs = (l: El) => [...`${l.content?.match(/\]\(media:[\w.-]+\)/g)?.join(' ') ?? ''} ${l.file_url ?? ''}`.matchAll(REF)].map((m) => m[1]);

/** Checks the whole file before anything is saved. Throws a message for the user when something is wrong. */
export function readCourseFile(text: string): Ready {
  let f: CourseFile & { format?: string; version?: number };
  try { f = JSON.parse(text); } catch { throw new Error('This is not a course file.'); }
  if (f?.format !== 'llc-course' || f.version !== 1 || !f.course?.title || !f.course.code || !Array.isArray(f.units) || !f.units.length) throw new Error('This is not a course file.');
  f.media ??= {};
  const quizzes = new Map<El, Parsed>();
  for (const u of f.units) {
    if (!u.title || !Array.isArray(u.lessons)) throw new Error('This is not a course file.');
    for (const l of u.lessons) {
      if (!l.title || !IMPORT_KINDS.includes(l.kind)) throw new Error(`${l.title || u.title}: unknown content type.`);
      for (const r of refs(l)) if (!f.media[r]?.startsWith('data:')) throw new Error(`${l.title}: the file "${r}" is missing.`);
      if (l.kind === 'quiz') {
        const p = parseQuiz(l.quiz ?? '');
        if (p.errors.length || !p.quiz.length) throw new Error(`${l.title}: ${p.errors[0] ?? 'no questions'}`);
        quizzes.set(l, p);
      }
    }
  }
  return { file: f, quizzes };
}

function must<T>(r: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (r.error || r.data == null) throw new Error(r.error?.message ?? 'Nothing was saved.');
  return r.data;
}

export function ImportCourse({ onClose, onDone }: { onClose: () => void; onDone: (courseId: number) => void }) {
  const user = useAuth((s) => s.user)!;
  const [ready, setReady] = useState<Ready | null>(null);
  const [f, setF] = useState({ code: '', title: '', price: '' });
  const [step, setStep] = useState('');
  const [err, setErr] = useState('');
  const busy = !!step;
  const close = () => { if (!busy) onClose(); };

  const pick = async (file?: File) => {
    if (!file) return;
    setErr(''); setReady(null);
    try {
      const r = readCourseFile(await file.text());
      setReady(r); setF({ code: r.file.course.code, title: r.file.course.title, price: '' });
    } catch (e) { setErr((e as Error).message); }
  };

  const run = async () => {
    if (!ready) return;
    const { file, quizzes } = ready;
    if (!f.code.trim() || !f.title.trim()) return setErr('Code and title are required.');
    if (f.price.trim() === '' || !(Number(f.price) >= 0)) return setErr('Write the price in USD (0 = free).');
    if (user.demo) return setErr('Sign in with a real account to import a course.');
    setErr(''); setStep('Creating the course…');
    let cid: number | null = null;
    const uploaded: string[] = [];
    try {
      const c = file.course;
      const taken = await supabase.from('courses').select('id').eq('code', f.code.trim()).maybeSingle();
      if (taken.error) throw new Error(taken.error.message);
      if (taken.data) throw new Error('A course with this code already exists. Choose another code.');
      const [cat, lvl] = await Promise.all([
        c.category ? supabase.from('categories').select('id').eq('name', c.category).maybeSingle() : null,
        c.level ? supabase.from('levels').select('id').eq('name', c.level).maybeSingle() : null,
      ]);
      cid = must(await supabase.from('courses').insert({
        code: f.code.trim(), title: f.title.trim(), description: c.description ?? null, category_id: cat?.data?.id ?? null, level_id: lvl?.data?.id ?? null,
        delivery: c.delivery ?? 'online', units_count: c.units_count ?? file.units.length, duration_weeks: c.duration_weeks ?? null, price: Number(f.price), currency: 'USD', status: 'draft',
      }).select('id').single()).id as number;

      const urls: Record<string, string> = {};
      const names = Object.keys(file.media);
      for (const [i, name] of names.entries()) {
        setStep(`Uploading files ${i + 1} / ${names.length}`);
        const blob = await (await fetch(file.media[name])).blob();
        const up = await uploadMedia(new File([blob], name, { type: blob.type }), `courses/${cid}`);
        if (!up.url) throw new Error(up.error ?? `${name}: upload failed.`);
        urls[name] = up.url;
        uploaded.push(decodeURIComponent(up.url.split('/course-media/')[1]));
      }

      for (const [ui, u] of file.units.entries()) {
        setStep(`Saving modules ${ui + 1} / ${file.units.length}`);
        const unit = must(await supabase.from('course_units').insert({ course_id: cid, title: u.title, summary: u.summary ?? null, topics: u.topics ?? [], pages: u.pages ?? null, sort_order: ui + 1 }).select('id').single());
        const rows = u.lessons.map((l, i) => ({
          unit_id: unit.id, title: l.title, kind: l.kind, sort_order: i + 1, status: l.status === 'draft' ? 'draft' : 'approved', created_by: user.id,
          content: l.content?.replace(/\]\(media:([\w.-]+)\)/g, (_, n) => `](${urls[n]})`) ?? null,
          file_url: l.file_url?.replace(/^media:([\w.-]+)$/, (_, n) => urls[n]) ?? null, video_url: l.video_url ?? null,
          duration_min: l.duration_min ?? null, data: l.data ?? {}, quiz: quizzes.get(l)?.quiz ?? [],
        }));
        if (!rows.length) continue;
        const saved = must(await supabase.from('lessons').insert(rows).select('id, sort_order')) as { id: number; sort_order: number }[];
        const keys = saved.flatMap((s) => { const p = quizzes.get(u.lessons[s.sort_order - 1]); return p ? [{ lesson_id: s.id, keys: p.keys, explanations: p.explanations }] : []; });
        if (keys.length) { const k = await supabase.from('lesson_quiz_keys').insert(keys); if (k.error) throw new Error(k.error.message); }
      }
      toast.ok('Course imported as a draft');
      onDone(cid);
    } catch (e) {
      // leave nothing half-imported behind: deleting the course also deletes its modules, elements and quiz keys
      let left = false;
      if (cid != null) {
        left = !!(await supabase.from('courses').delete().eq('id', cid)).error;
        if (uploaded.length) await supabase.storage.from('course-media').remove(uploaded);
      }
      setErr(`${(e as Error).message}${left ? ' The unfinished course could not be removed; delete it from the course list.' : ''}`);
      setStep('');
    }
  };

  const els = ready?.file.units.flatMap((u) => u.lessons) ?? [];
  return (
    <Modal open onClose={close} title="Import course" wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-500">Choose a course file (.json). The course is created as a draft, so students cannot see it until you publish it.</p>
        <label className={`${btnGhost} cursor-pointer w-full ${busy ? 'opacity-50 pointer-events-none' : ''}`}><Upload size={16} />Choose file
          <input type="file" accept=".json,application/json" className="hidden" disabled={busy} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} /></label>
        {ready && <>
          <div className="grid sm:grid-cols-4 gap-3">
            <Field label="Code"><input className={inputCls} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
            <div className="sm:col-span-2"><Field label="Title"><input className={inputCls} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
            <Field label="Price (USD, 0 = free)"><input type="number" min={0} className={inputCls} value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
          </div>
          <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4 text-sm">
            <p className="font-bold text-slate-800 flex flex-wrap gap-x-4"><span>{`${ready.file.units.length} modules`}</span><span>{`${els.length} elements`}</span><span>{`${Object.keys(ready.file.media).length} files`}</span></p>
            <ul data-no-i18n dir="auto" className="mt-2 space-y-1 text-slate-600">{ready.file.units.map((u, i) => <li key={i}>{u.title} · {u.lessons.length}</li>)}</ul>
          </div>
        </>}
        {err && <p className="flex items-start gap-2 text-sm text-red-600"><CircleAlert size={16} className="mt-0.5 shrink-0" /><span>{err}</span></p>}
        <div className="flex gap-2 justify-end items-center">
          {busy && <span className="flex-1 text-sm text-slate-500">{step}</span>}
          <button disabled={busy} onClick={close} className={btnGhost}>Cancel</button>
          <button disabled={!ready || busy} onClick={run} className={btnPrimary}>{busy ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}Import</button>
        </div>
      </div>
    </Modal>
  );
}
