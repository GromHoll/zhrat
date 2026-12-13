import type { Snapshot, Outcome } from '../domain.js'
type TelegramApp = {
  initData: string
  ready(): void
  expand(): void
  colorScheme: string
  onEvent(name: string, fn: () => void): void
  BackButton: { show(): void; hide(): void; onClick(fn: () => void): void }
}
declare global {
  interface Window {
    Telegram?: { WebApp: TelegramApp }
  }
}
export const second = location.search === '?second=1'
export function url(path: string) {
  return '/api/' + path + (second ? (path.includes('?') ? '&' : '?') + 'second=1' : '')
}
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export type Write = { path: string; method: string; body: unknown; key: string }
export async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
): Promise<T> {
  const response = await fetch(url(path), {
    method,
    headers: {
      'X-Zhrat': '1',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  })
  if (!response.ok) throw new ApiError(response.status, (await response.json()).error)
  return response.json()
}
export function send(write: Write) {
  return request<{ outcome: Outcome; state: Snapshot }>(write.path, write.method, write.body, write.key)
}
export async function login() {
  if (!['127.0.0.1', 'localhost'].includes(location.hostname) && !window.Telegram) {
    await new Promise<void>((resolve, reject) => {
      const sdk = document.createElement('script')
      sdk.src = 'https://telegram.org/js/telegram-web-app.js?65'
      sdk.onload = () => resolve()
      sdk.onerror = () => reject(new Error('Не удалось загрузить Telegram.'))
      document.head.append(sdk)
    })
  }
  const tg = window.Telegram?.WebApp
  tg?.ready()
  tg?.expand()
  return request<Snapshot>('session', 'POST', { initData: tg?.initData ?? '' })
}
