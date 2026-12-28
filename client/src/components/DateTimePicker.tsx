import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, Input } from './ui';

interface DateTimePickerProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  min?: string;
  required?: boolean;
}

interface Position {
  top: number;
  left: number;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const POPOVER_WIDTH = 296;
const FORMAT_HINT = '请按“2026年12月25日 11:19:32”的格式填写有效时间';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function buildLocalDate(year: number, month: number, day: number, hour: number, minute: number, second: number): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  const date = new Date(year, month - 1, day, hour, minute, second, 0);
  if (
    date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day
    || date.getHours() !== hour || date.getMinutes() !== minute || date.getSeconds() !== second
  ) return null;
  return date;
}

function formatLocalDateTime(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function parseLocalDateTime(value: string): Date | null {
  const text = value.trim();
  if (!text) return null;
  const chinese = /^(\d{4})年(\d{1,2})月(\d{1,2})日\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (chinese) {
    const [year, month, day, hour, minute, second] = chinese.slice(1);
    return buildLocalDate(Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second ?? '0'));
  }
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (iso) {
    const [year, month, day, hour, minute, second] = iso.slice(1);
    return buildLocalDate(Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second ?? '0'));
  }
  return null;
}

function formatDisplayDateTime(value: string): string {
  const date = parseLocalDateTime(value);
  if (!date) return value.trim();
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function sameDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth() && left.getDate() === right.getDate();
}

