import type { UploadFile } from '../loading/archive';
import type { KokoroError } from '../loading/errors';
import type { ModelCandidate } from '../loading/loadModel';
import type { MorphPanel } from '../loading/morphPanels';
import { basename, stem } from '../loading/paths';
import { afterTransition, h, nextFrame } from './dom';
import { icon, type IconName } from './icons';
import { filesFromDrop } from './drop';

export interface UiHandlers {
  onFiles(files: UploadFile[]): void;
  onForget(): void;
  onRememberChange(on: boolean): void;
  onPhysicsChange(on: boolean): void;
  /** Error card's secondary action: back to the model that was showing, if any. */
  onDismissError(): void;
}

export interface ModelSheetInfo {
  readonly name: string;
  readonly englishName: string;
  readonly comment: string;
  readonly file: string;
  readonly vertices: number;
  readonly textures: { readonly resolved: number; readonly missing: readonly string[] };
  readonly driver: string;
  readonly diagnostics: readonly string[];
  /** What she can do on this model, and what degraded (DESIGN §7.11). */
  readonly capabilities: readonly CapabilityRow[];
  /** Hair and ribbon chains driven by the spring fallback, by root bone name. */
  readonly chains: readonly string[];
}

export interface CapabilityRow {
  readonly label: string;
  readonly detail: string;
  readonly ok: boolean;
}

export interface SettingsInfo {
  readonly physicsOn: boolean;
  readonly physicsHint: string;
  readonly remembered: boolean;
  readonly rememberOn: boolean;
}

/** One morph in the expression panel. */
export interface ExpressionRow {
  readonly index: number;
  readonly name: string;
  readonly englishName: string;
  readonly panel: MorphPanel;
  /** Morph type when it changes something other than shape (material), else null. */
  readonly kind: string | null;
  /** What KOKORO uses it for, e.g. "Blinking", or null. */
  readonly role: string | null;
  readonly pinned: number;
}

export interface ExpressionHandlers {
  preview(index: number): void;
  pin(index: number, weight: number): void;
  clear(): void;
  close(): void;
}

export type MicState = 'off' | 'starting' | 'live';

type ToastTone = 'info' | 'warn';

const PANEL_TITLES: readonly (readonly [MorphPanel, string])[] = [
  ['brow', 'Eyebrows'],
  ['eye', 'Eyes'],
  ['mouth', 'Mouth'],
  ['other', 'Other'],
];

const TRAY_IDLE_MS = 4000;

function button(label: string, options: { icon?: IconName; variant?: 'primary' | 'quiet' | 'danger'; onClick: () => void; aria?: string }): HTMLButtonElement {
  return h(
    'button',
    {
      class: `btn btn--${options.variant ?? 'quiet'}`,
      attrs: { type: 'button', 'aria-label': options.aria },
      on: { click: options.onClick },
    },
    options.icon ? icon(options.icon, 20) : null,
    h('span', { text: label }),
  );
}

function switchRow(id: string, label: string, hint: string, checked: boolean, onChange: (on: boolean) => void): HTMLElement {
  const input = h('input', { class: 'switch__input', attrs: { type: 'checkbox', role: 'switch', id } });
  input.checked = checked;
  input.addEventListener('change', () => {
    onChange(input.checked);
  });
  return h(
    'label',
    { class: 'switch', attrs: { for: id } },
    h('span', { class: 'switch__text' }, h('span', { text: label }), h('span', { class: 'switch__hint', text: hint })),
    input,
    h('span', { class: 'switch__track', attrs: { 'aria-hidden': 'true' } }),
  );
}

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/**
 * Everything on top of the canvas. Plain DOM, one warm accent, no framework: the UI
 * is small and has to stay out of the character's way.
 */
export class Ui {
  private readonly root: HTMLElement;
  private readonly cardLayer: HTMLElement;
  private readonly toastLayer: HTMLElement;
  private readonly sheetLayer: HTMLElement;
  private readonly tray: HTMLElement;
  private readonly fileInput: HTMLInputElement;
  private readonly folderInput: HTMLInputElement;
  private card: HTMLElement | null = null;
  private progressBar: HTMLElement | null = null;
  private progressLabel: HTMLElement | null = null;
  private progressTitle: HTMLElement | null = null;
  private sheet: { el: HTMLElement; close: () => void; kind: string } | null = null;
  private readonly micButton: HTMLButtonElement;
  private readonly faceButton: HTMLButtonElement;
  private micState: MicState = 'off';
  private trayTimer = 0;
  private readonly dropHint: HTMLElement;

