import { t } from './i18n.js';
const numbers = new WeakMap();

export function rangeValue(slider) {
  return numbers.get(slider)?.value ?? slider.valueAsNumber;
}

export function setRangeValue(slider, value) {
  slider.value = value;
  const control = numbers.get(slider);
  if (!control) return;
  control.value = Number(value);
  control.field.value = value;
}

export function addRangeNumberFields() {
  for (const slider of document.querySelectorAll('input[type="range"]:not(#water-slider)')) {
    const label = slider.labels[0] ?? slider.closest('label');
    const output = document.querySelector(`output[for="${slider.id}"]`) ??
      document.getElementById(`${slider.id}-value`);
    const labelText = slider.getAttribute('aria-label') ?? label?.textContent ?? t('Regler');
    const caption = (output?.textContent ? labelText.replace(output.textContent, '') : labelText).trim();
    const unit = slider.dataset.numberUnit ?? output?.textContent.match(/[%°]/)?.[0] ?? '';
    const group = document.createElement('span');
    group.className = 'range-control';

    const field = document.createElement('input');
    field.type = 'number';
    field.id = `${slider.id}-number`;
    field.className = 'range-number';
    field.min = slider.min || '0';
    field.max = slider.dataset.numberMax ?? '1000000';
    field.step = slider.dataset.numberStep ?? 'any';
    field.disabled = slider.disabled;
    field.setAttribute('aria-label', [caption, t('Zahlenwert'), unit].filter(Boolean).join(' · '));
    if (slider.hasAttribute('aria-describedby')) {
      field.setAttribute('aria-describedby', slider.getAttribute('aria-describedby'));
    }
    const control = { field, value: slider.valueAsNumber };
    numbers.set(slider, control);
    field.value = control.value;
    if (output) output.hidden = true;

    slider.before(group);
    group.append(slider, field);
    if (unit) {
      const suffix = document.createElement('span');
      suffix.className = 'range-unit';
      suffix.setAttribute('aria-hidden', 'true');
      suffix.textContent = unit;
      group.append(suffix);
    }

    let fromNumber = false;
    slider.addEventListener('input', () => {
      if (!fromNumber) setRangeValue(slider, slider.valueAsNumber);
    });
    slider.addEventListener('change', () => {
      if (!fromNumber) setRangeValue(slider, slider.valueAsNumber);
    });
    field.addEventListener('input', event => event.stopPropagation());
    field.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      field.blur();
    });
    field.addEventListener('change', event => {
      event.stopPropagation();
      if (!field.validity.valid || !Number.isFinite(field.valueAsNumber)) {
        field.value = control.value;
        return;
      }
      if (field.valueAsNumber === control.value) return;
      setRangeValue(slider, field.valueAsNumber);
      fromNumber = true;
      try {
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
      } finally {
        fromNumber = false;
      }
    });
    new MutationObserver(() => { field.disabled = slider.disabled; })
      .observe(slider, { attributes: true, attributeFilter: ['disabled'] });
  }
}
