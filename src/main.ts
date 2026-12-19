import '@fontsource-variable/m-plus-2';
import './styles/tokens.css';
import './styles/base.css';
import './styles/ui.css';
import { App, type KokoroProbe } from './app/App';
import { KokoroError, loadErrors } from './loading/errors';
import { h } from './ui/dom';
import { icon } from './ui/icons';

declare global {
  interface Window {
    __kokoro?: KokoroProbe;
  }
}

function fatal(error: KokoroError, root: HTMLElement): void {
  root.append(
    h(
      'div',
      { class: 'layer layer--card' },
      h(
        'section',
        { class: 'card card--error', attrs: { role: 'alert', 'data-state': 'shown', 'data-code': error.code } },
        h('div', { class: 'card__mark card__mark--warn' }, icon('alert', 26)),
        h('h1', { class: 'card__title', text: error.title }),
        h('p', { class: 'card__body', text: error.hint }),
        h('div', { class: 'card__actions' }, h('button', { class: 'btn btn--primary', attrs: { type: 'button' }, text: 'Reload', on: { click: () => { location.reload(); } } })),
      ),
    ),
  );
}

function boot(): void {
  const stage = document.getElementById('stage');
  const ui = document.getElementById('ui');
  if (!stage || !ui) return;
  let app: App;
  try {
    app = new App(stage, ui);
  } catch (error) {
    fatal(error instanceof KokoroError ? error : loadErrors.webglUnavailable(error instanceof Error ? error.message : String(error)), ui);
    return;
  }
  window.__kokoro = app.probe;
  void app.start();
}

boot();
