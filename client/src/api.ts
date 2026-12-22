export class ApiError extends Error {
  status: number;
  fields?: Record<string, string>;
  errors?: Array<string | { row?: number; line?: number; error?: string; message?: string }>;

  constructor(message: string, status: number, fields?: Record<string, string>, errors?: ApiError['errors']) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.fields = fields;
    this.errors = errors;
  }
}

interface RequestOptions extends RequestInit {
  body?: BodyInit | null;
}

export async function request<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  let response: Response;
  try {
    response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
  } catch {
    throw new ApiError('无法连接服务器，请确认系统服务已启动后刷新页面重试', 0);
  }
  if (!response.ok) {
    let message = `请求失败（${response.status}）`;
    let fields: Record<string, string> | undefined;
    let errors: ApiError['errors'];
    try {
      const body = await response.json() as { error?: string; fields?: Record<string, string>; errors?: ApiError['errors'] };
      if (body.error) message = body.error;
      fields = body.fields;
      errors = body.errors;
    } catch {
      // Keep the HTTP fallback for non-JSON errors.
    }
    if (response.status === 401 && !url.includes('/auth/login')) {
      window.dispatchEvent(new CustomEvent('auth:unauthorized'));
    }
    throw new ApiError(message, response.status, fields, errors);
  }
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get('content-type') || '';
  return (contentType.includes('application/json') ? response.json() : response.text()) as Promise<T>;
}

export function jsonBody(value: unknown): BodyInit {
  return JSON.stringify(value);
}

export function queryString(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  });
  const result = search.toString();
  return result ? `?${result}` : '';
}

export async function downloadFile(url: string, fallbackName: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'same-origin' });
  } catch {
    throw new ApiError('无法连接服务器，请确认系统服务已启动后刷新页面重试', 0);
  }
  if (!response.ok) {
    let message = '下载失败，请稍后重试';
    try {
      const body = await response.json() as { error?: string };
      if (body.error) message = body.error;
    } catch { /* ignored */ }
    throw new ApiError(message, response.status);
  }
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  const filename = encoded ? decodeURIComponent(encoded) : plain || fallbackName;
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(href);
}

export function formatDate(value?: string | null, withTime = true): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
  }).format(date);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请稍后重试';
}