  constructor(
    root: HTMLElement,
    private readonly handlers: UiHandlers,
  ) {
    this.root = root;
    this.fileInput = h('input', {
      class: 'visually-hidden',
      attrs: { type: 'file', multiple: true, tabindex: -1, 'aria-hidden': 'true' },
    });
    this.folderInput = h('input', {
      class: 'visually-hidden',
      attrs: { type: 'file', webkitdirectory: true, tabindex: -1, 'aria-hidden': 'true' },
    });
    for (const input of [this.fileInput, this.folderInput]) {
      input.addEventListener('change', () => {
        const files = Array.from(input.files ?? []).map((f) => ({ path: f.webkitRelativePath || f.name, blob: f }));
        input.value = '';
        if (files.length > 0) handlers.onFiles(files);
      });
    }

    this.cardLayer = h('div', { class: 'layer layer--card' });
    this.sheetLayer = h('div', { class: 'layer layer--sheet' });
    this.toastLayer = h('div', { class: 'toasts', attrs: { role: 'status', 'aria-live': 'polite' } });
    this.faceButton = this.trayButton('Face', 'face', () => {
      this.onExpressionsButton?.();
    }, 'Expressions');
    this.micButton = this.trayButton('Voice', 'mic', () => {
      this.onMicButton?.();
    }, 'Lip sync with your microphone');
    this.micButton.setAttribute('aria-pressed', 'false');
    this.micButton.append(h('span', { class: 'tray__live', attrs: { 'aria-hidden': 'true' } }));
    this.tray = h(
      'nav',
      { class: 'tray', attrs: { 'aria-label': 'Controls', 'data-hidden': 'true' } },
      this.faceButton,
      this.micButton,
      this.trayButton('Upload', 'upload', () => {
        this.openFilePicker();
      }),
      this.trayButton('Model', 'person', () => {
        this.onModelButton?.();
      }),
      this.trayButton('Settings', 'sliders', () => {
        this.onSettingsButton?.();
      }),
    );
    this.tray.addEventListener('pointerdown', () => {
      this.pokeTray();
    });
    this.tray.addEventListener('focusin', () => {
      this.pokeTray();
    });
    this.dropHint = h('div', { class: 'drop-hint', attrs: { 'aria-hidden': 'true' } }, h('div', { class: 'drop-hint__inner' }, icon('upload', 28), h('span', { text: 'Drop to bring her in' })));

    root.append(this.fileInput, this.folderInput, this.cardLayer, this.sheetLayer, this.toastLayer, this.tray, this.dropHint);
    this.installDrop();
  }

  /** Set by the app: open the model and settings sheets. */
  onModelButton: (() => void) | null = null;
  onSettingsButton: (() => void) | null = null;
  onExpressionsButton: (() => void) | null = null;
  onMicButton: (() => void) | null = null;

  openFilePicker(): void {
    this.fileInput.click();
  }

  private trayButton(label: string, name: IconName, onClick: () => void, aria = label): HTMLButtonElement {
    return h(
      'button',
      { class: 'tray__btn', attrs: { type: 'button', 'aria-label': aria }, on: { click: onClick } },
      icon(name),
      h('span', { class: 'tray__label', text: label }),
    );
  }

  // ── Cards ────────────────────────────────────────────────────────────────

  private async swapCard(next: HTMLElement | null): Promise<void> {
    const previous = this.card;
    this.card = next;
    if (!next?.classList.contains('card--loading')) {
      this.progressBar = null;
      this.progressLabel = null;
      this.progressTitle = null;
    }
    if (previous) {
      previous.dataset.state = 'leaving';
      void afterTransition(previous, 260).then(() => {
        previous.remove();
      });
    }
    if (next) {
      next.dataset.state = 'entering';
      this.cardLayer.append(next);
      await nextFrame();
      if (this.card === next) next.dataset.state = 'shown';
    }
  }

