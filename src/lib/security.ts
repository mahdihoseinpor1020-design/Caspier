export function redactSensitive(raw?: string | null): string {
  let text = raw ?? '';
  if (!text.trim()) return '';
  text = text
    .replace(/bot\d+:[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/sb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, '[REDACTED]')
    .replace(/(https?:\/\/)[^/\s:]+:[^@\s]+@/g, '$1[REDACTED]@');
  return text;
}

export function openTelegramUrl(urlOrPath: string, onInfo?: (msg: string) => void): void {
  let httpsUrl: string;
  if (urlOrPath.startsWith('https://') || urlOrPath.startsWith('http://')) {
    httpsUrl = urlOrPath;
  } else if (urlOrPath.startsWith('/')) {
    httpsUrl = `https://t.me${urlOrPath}`;
  } else if (urlOrPath.startsWith('tg://')) {
    try {
      const parsed = new URL(urlOrPath);
      const domain = parsed.searchParams.get('domain') || 'telegram';
      httpsUrl = `https://t.me/${domain}`;
    } catch {
      httpsUrl = 'https://t.me/telegram';
    }
  } else {
    httpsUrl = `https://t.me/${urlOrPath.replace(/^@/, '')}`;
  }

  // Navigate cleanly without window.open (respecting iframe runtime constraints)
  const link = document.createElement('a');
  link.href = httpsUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  if (onInfo) {
    onInfo('لینک تلگرام در پنجره جدید باز شد.');
  }
}

export function openExternalWebUrl(url: string): void {
  if (!url.startsWith('https://') && !url.startsWith('http://')) return;
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
