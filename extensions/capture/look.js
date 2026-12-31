// The app's ring and line icons, drawn as elements. Paths are Mnemo's own.
import { blocks } from './rich';
import { freshness } from '../../utils/time';

const ns = 'http://www.w3.org/2000/svg';
const paths = {
  general: 'M4 13l2-8h12l2 8v6H4zM4 13h5l1 2h4l1-2h5',
  work: 'M4 8h16v11H4zM9 8V5h6v3',
  personal: 'M12 20S4 15 4 9a4 4 0 0 1 8-1.500A4 4 0 0 1 20 9c0 6-8 11-8 11z',
  study: 'M12 7v13M3 5h5a4 4 0 0 1 4 3 4 4 0 0 1 4-3h5v13h-6a3 3 0 0 0-3 2 3 3 0 0 0-3-2H3z',
  shopping: 'M4 10h16l-1.600 9H5.600zM8 10l3-6M16 10l-3-6',
  health: 'M3 12h4l3-7 4 14 3-7h4',
  ideas: 'M9 17h6M10 21h4M7 11a5 5 0 1 1 10 0c0 3-2 3.500-2 6H9c0-2.500-2-3-2-6z',
  errands: 'M12 21s-7-6-7-11a7 7 0 0 1 14 0c0 5-7 11-7 11zM9.500 10a2.500 2.500 0 1 0 5 0 2.500 2.500 0 1 0-5 0',
  share: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  text: 'M4 20l1-4L16 5l3 3L8 19z',
  voice: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3',
  next: 'M5 12h14M13 6l6 6-6 6',
};
function svg(tag, attributes) {
  const node = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}
export function icon(name, size = 18) {
  const node = svg('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'icon' });
  node.append(svg('path', { d: paths[name] }));
  return node;
}
/** How warm a thread still is, as on the phone: a long arc is recent. */
export function ring(category, time, size) {
  const c = size / 2;
  const r = c - 3.3;
  const sweep = 24 + freshness(time) * 300;
  const at = degrees => [c + r * Math.cos(degrees * Math.PI / 180), c + r * Math.sin(degrees * Math.PI / 180)];
  const [x, y] = at(sweep - 90);
  const box = make('span', '', 'ring c-' + category);
  const node = svg('svg', { width: size, height: size, 'aria-hidden': 'true' });
  node.append(svg('circle', { cx: c, cy: c, r, class: 'track' }),
    svg('path', { d: `M${c} ${c - r}A${r} ${r} 0 ${+(sweep > 180)} 1 ${x} ${y}` }),
    svg('circle', { cx: x, cy: y, r: 2.8, class: 'dot' }));
  box.append(node, icon(category, Math.round(size * .42)));
  return box;
}
export function make(tag, value, name) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (name) node.className = name;
  return node;
}
/** One line of words, without the markup. */
export const plain = markdown => blocks(markdown.slice(0, 300)).map(b => b.spans.map(s => s.text).join('')).join(' ').replace(/\s+/g, ' ').trim();

const day = 86400000;
export function ago(time) {
  const age = Date.now() - time;
  if (age < 60000) return 'now';
  if (age < 3600000) return Math.floor(age / 60000) + 'm';
  if (age < day) return Math.floor(age / 3600000) + 'h';
  if (age < 7 * day) return Math.floor(age / day) + 'd';
  return date(time);
}
export const date = time => new Date(time).toLocaleDateString([], { day: 'numeric', month: 'short',
  ...(new Date(time).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
export function moment(time) {
  const today = new Date().setHours(0, 0, 0, 0);
  const label = time >= today ? 'Today' : time >= today - day ? 'Yesterday' : '';
  return label ? label + ', ' + new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : date(time);
}