  showEmpty(): void {
    const canPickFolder = 'webkitdirectory' in HTMLInputElement.prototype && window.matchMedia('(pointer: fine)').matches;
    const card = h(
      'section',
      { class: 'card card--welcome', attrs: { 'aria-labelledby': 'welcome-title' } },
      h('div', { class: 'card__mark' }, icon('heart', 28)),
      h('h1', { class: 'card__title', attrs: { id: 'welcome-title' }, text: 'Bring your companion home' }),
      h('p', { class: 'card__body', text: 'Upload an MMD model and she’ll come to life here: breathing, blinking, and noticing you.' }),
      h(
        'div',
        { class: 'card__actions' },
        button('Upload model', { icon: 'upload', variant: 'primary', onClick: () => { this.openFilePicker(); } }),
        canPickFolder ? button('Choose a folder', { icon: 'folder', onClick: () => { this.folderInput.click(); } }) : null,
      ),
      h('p', { class: 'card__fine', text: 'A .zip with a .pmx and its textures works best. Everything stays on this device.' }),
    );
    this.setTrayAvailable(false);
    void this.swapCard(card);
  }

  showLoading(title: string): void {
    if (this.card?.classList.contains('card--loading')) {
      if (this.progressTitle) this.progressTitle.textContent = title;
      return;
    }
    this.progressTitle = h('h2', { class: 'card__title', text: title });
    this.progressBar = h('div', { class: 'progress__fill' });
    this.progressLabel = h('p', { class: 'progress__label', text: 'Opening…' });
    const card = h(
      'section',
      { class: 'card card--loading', attrs: { 'aria-busy': 'true' } },
      this.progressTitle,
      h('div', { class: 'progress', attrs: { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0 } }, this.progressBar),
      this.progressLabel,
    );
    void this.swapCard(card);
  }

  setProgress(fraction: number, label: string): void {
    const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
    if (this.progressBar) {
      this.progressBar.style.transform = `scaleX(${pct / 100})`;
      this.progressBar.parentElement?.setAttribute('aria-valuenow', String(pct));
    }
    if (this.progressLabel) this.progressLabel.textContent = label;
  }

  showError(error: KokoroError, canGoBack: boolean): void {
    const card = h(
      'section',
      { class: 'card card--error', attrs: { role: 'alert', 'data-code': error.code } },
      h('div', { class: 'card__mark card__mark--warn' }, icon('alert', 26)),
      h('h2', { class: 'card__title', text: error.title }),
      h('p', { class: 'card__body', text: error.hint }),
      error.detail ? h('details', { class: 'card__details' }, h('summary', { text: 'Details' }), h('p', { text: error.detail })) : null,
      h(
        'div',
        { class: 'card__actions' },
        button('Choose another file', { icon: 'upload', variant: 'primary', onClick: () => { this.openFilePicker(); } }),
        canGoBack ? button('Back', { onClick: () => { this.handlers.onDismissError(); } }) : null,
      ),
    );
    this.setTrayAvailable(false);
    void this.swapCard(card);
  }

  hideCard(): void {
    void this.swapCard(null);
  }

  // ── Sheets ───────────────────────────────────────────────────────────────

