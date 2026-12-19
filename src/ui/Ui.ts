import type { UploadFile } from '../loading/archive';
import type { KokoroError } from '../loading/errors';
import type { ModelCandidate } from '../loading/loadModel';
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

type ToastTone = 'info' | 'warn';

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
  private sheet: { el: HTMLElement; close: () => void } | null = null;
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
    this.tray = h(
      'nav',
      { class: 'tray', attrs: { 'aria-label': 'Controls', 'data-hidden': 'true' } },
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

  openFilePicker(): void {
    this.fileInput.click();
  }

  private trayButton(label: string, name: IconName, onClick: () => void): HTMLButtonElement {
    return h(
      'button',
      { class: 'tray__btn', attrs: { type: 'button', 'aria-label': label }, on: { click: onClick } },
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

  private openSheet(title: string, subtitle: string | null, body: HTMLElement, onClose: () => void): void {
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
    const scrim = h('div', { class: 'scrim', on: { click: close } });
    const heading = h('h2', { class: 'sheet__title', text: title, attrs: { id: 'sheet-title' } });
    const sheet = h(
      'section',
      { class: 'sheet', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sheet-title' } },
      h(
        'header',
        { class: 'sheet__head' },
        h('div', {}, heading, subtitle ? h('p', { class: 'sheet__subtitle', text: subtitle }) : null),
        h('button', { class: 'icon-btn', attrs: { type: 'button', 'aria-label': 'Close' }, on: { click: close } }, icon('close', 22)),
      ),
      h('div', { class: 'sheet__body' }, body),
    );
    scrim.dataset.state = 'entering';
    sheet.dataset.state = 'entering';
    this.sheetLayer.append(scrim, sheet);
    document.addEventListener('keydown', onKey);
    this.sheet = { el: sheet, close };
    void nextFrame().then(() => {
      scrim.dataset.state = 'shown';
      sheet.dataset.state = 'shown';
      sheet.querySelector<HTMLElement>('button, [tabindex]')?.focus({ preventScroll: true });
    });
  }

  closeSheet(): void {
    this.sheet?.close();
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
    this.openSheet(info.name, null, body, () => undefined);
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
    this.openSheet('Settings', null, body, () => undefined);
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
      if (this.sheet || this.tray.contains(document.activeElement)) {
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
