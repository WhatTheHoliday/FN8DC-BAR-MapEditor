const cookieName = 'bar_editor_language';
const browser = typeof document !== 'undefined';
export const language = browser && document.cookie.split(';').some(cookie => cookie.trim() === `${cookieName}=de`) ? 'de' : 'en';
export const locale = language === 'de' ? 'de-DE' : 'en-US';

const english = browser && language === 'en'
  ? await fetch('/translations.json').then(response => response.json())
  : {};

export function t(message, ...values) {
  const key = Array.isArray(message)
    ? message.map((part, index) => index ? `{${index - 1}}${part}` : part).join('')
    : message;
  const translation = Object.hasOwn(english, key) ? english[key] : key;
  return values.length ? translation.replace(/\{(\d+)\}/g, (match, index) =>
    Number(index) < values.length ? String(values[index]) : match) : translation;
}

export function localizePage() {
  document.documentElement.lang = language;
  if (language === 'de') return;
  const text = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  for (let node = text.nextNode(); node; node = text.nextNode()) {
    if (node.parentElement.closest('script, style')) continue;
    const key = node.nodeValue.trim();
    if (Object.hasOwn(english, key)) node.nodeValue = node.nodeValue.replace(key, () => t(key));
  }
  for (const element of document.querySelectorAll('[title], [aria-label], [placeholder], [alt], [data-i18n-value]')) {
    for (const attribute of ['title', 'aria-label', 'placeholder', 'alt']) {
      if (element.hasAttribute(attribute)) element.setAttribute(attribute, t(element.getAttribute(attribute)));
    }
    if (element.hasAttribute('data-i18n-value')) element.defaultValue = t(element.defaultValue);
  }
}

export function reloadInLanguage(nextLanguage) {
  if (nextLanguage !== 'en' && nextLanguage !== 'de') return false;
  document.cookie = `${cookieName}=${nextLanguage}; Path=/; Max-Age=31536000; SameSite=Strict`;
  if (!document.cookie.split(';').some(cookie => cookie.trim() === `${cookieName}=${nextLanguage}`)) {
    return false;
  }
  window.location.reload();
  return true;
}