  private openSheet(
    title: string,
    subtitle: string | null,
    body: HTMLElement,
    onClose: () => void,
    options: { modal?: boolean; kind?: string; tools?: HTMLElement } = {},
  ): HTMLElement {
    const modal = options.modal ?? true;
    this.closeSheet();
    const close = (): void => {
      if (this.sheet?.el !== sheet) return;
      this.sheet = null;
      sheet.dataset.state = 'leaving';
      scrim.dataset.state = 'leaving';
      void afterTransition(sheet, 260).then(() => {
        sheet.remove();
        scrim.remove();
      });
      document.removeEventListener('keydown', onKey);
      onClose();
      this.pokeTray();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    // A non-modal sheet has no scrim: she stays live and tappable beside it.
    const scrim = h('div', { class: modal ? 'scrim' : 'scrim scrim--none', on: { click: close } });
    const heading = h('h2', { class: 'sheet__title', text: title, attrs: { id: 'sheet-title' } });
    const sheet = h(
      'section',
      {
        class: `sheet${options.kind ? ` sheet--${options.kind}` : ''}`,
        attrs: { role: 'dialog', 'aria-modal': modal ? 'true' : 'false', 'aria-labelledby': 'sheet-title' },
      },
      h(
        'header',
        { class: 'sheet__head' },
        h('div', {}, heading, subtitle !== null ? h('p', { class: 'sheet__subtitle', text: subtitle }) : null),
        h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Close' }, on: { click: close } }, icon('close', 22)),
      ),
      options.tools ? h('div', { class: 'sheet__tools' }, options.tools) : null,
      h('div', { class: 'sheet__body' }, body),
    );
    scrim.dataset.state = 'entering';
    sheet.dataset.state = 'entering';
    this.sheetLayer.append(scrim, sheet);
    document.addEventListener('keydown', onKey);
    this.sheet = { el: sheet, close, kind: options.kind ?? 'sheet' };
    void nextFrame().then(() => {
      scrim.dataset.state = 'shown';
      sheet.dataset.state = 'shown';
      if (modal) sheet.querySelector<HTMLElement>('button, [tabindex]')?.focus({ preventScroll: true });
    });
    return sheet;
  }

  closeSheet(): void {
    this.sheet?.close();
  }

  /** Which sheet is open ('model', 'settings', 'expressions'…), or null. */
  get openSheetKind(): string | null {
    return this.sheet?.kind ?? null;
  }

  /** "Which model?" when an upload holds several. Resolves null on cancel. */
  pickModel(candidates: readonly ModelCandidate[]): Promise<ModelCandidate | null> {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (value: ModelCandidate | null): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const list = h('ul', { class: 'picker' });
      for (const c of candidates) {
        const name = c.header?.name.trim() || stem(c.entry.path);
        const comment = c.header?.comment.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? '';
        const variant = c.variantOf ? `Shares most textures with ${basename(c.variantOf)}: probably an outfit variant.` : '';
        list.append(
          h(
            'li',
            {},
            h(
              'button',
              {
                class: 'picker__row',
                attrs: { type: 'button' },
                on: {
                  click: () => {
                    settle(c);
                    this.closeSheet();
                  },
                },
              },
              h(
                'span',
                { class: 'picker__text' },
                h('span', { class: 'picker__name', text: name }),
                h('span', { class: 'picker__path', text: c.entry.path }),
                comment ? h('span', { class: 'picker__comment', text: comment }) : null,
                h('span', { class: 'picker__meta', text: [c.header ? count(c.header.vertexCount, 'vertex', 'vertices') : 'Header unreadable', variant].filter(Boolean).join(' · ') }),
              ),
              icon('chevron', 20),
            ),
          ),
        );
      }
      this.openSheet('Which model?', `This upload has ${candidates.length} models.`, list, () => {
        settle(null);
      });
    });
  }

  showModelSheet(info: ModelSheetInfo): void {
    const missing = info.textures.missing;
    const body = h(
      'div',
      { class: 'model-info' },
      info.englishName && info.englishName !== info.name ? h('p', { class: 'model-info__en', text: info.englishName }) : null,
      h(
        'dl',
        { class: 'facts' },
        h('dt', { text: 'File' }),
        h('dd', { text: info.file }),
        h('dt', { text: 'Vertices' }),
        h('dd', { text: info.vertices.toLocaleString() }),
        h('dt', { text: 'Textures' }),
        h('dd', { text: missing.length === 0 ? `${info.textures.resolved} found` : `${info.textures.resolved} found, ${missing.length} missing (${missing.join(', ')})` }),
      ),
      h(
        'section',
        { class: 'caps', attrs: { 'aria-label': 'What she can do' } },
        h('h3', { text: 'What she can do' }),
        h(
          'ul',
          { class: 'caps__list' },
          ...info.capabilities.map((c) =>
            h(
              'li',
              { class: `caps__row${c.ok ? '' : ' caps__row--degraded'}` },
              icon(c.ok ? 'check' : 'info', 18),
              h('span', { class: 'caps__text' }, h('span', { class: 'caps__label', text: c.label }), h('span', { class: 'caps__detail', text: c.detail })),
            ),
          ),
        ),
        info.chains.length > 0
          ? h('details', { class: 'card__details' }, h('summary', { text: `Hair and ribbon chains (${info.chains.length})` }), h('ul', { class: 'diag' }, ...info.chains.map((c) => h('li', { text: c }))))
          : null,
      ),
      info.comment.trim() ? h('div', { class: 'model-info__credits' }, h('h3', { text: 'From the author' }), h('p', { class: 'credits', text: info.comment.trim() })) : null,
      info.diagnostics.length > 0
        ? h('details', { class: 'card__details' }, h('summary', { text: `Details (${info.diagnostics.length})` }), h('ul', { class: 'diag' }, ...info.diagnostics.map((d) => h('li', { text: d }))))
        : null,
    );
    this.openSheet(info.name, null, body, () => undefined, { kind: 'model' });
  }

  showSettingsSheet(info: SettingsInfo): void {
    const body = h(
      'div',
      { class: 'settings' },
      switchRow('physics-switch', 'Hair and cloth motion', info.physicsHint, info.physicsOn, (on) => {
        this.handlers.onPhysicsChange(on);
      }),
      switchRow('remember-switch', 'Remember her on this device', info.remembered ? 'Saved locally. Nothing is uploaded.' : 'Stored only in this browser.', info.rememberOn, (on) => {
        this.handlers.onRememberChange(on);
      }),
      info.remembered
        ? button('Forget her on this device', {
            icon: 'trash',
            variant: 'danger',
            onClick: () => {
              this.handlers.onForget();
              this.closeSheet();
            },
          })
        : null,
    );
    this.openSheet('Settings', null, body, () => undefined, { kind: 'settings' });
  }

  /**
   * The expression panel (DESIGN §7.9): every morph, grouped by the panel its author
   * filed it under. Tapping a name previews it; the slider holds it. Non-modal, so
   * her face stays in view and she can still be tapped.
   */
  showExpressionSheet(rows: readonly ExpressionRow[], handlers: ExpressionHandlers): void {
    const sliders = new Map<number, HTMLInputElement>();
    const items: { row: ExpressionRow; el: HTMLElement; text: string }[] = [];
    let subtitle: HTMLElement | null = null;
    const clearButton = button('Clear all', {
      variant: 'quiet',
      onClick: () => {
        handlers.clear();
        for (const [, input] of sliders) setSlider(input, 0);
        refresh();
      },
    });
    clearButton.classList.add('expr-tools__clear');

    const pinnedCount = (): number => [...sliders.values()].filter((i) => Number(i.value) > 0).length;
    const refresh = (): void => {
      const n = pinnedCount();
      clearButton.disabled = n === 0;
      if (subtitle) subtitle.textContent = n > 0 ? `${n} held · tap a name to preview` : 'Tap a name to preview, slide to hold it.';
      this.faceButton.dataset.pinned = String(n > 0);
    };
    const setSlider = (input: HTMLInputElement, value: number): void => {
      input.value = String(Math.round(value * 100));
      input.style.setProperty('--fill', `${input.value}%`);
      input.setAttribute('aria-valuetext', `${input.value} percent`);
      input.closest('.expr')?.toggleAttribute('data-pinned', value > 0);
    };

    const groups = h('div', { class: 'expr-groups' });
    for (const [panel, title] of PANEL_TITLES) {
      const inPanel = rows.filter((r) => (r.panel === 'system' ? 'other' : r.panel) === panel);
      if (inPanel.length === 0) continue;
      const list = h('ul', { class: 'expr-list' });
      for (const row of inPanel) {
        const input = h('input', {
          class: 'expr__slider',
          attrs: { type: 'range', min: 0, max: 100, step: 1, 'aria-label': `Hold ${row.name}` },
        });
        input.addEventListener('input', () => {
          setSlider(input, Number(input.value) / 100);
          handlers.pin(row.index, Number(input.value) / 100);
          refresh();
        });
        sliders.set(row.index, input);
        const english = row.englishName && row.englishName !== row.name ? row.englishName : '';
        const sub = [english, row.kind].filter(Boolean).join(' · ');
        const el = h(
          'li',
          { class: 'expr', attrs: { 'data-morph': row.index } },
          h(
            'button',
            {
              class: 'expr__name',
              attrs: { type: 'button', 'aria-label': `Preview ${row.name}` },
              on: {
                click: () => {
                  handlers.preview(row.index);
                  el.dataset.flash = 'on';
                  window.setTimeout(() => {
                    delete el.dataset.flash;
                  }, 900);
                },
              },
            },
            h('span', { class: 'expr__jp', text: row.name }),
            sub || row.role
              ? h('span', { class: 'expr__sub' }, sub, sub && row.role ? ' · ' : '', row.role ? h('span', { class: 'expr__role', text: row.role }) : null)
              : null,
          ),
          input,
        );
        setSlider(input, row.pinned);
        list.append(el);
        items.push({ row, el, text: [row.name, row.englishName, row.role ?? '', row.kind ?? ''].join(' ').toLowerCase() });
      }
      groups.append(h('section', { class: 'expr-group' }, h('h3', { class: 'expr-group__title' }, h('span', { text: title }), h('span', { class: 'expr-group__count', text: String(inPanel.length) })), list));
    }

    const empty = h('p', { class: 'expr-empty', attrs: { hidden: true } });
    const search = h('input', {
      class: 'search__input',
      attrs: { type: 'search', 'aria-label': 'Search expressions', placeholder: 'Search', autocomplete: 'off', spellcheck: 'false' },
    });
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      let shown = 0;
      for (const item of items) {
        const match = q === '' || item.text.includes(q);
        item.el.hidden = !match;
        if (match) shown++;
      }
      for (const group of groups.querySelectorAll<HTMLElement>('.expr-group')) {
        group.hidden = !group.querySelector('.expr:not([hidden])');
      }
      empty.hidden = shown > 0;
      empty.textContent = shown > 0 ? '' : `Nothing called “${search.value.trim()}”.`;
    });

    const body = h(
      'div',
      { class: 'expressions' },
      rows.length === 0 ? h('p', { class: 'expr-empty', text: 'This model has no expression morphs.' }) : groups,
      empty,
    );
    // The search row sits outside the scrolling list (not sticky inside it): a sticky
    // opaque bar confuses some compositors into hiding part of the canvas behind.
    const tools = h('div', { class: 'expr-tools' }, h('label', { class: 'search' }, icon('search', 18), search), clearButton);
    const sheet = this.openSheet('Expressions', '', body, () => {
      handlers.close();
    }, { modal: false, kind: 'expressions', tools });
    subtitle = sheet.querySelector('.sheet__subtitle');
    refresh();
  }

  // ── Microphone ───────────────────────────────────────────────────────────

  setMicState(state: MicState): void {
    this.micState = state;
    const b = this.micButton;
    b.dataset.state = state;
    b.setAttribute('aria-pressed', String(state === 'live'));
    const label = b.querySelector('.tray__label');
    if (label) label.textContent = state === 'live' ? 'Live' : state === 'starting' ? 'Asking' : 'Voice';
    b.setAttribute('aria-label', state === 'live' ? 'Stop lip sync (microphone on)' : 'Lip sync with your microphone');
    if (state !== 'off') this.pokeTray();
    else b.style.removeProperty('--level');
  }

  /** Voice level 0…1 for the live dot. */
  setMicLevel(level: number): void {
    this.micButton.style.setProperty('--level', level.toFixed(2));
  }

  // ── Toasts ───────────────────────────────────────────────────────────────

  toast(message: string, tone: ToastTone = 'info', ms = tone === 'warn' ? 7000 : 4500): void {
    const el = h(
      'div',
      { class: `toast toast--${tone}` },
      icon(tone === 'warn' ? 'alert' : 'check', 18),
      h('span', { class: 'toast__text', text: message }),
      h('button', { class: 'icon-btn icon-btn--small', attrs: { type: 'button', 'aria-label': 'Dismiss' }, on: { click: () => { dismiss(); } } }, icon('close', 16)),
    );
    let gone = false;
    const dismiss = (): void => {
      if (gone) return;
      gone = true;
      el.dataset.state = 'leaving';
      void afterTransition(el, 260).then(() => {
        el.remove();
      });
    };
    el.dataset.state = 'entering';
    this.toastLayer.append(el);
    void nextFrame().then(() => {
      if (!gone) el.dataset.state = 'shown';
    });
    window.setTimeout(dismiss, ms);
  }

  // ── Tray ─────────────────────────────────────────────────────────────────

  setTrayAvailable(on: boolean): void {
    this.tray.dataset.available = String(on);
    if (on) this.pokeTray();
    else this.tray.dataset.hidden = 'true';
  }

  /** Shows the tray and restarts its idle timer. */
  pokeTray(): void {
    if (this.tray.dataset.available !== 'true') return;
    this.tray.dataset.hidden = 'false';
    window.clearTimeout(this.trayTimer);
    this.trayTimer = window.setTimeout(() => {
      // While the microphone is live the tray stays up, so its indicator is always visible.
      if (this.sheet || this.micState !== 'off' || this.tray.contains(document.activeElement)) {
        this.pokeTray();
        return;
      }
      this.tray.dataset.hidden = 'true';
    }, TRAY_IDLE_MS);
  }

  // ── Drag and drop (desktop) ──────────────────────────────────────────────

  private installDrop(): void {
    let depth = 0;
    const hasFiles = (event: DragEvent): boolean => Array.from(event.dataTransfer?.types ?? []).includes('Files');
    window.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      depth++;
      this.dropHint.dataset.state = 'shown';
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) delete this.dropHint.dataset.state;
    });
    window.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      delete this.dropHint.dataset.state;
      const transfer = event.dataTransfer;
      if (!transfer) return;
      void filesFromDrop(transfer).then((files) => {
        if (files.length > 0) this.handlers.onFiles(files);
      });
    });
  }

  get element(): HTMLElement {
    return this.root;
  }
}
