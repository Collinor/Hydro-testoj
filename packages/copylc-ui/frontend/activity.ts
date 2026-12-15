import { i18n } from '@hydrooj/ui-default';
import { activityDialog } from './activity-dialog';

export interface ActivityData {
  available: boolean;
  timeZone?: string;
  dayUrl?: string;
  days?: { date: string, count: number }[];
}

const activityThresholds = [3, 7, 13, 20];

export function initializeActivity() {
  const panel = document.querySelector<HTMLElement>('[data-copylc-activity]');
  if (!panel) return;
  const data = UiContext.copylcActivity as ActivityData | undefined;
  if (!data?.available || !data.days?.length) return;
  const days = data.days;
  const details = data.dayUrl ? activityDialog(panel, data.dayUrl) : null;
  const locale = document.documentElement.lang.replace('_', '-');
  const dateOf = (date: string) => new Date(`${date}T12:00:00Z`);
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
  const monthFormat = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' });
  const calendarFormat = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', timeZone: 'UTC' });
  const weekdayFormat = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const total = days.reduce((sum, day) => sum + day.count, 0);
  const activeDays = days.filter((day) => day.count > 0).length;
  let streak = 0;
  let longest = 0;
  for (const day of days) {
    streak = day.count ? streak + 1 : 0;
    longest = Math.max(longest, streak);
  }
  panel.querySelector('[data-copylc-activity-summary]').textContent = i18n('copylc.activitySummary', total, activeDays, longest);
  panel.querySelector('[data-copylc-activity-range]').textContent = `${days[0].date} — ${days.at(-1).date} · ${data.timeZone}`;
  const chart = panel.querySelector<HTMLElement>('[data-copylc-activity-chart]');
  const offset = dateOf(days[0].date).getUTCDay();
  const columns = Math.ceil((offset + days.length) / 7);
  panel.style.setProperty('--copylc-activity-weeks', String(columns));
  const buttons: HTMLButtonElement[] = [];
  const status = panel.querySelector<HTMLElement>('[data-copylc-activity-status]');
  let monthly: boolean;
  days.forEach((day, index) => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'copylc-activity__day';
    cell.dataset.level = String(activityThresholds.filter((threshold) => day.count >= threshold).length);
    cell.dataset.date = day.date;
    cell.dataset.count = String(day.count);
    const description = i18n('copylc.activityDay', dateFormat.format(dateOf(day.date)), day.count);
    cell.setAttribute('aria-label', description);
    cell.title = description;
    cell.tabIndex = index === days.length - 1 ? 0 : -1;
    const select = () => {
      for (const other of buttons) other.tabIndex = other === cell ? 0 : -1;
      status.textContent = description;
    };
    cell.addEventListener('focus', select);
    cell.addEventListener('pointerenter', () => { status.textContent = description; });
    if (details && day.count) {
      cell.setAttribute('aria-haspopup', 'dialog');
      cell.setAttribute('aria-controls', 'copylc-activity-dialog');
    }
    cell.addEventListener('click', () => {
      select();
      if (day.count) details?.open(cell);
    });
    cell.addEventListener('keydown', (event) => {
      const movement = monthly
        ? { ArrowUp: -7, ArrowDown: 7, ArrowLeft: -1, ArrowRight: 1 }
        : { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };
      let target: number;
      if (event.key in movement) {
        target = Math.min(days.length - 1, Math.max(0, index + movement[event.key]));
      } else if (event.key === 'Home') target = 0;
      else if (event.key === 'End') target = days.length - 1;
      else return;
      event.preventDefault();
      buttons[target].focus({ preventScroll: true });
      buttons[target].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    buttons.push(cell);
  });
  const padding = (container: HTMLElement, count: number) => {
    for (let index = 0; index < count; index++) {
      const empty = document.createElement('span');
      empty.setAttribute('aria-hidden', 'true');
      container.appendChild(empty);
    }
  };
  const weekdays = (className: string, all: boolean) => {
    const labels = document.createElement('div');
    labels.className = className;
    labels.setAttribute('aria-hidden', 'true');
    for (let weekday = 0; weekday < 7; weekday++) {
      const label = document.createElement('span');
      if (all || weekday % 2) label.textContent = weekdayFormat.format(new Date(Date.UTC(2024, 0, 7 + weekday)));
      labels.appendChild(label);
    }
    return labels;
  };
  const render = () => {
    const measure = panel.querySelector<HTMLElement>('[data-copylc-activity-measure]');
    const nextMonthly = chart.clientWidth < measure.getBoundingClientRect().width;
    if (nextMonthly === monthly) return;
    monthly = nextMonthly;
    const focused = buttons.find((button) => button === document.activeElement);
    chart.replaceChildren();
    chart.dataset.layout = monthly ? 'months' : 'year';
    if (monthly) {
      const groups = new Map<string, number[]>();
      days.forEach((day, index) => {
        const key = day.date.slice(0, 7);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(index);
      });
      for (const indices of groups.values()) {
        const date = dateOf(days[indices[0]].date);
        const group = document.createElement('section');
        const heading = document.createElement('h3');
        heading.textContent = calendarFormat.format(date);
        group.append(heading, weekdays('copylc-activity__calendar-weekdays', true));
        const grid = document.createElement('div');
        grid.className = 'copylc-activity__calendar';
        padding(grid, date.getUTCDay());
        for (const index of indices) grid.appendChild(buttons[index]);
        group.appendChild(grid);
        chart.appendChild(group);
      }
    } else {
      chart.appendChild(weekdays('copylc-activity__weekdays', false));
      const body = document.createElement('div');
      body.className = 'copylc-activity__year';
      const months = document.createElement('div');
      months.className = 'copylc-activity__months';
      months.setAttribute('aria-hidden', 'true');
      for (let index = 0; index < columns; index++) {
        const label = document.createElement('span');
        const weekStart = Math.max(0, index * 7 - offset);
        const date = dateOf(days[weekStart].date);
        if (index === 0 || date.getUTCMonth() !== dateOf(days[Math.max(0, weekStart - 7)].date).getUTCMonth()) {
          label.textContent = monthFormat.format(date);
        }
        months.appendChild(label);
      }
      const grid = document.createElement('div');
      grid.className = 'copylc-activity__grid';
      padding(grid, offset);
      grid.append(...buttons);
      body.append(months, grid);
      chart.appendChild(body);
    }
    focused?.focus({ preventScroll: true });
  };
  panel.querySelector<HTMLElement>('[data-copylc-activity-content]').hidden = false;
  panel.querySelector<HTMLElement>('[data-copylc-activity-fallback]').hidden = true;
  render();
  let frame = 0;
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(render);
  });
  observer.observe(chart);
  window.addEventListener('pagehide', () => {
    details?.dispose();
    observer.disconnect();
    cancelAnimationFrame(frame);
  }, { once: true });
}