function monthDays(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - offset);
  return Array.from({ length: 42 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
}

export default function DateTimePicker({ id, label, value, onChange, min, required = false }: DateTimePickerProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(() => formatDisplayDateTime(value));
  const [textError, setTextError] = useState('');
  const [draft, setDraft] = useState(() => parseLocalDateTime(value) ?? new Date());
  const [viewMonth, setViewMonth] = useState(() => {
    const initial = parseLocalDateTime(value) ?? new Date();
    return new Date(initial.getFullYear(), initial.getMonth(), 1);
  });
  const [error, setError] = useState('');
  const [position, setPosition] = useState<Position>({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const lastEmittedRef = useRef<string | null>(null);

  // 外部值变化（如切换周期、重置表单、选择器确认）时，同步输入框的中文显示。
  useEffect(() => {
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = null;
    setText(formatDisplayDateTime(value));
    setTextError('');
  }, [value]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(POPOVER_WIDTH, window.innerWidth - 16);
    const height = popoverRef.current?.offsetHeight ?? 390;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    let top = rect.bottom + 8;
    if (top + height > window.innerHeight - 8 && rect.top - height - 8 >= 8) top = rect.top - height - 8;
    setPosition({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [open]);

  function emitValue(next: string) {
    lastEmittedRef.current = next;
    onChange(next);
  }

  function handleTextChange(raw: string) {
    setText(raw);
    setTextError('');
    setError('');
    const trimmed = raw.trim();
    if (!trimmed) {
      emitValue('');
      return;
    }
    const parsed = parseLocalDateTime(trimmed);
    emitValue(parsed ? formatLocalDateTime(parsed) : '');
  }

  function handleTextBlur() {
    const trimmed = text.trim();
    if (!trimmed) {
      setText('');
      setTextError('');
      return;
    }
    const parsed = parseLocalDateTime(trimmed);
    if (!parsed) {
      setTextError(FORMAT_HINT);
      return;
    }
    const normalized = formatLocalDateTime(parsed);
    setTextError('');
    setText(formatDisplayDateTime(normalized));
    if (normalized !== value) emitValue(normalized);
  }

  function togglePicker() {
    if (open) {
      setOpen(false);
      return;
    }
    const initial = parseLocalDateTime(value) ?? parseLocalDateTime(text) ?? new Date();
    setDraft(initial);
    setViewMonth(new Date(initial.getFullYear(), initial.getMonth(), 1));
    setError('');
    setOpen(true);
  }

  function updateDraft(next: Date) {
    setDraft(next);
    setError('');
  }

  function chooseDay(day: Date) {
    updateDraft(new Date(day.getFullYear(), day.getMonth(), day.getDate(), draft.getHours(), draft.getMinutes(), draft.getSeconds()));
    if (day.getMonth() !== viewMonth.getMonth() || day.getFullYear() !== viewMonth.getFullYear()) {
      setViewMonth(new Date(day.getFullYear(), day.getMonth(), 1));
    }
  }

  function chooseTime(part: 'hour' | 'minute' | 'second', amount: number) {
    updateDraft(new Date(
      draft.getFullYear(),
      draft.getMonth(),
      draft.getDate(),
      part === 'hour' ? amount : draft.getHours(),
      part === 'minute' ? amount : draft.getMinutes(),
      part === 'second' ? amount : draft.getSeconds(),
    ));
  }

  function chooseToday() {
    const today = new Date();
    updateDraft(new Date(today.getFullYear(), today.getMonth(), today.getDate(), draft.getHours(), draft.getMinutes(), draft.getSeconds()));
    setViewMonth(new Date(today.getFullYear(), today.getMonth(), 1));
  }

  function clearValue() {
    emitValue('');
    setText('');
    setTextError('');
    setError('');
    setOpen(false);
  }

  function confirmValue() {
    const minimum = min ? parseLocalDateTime(min) : null;
    if (minimum && draft.getTime() <= minimum.getTime()) {
      setError('结束时间必须晚于开始时间');
      return;
    }
    const next = formatLocalDateTime(draft);
    emitValue(next);
    setText(formatDisplayDateTime(next));
    setTextError('');
    setError('');
    setOpen(false);
  }

  const today = new Date();
  const days = monthDays(viewMonth);
  const fieldError = textError || error;

  return <div className="field datetime-picker">
    <div className="field-label-row">
      <label className="field-label" htmlFor={id}>{label}{required && <span className="required" aria-hidden="true"> *</span>}</label>
    </div>
    <div className="datetime-input-row">
      <Input
        id={id}
        className="datetime-input"
        aria-label={label}
        type="text"
        placeholder="YYYY年MM月DD日 HH:mm:ss"
        value={text}
        onChange={(event) => handleTextChange(event.target.value)}
        onBlur={handleTextBlur}
        required={required}
        invalid={Boolean(fieldError)}
        autoComplete="off"
      />
      <button
        ref={triggerRef}
        type="button"
        className="datetime-trigger"
        aria-label={`选择${label}`}
        aria-expanded={open}
        aria-controls={`${id}-popover`}
        onClick={togglePicker}
      ><CalendarDays size={17} /></button>
    </div>
    {textError && <p className="datetime-field-error" role="alert">{textError}</p>}
    {open && createPortal(
      <div
        ref={popoverRef}
        id={`${id}-popover`}
        className="datetime-popover"
        style={{ top: position.top, left: position.left }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="datetime-head">
          <button type="button" className="datetime-nav" aria-label="上个月" onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))}><ChevronLeft size={17} /></button>
          <strong>{viewMonth.getFullYear()}年{viewMonth.getMonth() + 1}月</strong>
          <button type="button" className="datetime-nav" aria-label="下个月" onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))}><ChevronRight size={17} /></button>
        </div>
        <div className="datetime-weekdays">{WEEKDAYS.map((weekday) => <span key={weekday}>{weekday}</span>)}</div>
        <div className="datetime-days">
          {days.map((day) => {
            const outside = day.getMonth() !== viewMonth.getMonth();
            const selected = sameDay(day, draft);
            const isToday = sameDay(day, today);
            return <button
              key={formatLocalDateTime(day)}
              type="button"
              className={`datetime-day${outside ? ' is-outside' : ''}${selected ? ' is-selected' : ''}${isToday ? ' is-today' : ''}`}
              aria-pressed={selected}
              title={`${day.getFullYear()}年${day.getMonth() + 1}月${day.getDate()}日`}
              onClick={() => chooseDay(day)}
            >{day.getDate()}</button>;
          })}
        </div>
        <div className="datetime-time-row">
          <label>
            <span>小时</span>
            <select className="input" aria-label="小时" value={draft.getHours()} onChange={(event) => chooseTime('hour', Number(event.target.value))}>
              {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{pad(hour)}</option>)}
            </select>
          </label>
          <label>
            <span>分钟</span>
            <select className="input" aria-label="分钟" value={draft.getMinutes()} onChange={(event) => chooseTime('minute', Number(event.target.value))}>
              {Array.from({ length: 60 }, (_, minute) => <option key={minute} value={minute}>{pad(minute)}</option>)}
            </select>
          </label>
          <label>
            <span>秒</span>
            <select className="input" aria-label="秒" value={draft.getSeconds()} onChange={(event) => chooseTime('second', Number(event.target.value))}>
              {Array.from({ length: 60 }, (_, second) => <option key={second} value={second}>{pad(second)}</option>)}
            </select>
          </label>
        </div>
        {error && <p className="datetime-error" role="alert">{error}</p>}
        <div className="datetime-actions">
          <Button type="button" variant="ghost" size="sm" onClick={clearValue}>清除</Button>
          <Button type="button" variant="primary" size="sm" onClick={confirmValue}>确认</Button>
          <Button type="button" variant="secondary" size="sm" onClick={chooseToday}>今天</Button>
        </div>
      </div>,
      document.body,
    )}
  </div>;
}