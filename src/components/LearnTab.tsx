import React, { useEffect, useMemo, useState } from 'react';
import type { UserProfile } from '../types.ts';
import { LESSONS, type LessonItem } from '../content/lessons.ts';
import { getUserLessonsRead, saveUserLessonsRead } from '../utils/siteConfigManager.ts';
import { saveUserLessonsReadRemote } from '../utils/supabaseClient.ts';

interface LearnTabProps {
  user: UserProfile | null;
  onLessonsReadChange?: (lessonIds: string[]) => void;
}

export function LearnTab({ user, onLessonsReadChange }: LearnTabProps) {
  const [readIds, setReadIds] = useState<string[]>(() => {
    const local = getUserLessonsRead(user?.id ?? null);
    const remote = user?.lessons_read || [];
    return Array.from(new Set([...local, ...remote]));
  });
  const [activeLessonId, setActiveLessonId] = useState<string>(LESSONS[0].id);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>({});

  useEffect(() => {
    const local = getUserLessonsRead(user?.id ?? null);
    const remote = user?.lessons_read || [];
    const merged = Array.from(new Set([...local, ...remote]));
    setReadIds(merged);
    if (user?.id && merged.length > remote.length) {
      saveUserLessonsReadRemote(merged).catch(() => {});
    }
  }, [user?.id, user?.lessons_read]);

  const activeLesson: LessonItem = useMemo(
    () => LESSONS.find((l) => l.id === activeLessonId) || LESSONS[0],
    [activeLessonId]
  );

  const persistReadIds = (nextIds: string[]) => {
    const saved = saveUserLessonsRead(user?.id ?? null, nextIds);
    setReadIds(saved);
    onLessonsReadChange?.(saved);
    if (user?.id) {
      saveUserLessonsReadRemote(saved).catch(() => {});
    }
  };

  const handleToggleRead = (lessonId: string) => {
    const exists = readIds.includes(lessonId);
    const next = exists ? readIds.filter((id) => id !== lessonId) : [...readIds, lessonId];
    persistReadIds(next);
  };

  const handleSelectOption = (lesson: LessonItem, questionId: string, optionIdx: number) => {
    const nextAnswers = { ...selectedAnswers, [questionId]: optionIdx };
    setSelectedAnswers(nextAnswers);

    const allAnswered = lesson.quiz.every((q) => nextAnswers[q.id] !== undefined);
    if (allAnswered && !readIds.includes(lesson.id)) {
      persistReadIds([...readIds, lesson.id]);
    }
  };

  const readSet = useMemo(() => new Set(readIds), [readIds]);
  const completedCount = useMemo(
    () => LESSONS.filter((l) => readSet.has(l.id)).length,
    [readSet]
  );

  const activeQuizAnsweredCount = activeLesson.quiz.filter(
    (q) => selectedAnswers[q.id] !== undefined
  ).length;
  const activeQuizCorrectCount = activeLesson.quiz.filter(
    (q) => selectedAnswers[q.id] === q.correctIndex
  ).length;

  return (
    <div
      data-testid="learn-tab"
      className="space-y-4 font-mono text-xs animate-in fade-in duration-200"
    >
      {/* Progress & Lesson Selector */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-white">
              Short Risk &amp; Market Lessons
            </h2>
            <p className="font-sans text-sm text-slate-400">
              Plain-English essentials with a 3-question check after each lesson.
            </p>
          </div>
          <span
            data-testid="learn-progress-badge"
            className="text-xs font-bold text-emerald-300 tabular-nums"
          >
            {completedCount} / {LESSONS.length} read
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {LESSONS.map((lesson) => {
            const isSelected = lesson.id === activeLesson.id;
            const isDone = readSet.has(lesson.id);
            return (
              <button
                key={lesson.id}
                type="button"
                onClick={() => setActiveLessonId(lesson.id)}
                data-testid={`lesson-nav-${lesson.number}`}
                className={`min-h-[48px] text-left px-3 py-2.5 rounded-xl border transition cursor-pointer flex items-center justify-between gap-2 text-sm ${
                  isSelected
                    ? 'bg-emerald-500/15 border-emerald-500/50 text-white'
                    : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <span className="truncate">
                  <span className="text-slate-400 mr-1.5 tabular-nums">{lesson.number}.</span>
                  <span className="font-sans font-semibold">{lesson.title}</span>
                </span>
                <span
                  className={`shrink-0 text-[10px] font-bold px-2 py-0.5 rounded border ${
                    isDone
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-slate-900 border-slate-700 text-slate-400'
                  }`}
                >
                  {isDone ? 'Read' : 'Unread'}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Active Lesson Content + 3-Question Quiz */}
      <article
        data-testid={`lesson-card-${activeLesson.number}`}
        className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-slate-400">
              Lesson {activeLesson.number} of {LESSONS.length}
            </div>
            <h3 className="text-base sm:text-lg font-black text-white mt-0.5">
              {activeLesson.title}
            </h3>
            <p className="font-sans text-sm text-slate-400 mt-0.5">{activeLesson.summary}</p>
          </div>

          <button
            type="button"
            onClick={() => handleToggleRead(activeLesson.id)}
            data-testid="lesson-toggle-read-btn"
            className={`min-h-[44px] px-3 py-2 rounded-xl border font-bold text-xs transition cursor-pointer ${
              readSet.has(activeLesson.id)
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                : 'bg-slate-950 border-slate-700 text-slate-200 hover:bg-slate-800'
            }`}
          >
            {readSet.has(activeLesson.id) ? 'Marked as Read' : 'Mark as Read'}
          </button>
        </div>

        <div className="space-y-3 font-sans text-sm text-slate-200 leading-relaxed">
          {activeLesson.paragraphs.map((p, idx) => (
            <p key={idx}>{p}</p>
          ))}
        </div>

        <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 font-sans text-sm text-slate-200">
          <span className="font-mono font-bold uppercase text-xs text-emerald-300 block mb-1">
            Key Takeaway
          </span>
          {activeLesson.keyTakeaway}
        </div>

        {/* 3-Question Quick Check */}
        <div className="border-t border-slate-800 pt-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold uppercase tracking-wider text-white">
              Quick Check (3 Questions)
            </h4>
            <span className="text-xs text-slate-400 tabular-nums">
              Score: {activeQuizCorrectCount} / {activeLesson.quiz.length}
              {activeQuizAnsweredCount === activeLesson.quiz.length ? ' (Complete)' : ''}
            </span>
          </div>

          <div className="space-y-3">
            {activeLesson.quiz.map((q, qIdx) => {
              const chosen = selectedAnswers[q.id];
              const isAnswered = chosen !== undefined;
              const isCorrect = chosen === q.correctIndex;

              return (
                <div
                  key={q.id}
                  className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2"
                >
                  <div className="font-sans text-sm font-semibold text-white">
                    {qIdx + 1}. {q.prompt}
                  </div>
                  <div className="space-y-1.5">
                    {q.options.map((opt, optIdx) => {
                      const isThisChosen = chosen === optIdx;
                      const showCorrectHighlight = isAnswered && optIdx === q.correctIndex;
                      const showWrongHighlight = isAnswered && isThisChosen && !isCorrect;

                      let btnStyle =
                        'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700';
                      if (showCorrectHighlight) {
                        btnStyle = 'bg-emerald-950/50 border-emerald-500/50 text-emerald-200';
                      } else if (showWrongHighlight) {
                        btnStyle = 'bg-rose-950/50 border-rose-500/50 text-rose-200';
                      }

                      return (
                        <button
                          key={optIdx}
                          type="button"
                          onClick={() => handleSelectOption(activeLesson, q.id, optIdx)}
                          className={`min-h-[44px] w-full text-left px-3 py-2.5 rounded-lg border font-sans text-sm transition cursor-pointer ${btnStyle}`}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                  {isAnswered && (
                    <p
                      className={`font-sans text-sm leading-relaxed ${
                        isCorrect ? 'text-emerald-300' : 'text-amber-300'
                      }`}
                    >
                      {isCorrect ? 'Correct: ' : 'Note: '}
                      {q.explanation}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </article>
    </div>
  );
}
