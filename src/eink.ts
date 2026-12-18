import { el, setText, icon, button, connected, emitError, type Hass, type Entity } from './types';
import css from './eink.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };

/**
 * Card for the BLOOMIN8 E-Ink Canvas: the photo on screen, battery, next photo,
 * and a settings sheet for sleep and wake behaviour, clearing the screen and restarting.
 */
export interface EinkConfig {
  type?: string;
  /** The part the canvas's entity names share, e.g. "living_room_living_room". */
  prefix: string;
  /** Name shown on the card. */
  name?: string;
  /** A script (e.g. "script.civitai_random_image") that puts a new random image on the canvas. Adds a Random button when set. */
  random_script?: string;
  /** A timestamp sensor (e.g. "sensor.canvas_next_change_from") with the earliest time the next presence-triggered image change can happen. Shown under the name when set. */
  next_change_entity?: string;
}

/** Battery dot: red below 20%, yellow up to 40%, green above that. */
export function batteryLevel(value: number) {
  if (!Number.isFinite(value)) return 'unknown';
  if (value < 20) return 'red';
  if (value <= 40) return 'yellow';
  return 'green';
}

const SETTINGS: [string, string][] = [
  ['sleep_duration', 'Sleep duration'],
  ['max_idle_time', 'Max idle time'],
  ['wake_sensitivity', 'Wake sensitivity'],
];
const CONFIRM_MS = 4000;
/** supported_features bit for next track. */
const NEXT_TRACK = 32;

function ago(date: Date) {
  const minutes = Math.round((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

function capitalise(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function numberOf(state?: string) {
  if (state === undefined || state === 'unknown' || state === 'unavailable' || state === '') return NaN;
  return Number(state);
}

export class FlatwhiteEinkCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: EinkConfig = { prefix: '' };
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private selects: { suffix: string; select: HTMLSelectElement }[] = [];
  private sheet?: HTMLDialogElement;
  private busy = false;
  /** True while the random-image script is running (it fetches and uploads, so it can take a few seconds). */
  private fetching = false;
  private armed = '';
  private armTimer?: ReturnType<typeof setTimeout>;
  private advance?: { from: string; timer: ReturnType<typeof setTimeout> };
  private playlistOptions: { name: string; id: string; thumbs: string[] }[] = [];
  private playlistLoad?: Promise<void>;
  private playlistMediaEntity = '';
  private imageOptions: { title: string; folder: string; id: string; thumbnail?: string }[] = [];
  private imageLoad?: Promise<void>;
  /** The last photo URL the canvas reported, kept while HA reconnects so the frame doesn't flash the placeholder. */
  private lastPicture = '';
  private outsidePlaylistListener = (event: PointerEvent) => {
    const path = event.composedPath();
    const inside = [this.nodes.playlistControl, this.nodes.imageControl, this.nodes.imageMenu, this.nodes.playlistMenu, this.nodes.menuLayer]
      .some((node) => !!node && path.includes(node));
    if (!inside) this.closeMenus();
  };

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.applyAppearance(); }

  setConfig(config: EinkConfig) {
    if (!config.prefix) throw new Error('Set the canvas prefix, e.g. "living_room_living_room".');
    this.config = { ...config };
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  connectedCallback() {
    this.build();
    document.addEventListener('pointerdown', this.outsidePlaylistListener);
    this.update();
  }
  disconnectedCallback() {
    if (this.armTimer) clearTimeout(this.armTimer);
    if (this.advance) clearTimeout(this.advance.timer);
    document.removeEventListener('pointerdown', this.outsidePlaylistListener);
  }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: 12, rows: 6, min_columns: 6, min_rows: 4 }; }

  private entityId(domain: string, suffix = '') {
    return `${domain}.${this.config.prefix}${suffix ? '_' + suffix : ''}`;
  }
  private e(domain: string, suffix = ''): Entity | undefined {
    return this.data?.states[this.entityId(domain, suffix)];
  }

  private applyAppearance() {
    const card = this.nodes.card;
    if (!card) return;
    const dark = this.getAttribute('appearance') === 'dark';
    card.classList.toggle('dark', dark);
    card.classList.toggle('light', !dark);
    const host = this.nodes.sheetHost;
    host?.classList.toggle('dark', dark);
    host?.classList.toggle('light', !dark);
  }

  private build() {
    if (this.nodes.card || !this.config.prefix) return;
    const style = el('style');
    style.textContent = css + glass;
    const card = el('article', 'eink light');
    this.nodes.card = card;

    // The canvas in a frame, shaped like the real 3:4 screen.
    // The stage takes the space the grid gives it and sizes the frame inside it, so the frame never adds height to the card.
    const stage = el('div', 'stage');
    const frame = el('div', 'frame');
    const shot = el('img', 'shot');
    shot.alt = '';
    const fallback = el('span', 'shot-fallback');
    fallback.append(icon('mdi:image-frame'));
    frame.append(shot, fallback);
    stage.append(frame);
    this.nodes.shot = shot;
    this.nodes.fallback = fallback;

    // Name, status and the next photo.
    const info = el('div', 'info');
    const top = el('div', 'info-top');
    const titles = el('div', 'titles');
    this.nodes.name = el('h2');
    this.nodes.status = el('p', 'status');
    this.nodes.detail = el('p', 'detail');
    this.nodes.nextChange = el('p', 'detail next-change');
    titles.append(this.nodes.name, this.nodes.nextChange, this.nodes.status, this.nodes.detail);
    top.append(titles);
    this.nodes.next = el('button', 'next-button');
    (this.nodes.next as HTMLButtonElement).type = 'button';
    this.nodes.next.append(icon('mdi:skip-next'), el('span', '', 'Next photo'));
    this.nodes.next.addEventListener('click', () => void this.nextPhoto());
    // The wrapper animates in and out, so the photo gives up or gets back the space as the button appears.
    const nextWrap = el('div', 'next-wrap');
    const playlistControl = el('div', 'playlist-control');
    this.nodes.playlistControl = playlistControl;
    this.nodes.playlist = el('button', 'playlist-button');
    (this.nodes.playlist as HTMLButtonElement).type = 'button';
    this.nodes.playlist.append(icon('mdi:playlist-play'), el('span', 'playlist-label', 'Playlist'));
    this.nodes.playlist.addEventListener('click', () => {
      if (!this.nodes.playlistMenu.classList.contains('closed')) this.closeMenus();
      else this.openMenu('playlist');
    });
    this.nodes.playlistMenu = el('div', 'playlist-menu closed');
    playlistControl.append(this.nodes.playlist);
    const imageControl = el('div', 'image-control');
    this.nodes.imageControl = imageControl;
    this.nodes.image = el('button', 'image-button');
    (this.nodes.image as HTMLButtonElement).type = 'button';
    this.nodes.image.append(icon('mdi:image'), el('span', 'image-label', 'Image'));
    this.nodes.image.addEventListener('click', () => {
      if (!this.nodes.imageMenu.classList.contains('closed')) this.closeMenus();
      else this.openMenu('image');
    });
    this.nodes.imageMenu = el('div', 'image-menu closed');
    imageControl.append(this.nodes.image);
    // Random: runs the configured script, which fetches an image and uploads it. Only built when `random_script` is set.
    if (this.config.random_script) {
      this.nodes.random = el('button', 'random-button');
      (this.nodes.random as HTMLButtonElement).type = 'button';
      this.nodes.random.title = 'Random image';
      this.nodes.random.setAttribute('aria-label', 'Random image');
      this.nodes.random.append(icon('mdi:dice-multiple'), el('span', 'random-label', 'Random'));
      this.nodes.random.addEventListener('click', () => void this.randomPhoto());
      const randomControl = el('div', 'random-control');
      randomControl.append(this.nodes.random);
      nextWrap.append(imageControl, playlistControl, randomControl, this.nodes.next);
    } else {
      nextWrap.append(imageControl, playlistControl, this.nodes.next);
    }
    this.nodes.nextWrap = nextWrap;
    info.append(top, nextWrap);
    // Battery: one dot and a label.
    const battery = el('footer', 'battery');
    battery.setAttribute('aria-label', 'Battery');
    this.nodes.battery = battery;
    this.nodes.dot = el('span', 'dot');
    this.nodes.dot.setAttribute('aria-hidden', 'true');
    const indicator = el('span', 'indicator');
    this.nodes.batteryLabel = el('span', '', 'Battery');
    indicator.append(this.nodes.dot, this.nodes.batteryLabel);
    battery.append(indicator);

    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    this.nodes.error.hidden = true;

    // Settings sheet: the three sleep and wake choices, then clear screen and restart.
    const sheet = el('dialog') as HTMLDialogElement;
    this.sheet = sheet;
    sheet.setAttribute('aria-label', 'Canvas settings');
    const sheetHeader = el('div', 'sheet-header');
    sheetHeader.append(el('h3', '', 'Canvas settings'), button('Close settings', 'mdi:close', () => sheet.close()));
    sheet.append(sheetHeader);
    for (const [suffix, label] of SETTINGS) {
      const wrap = el('label');
      wrap.append(el('span', '', label));
      const select = el('select') as HTMLSelectElement;
      select.setAttribute('aria-label', label);
      select.addEventListener('change', () => void this.call('select', 'select_option', this.entityId('select', suffix), { option: select.value }));
      this.selects.push({ suffix, select });
      wrap.append(select);
      sheet.append(wrap);
    }
    const actions = el('div', 'sheet-actions');
    this.nodes.clear = el('button', 'secondary');
    (this.nodes.clear as HTMLButtonElement).type = 'button';
    this.nodes.clear.addEventListener('click', () => this.confirm('clear', () => void this.call('button', 'press', this.entityId('button', 'clear_screen'))));
    this.nodes.restart = el('button', 'secondary');
    (this.nodes.restart as HTMLButtonElement).type = 'button';
    this.nodes.restart.addEventListener('click', () => this.confirm('restart', () => void this.call('button', 'press', this.entityId('button', 'reboot'))));
    actions.append(this.nodes.clear, this.nodes.restart);
    sheet.append(actions, el('p', 'sheet-note', 'Clearing the screen removes the photo it\'s showing.'));
    sheet.addEventListener('click', (event) => {
      const r = sheet.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) sheet.close();
    });

    // The sheet sits beside the card, not inside it (as on the coffee card), so the card's
    // backdrop-filter doesn't wrap it. The wrapper carries the theme class for the sheet.
    card.append(stage, info, battery, this.nodes.error);
    const sheetHost = el('div', 'sheet-host');
    this.nodes.sheetHost = sheetHost;
    // The pickers live in a layer over the card inside the same host, so they scroll and resize with the card.
    const menuLayer = el('div', 'menu-layer');
    this.nodes.menuLayer = menuLayer;
    menuLayer.append(el('div', 'menu-blur'), this.nodes.imageMenu, this.nodes.playlistMenu);
    sheetHost.append(menuLayer, sheet);
    this.root.replaceChildren(style, card, sheetHost);
    this.applyAppearance();
  }

  private positionMenu(menu: HTMLElement, control: HTMLElement) {
    const rect = control.getBoundingClientRect();
    const cardRect = this.nodes.card.getBoundingClientRect();
    const width = Math.min(450, cardRect.width - 24);
    const left = Math.min(Math.max(rect.left - cardRect.left, 12), Math.max(12, cardRect.width - width - 12));
    menu.style.width = `${width}px`;
    menu.style.height = `${cardRect.height - 24}px`;
    menu.style.maxHeight = `${cardRect.height - 24}px`;
    menu.style.setProperty('--menu-left', `${left}px`);
    menu.style.setProperty('--menu-top', '12px');
  }

  /** Opens the image grid or the playlist list straight away, over the card. */
  private openMenu(kind: 'image' | 'playlist') {
    this.closeMenus();
    const image = kind === 'image';
    const menu = image ? this.nodes.imageMenu : this.nodes.playlistMenu;
    if (!menu.childElementCount) menu.append(el('p', 'menu-empty', 'Loading…'));
    if (image) void this.loadImages(); else void this.loadPlaylists();
    this.nodes.menuLayer.classList.add('open');
    this.positionMenu(menu, image ? this.nodes.imageControl : this.nodes.playlistControl);
    menu.classList.remove('closed');
    (image ? this.nodes.image : this.nodes.playlist).classList.add('open');
    this.nodes.card.classList.add(`${kind}-open`);
  }

  private closeMenus() {
    if (!this.nodes.card) return;
    this.nodes.imageMenu?.classList.add('closed');
    this.nodes.playlistMenu?.classList.add('closed');
    this.nodes.image?.classList.remove('open');
    this.nodes.playlist?.classList.remove('open');
    this.nodes.card.classList.remove('image-open', 'playlist-open');
    this.removePortalAfterClose();
  }

  private async call(domain: string, service: string, entityId: string, data: Record<string, unknown> = {}): Promise<boolean> {
    if (this.busy || !this.data) return false;
    this.busy = true;
    this.setError('');
    this.update();
    try {
      await this.data.callService(domain, service, { entity_id: entityId, ...data });
      return true;
    } catch (err) {
      const message = `The canvas didn't respond: ${(err as Error)?.message || 'try again'}`;
      this.setError(message);
      emitError(this, message);
      return false;
    } finally {
      this.busy = false;
      this.update();
    }
  }

  /** The first tap arms the button for a few seconds; the second tap runs the action. */
  private confirm(key: string, action: () => void) {
    if (this.armed === key) {
      this.armed = '';
      if (this.armTimer) clearTimeout(this.armTimer);
      action();
      return;
    }
    this.armed = key;
    if (this.armTimer) clearTimeout(this.armTimer);
    this.armTimer = setTimeout(() => { this.armed = ''; this.update(); }, CONFIRM_MS);
    this.update();
  }

  /** Next photo: the button stays off until the canvas reports a new image, or 20 seconds have passed. */
  private async nextPhoto() {
    if (this.advance) return;
    const from = this.imageStamp();
    if (!(await this.call('media_player', 'media_next_track', this.entityId('media_player')))) return;
    this.advance = {
      from,
      timer: setTimeout(() => {
        this.advance = undefined;
        this.update();
      }, 20000),
    };
    this.update();
  }

  /** Random image: runs the script and waits for it to finish. The service call returns once the script has run. */
  private async randomPhoto() {
    const script = this.config.random_script;
    if (!script || this.fetching || this.busy || !this.data) return;
    this.fetching = true;
    this.setError('');
    this.update();
    try {
      await this.data.callService('script', script.replace(/^script\./, ''), {});
    } catch (err) {
      const message = `Couldn't get a random image: ${(err as Error)?.message || 'try again'}`;
      this.setError(message);
      emitError(this, message);
    } finally {
      this.fetching = false;
      this.update();
    }
  }

  private async loadPlaylists() {
    if (!this.data?.callWS) return;
    const mediaEntity = this.entityId('media_player');
    if (this.playlistMediaEntity !== mediaEntity) {
      this.playlistMediaEntity = mediaEntity;
      this.playlistOptions = [];
    }
    if (this.playlistLoad) return this.playlistLoad;
    const browse = (id: string) => this.data?.callWS?.({
      type: 'media_player/browse_media',
      entity_id: mediaEntity,
      media_content_id: id,
      media_content_type: '',
    });
    type Item = { title?: string; media_content_id?: string; thumbnail?: string };
    this.playlistLoad = (async () => {
      try {
        const result = await browse('playlists');
        const children = (result?.children ?? []) as Item[];
        this.playlistOptions = children
          .map((item) => ({
            name: item.media_content_id?.startsWith('playlist:') ? item.media_content_id.slice('playlist:'.length) : item.title || '',
            id: item.media_content_id || '',
            thumbs: item.thumbnail ? [item.thumbnail] : [],
          }))
          .filter((item) => !!item.name);
        this.updatePlaylistMenu();
        // Two photos per playlist, from the playlist's own contents.
        await Promise.all(this.playlistOptions.map(async (option) => {
          try {
            const inner = await browse(option.id || `playlist:${option.name}`);
            const thumbs = ((inner?.children ?? []) as Item[]).map((item) => item.thumbnail).filter((t): t is string => !!t).slice(0, 2);
            if (thumbs.length) option.thumbs = thumbs;
          } catch { /* keep the playlist's own thumbnail, if any */ }
        }));
      } catch {
        this.playlistOptions = [];
      } finally {
        this.playlistLoad = undefined;
        this.updatePlaylistMenu();
      }
    })();
    return this.playlistLoad;
  }

  private updatePlaylistMenu() {
    const menu = this.nodes.playlistMenu;
    if (!menu) return;
    menu.replaceChildren(...(this.playlistOptions.length ? this.playlistOptions.map((playlist) => {
      const row = el('button', 'playlist-row') as HTMLButtonElement;
      row.type = 'button';
      const thumbs = el('span', 'playlist-thumbs');
      for (let i = 0; i < 2; i++) {
        const src = playlist.thumbs[i];
        if (src) {
          const img = el('img', 'playlist-thumb') as HTMLImageElement;
          img.src = src;
          img.alt = '';
          thumbs.append(img);
        } else {
          const blank = el('span', 'playlist-thumb blank');
          blank.append(icon('mdi:image'));
          thumbs.append(blank);
        }
      }
      row.append(thumbs, el('span', 'playlist-name', playlist.name));
      row.addEventListener('click', () => {
        void this.playPlaylist(playlist.name);
        this.closeMenus();
      });
      return row;
    }) : [el('p', 'menu-empty', 'No playlists available')]));
  }

  private async playPlaylist(name: string) {
    await this.call('media_player', 'play_media', this.entityId('media_player'), {
      media_content_type: 'playlist',
      media_content_id: `playlist:${name}`,
    });
  }

  private async loadImages() {
    if (!this.data?.callWS || this.imageLoad) return this.imageLoad;
    const mediaEntity = this.entityId('media_player');
    this.imageLoad = (async () => {
      try {
        const root = await this.data?.callWS?.({
          type: 'media_player/browse_media',
          entity_id: mediaEntity,
          media_content_id: 'device_galleries',
          media_content_type: '',
        });
        const galleries = ((root?.children ?? []) as { title?: string; media_content_id?: string }[])
          .filter((item) => item.media_content_id?.startsWith('gallery:'));
        const browsed = await Promise.all(galleries.map((gallery) => this.data?.callWS?.({
          type: 'media_player/browse_media',
          entity_id: mediaEntity,
          media_content_id: gallery.media_content_id,
          media_content_type: '',
        })));
        this.imageOptions = browsed.flatMap((gallery, index) =>
          ((gallery?.children ?? []) as { title?: string; media_content_id?: string; thumbnail?: string }[])
            .filter((item) => !!item.media_content_id)
            .map((item) => ({
              title: item.title || '',
              folder: galleries[index].title || galleries[index].media_content_id?.slice('gallery:'.length) || '',
              id: item.media_content_id!,
              thumbnail: item.thumbnail,
            })),
        );
      } catch {
        this.imageOptions = [];
      } finally {
        this.imageLoad = undefined;
        this.updateImageMenu();
      }
    })();
    return this.imageLoad;
  }

  private updateImageMenu() {
    const menu = this.nodes.imageMenu;
    if (!menu) return;
    menu.replaceChildren(...(this.imageOptions.length ? this.imageOptions.map((image) => {
      const option = el('button', 'image-grid-option') as HTMLButtonElement;
      option.type = 'button';
      option.title = image.folder;
      option.setAttribute('aria-label', image.folder || 'Image');
      if (image.thumbnail) {
        const preview = el('img', 'grid-preview') as HTMLImageElement;
        preview.src = image.thumbnail;
        preview.alt = '';
        option.append(preview);
      } else {
        option.append(icon('mdi:image'));
      }
      option.addEventListener('click', () => {
        void this.showImage(image.id);
        this.closeMenus();
      });
      return option;
    }) : [el('p', 'menu-empty', 'No images available')]));
  }

  private async showImage(id: string) {
    await this.call('media_player', 'play_media', this.entityId('media_player'), {
      media_content_type: 'image/jpeg',
      media_content_id: id,
    });
  }

  private removePortalAfterClose() {
    if (this.nodes.imageMenu?.classList.contains('closed') && this.nodes.playlistMenu?.classList.contains('closed')) {
      this.nodes.menuLayer?.classList.remove('open');
    }
  }

  /** When the canvas last changed its image (the bloomin8_last_image_advance helper). */
  private imageStamp() {
    return this.data?.states['input_datetime.bloomin8_last_image_advance']?.state ?? '';
  }

  private setError(message: string) {
    setText(this.nodes.error, message);
    this.nodes.error.hidden = !message;
  }

  /** "Next change from 21:40" from the configured timestamp sensor; empty when not configured or unknown. */
  private nextChangeText() {
    const id = this.config.next_change_entity;
    const value = id ? this.data?.states[id]?.state : undefined;
    if (!value || value === 'unknown' || value === 'unavailable') return '';
    const when = new Date(value);
    if (Number.isNaN(when.getTime())) return '';
    if (when.getTime() <= Date.now()) return 'Changes on next presence';
    const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const sameDay = when.toDateString() === new Date().toDateString();
    return `Next change from ${sameDay ? time : `${when.toLocaleDateString([], { weekday: 'short' })} ${time}`}`;
  }

  private update() {
    this.applyAppearance(); // re-check the theme on every update, as the other cards do
    if (!this.nodes.card || !this.data) return;
    const n = this.nodes;
    if (this.advance && this.imageStamp() !== this.advance.from) {
      clearTimeout(this.advance.timer);
      this.advance = undefined;
    }
    const live = connected(this.data);
    const media = this.e('media_player');
    const state = media?.state;
    const available = live && !!state && state !== 'unknown' && state !== 'unavailable';
    const asleep = state === 'off' || state === 'standby';

    const updated = this.e('sensor', 'last_update')?.state;
    const updatedDate = updated ? new Date(updated) : undefined;
    const updatedText = updatedDate && !Number.isNaN(updatedDate.getTime()) ? `Updated ${ago(updatedDate)}` : '';
    const playlist = media?.attributes.media_playlist as string | undefined;

    setText(n.name, this.config.name || 'E-ink canvas');
    setText(n.nextChange, this.nextChangeText());
    n.nextChange.hidden = !n.nextChange.textContent;
    const statusText = !live ? 'Home Assistant is disconnected'
      : !available ? 'Unavailable'
      : asleep ? 'Sleeping'
      : '';
    setText(n.status, statusText);
    n.status.hidden = !statusText;
    setText(n.detail, [playlist ? `From ${playlist}` : '', playlist && available ? updatedText : ''].filter(Boolean).join(' · '));
    n.detail.hidden = !n.detail.textContent;
    n.card.classList.toggle('has-playlist', !!playlist);
    n.card.classList.toggle('has-info', !n.status.hidden);

    // While HA reconnects the states are briefly missing; keep showing the last photo instead of the placeholder.
    const reported = available ? (media?.attributes.entity_picture as string | undefined) : undefined;
    if (reported) this.lastPicture = reported;
    else if (available) this.lastPicture = '';
    const picture = reported || this.lastPicture;
    const shot = n.shot as HTMLImageElement;
    shot.hidden = !picture;
    if (picture && shot.getAttribute('src') !== picture) shot.src = picture;
    n.fallback.hidden = !!picture;

    const features = Number(media?.attributes.supported_features || 0);
    // Playlist selection remains available while the awake canvas is showing a photo.
    // Next photo additionally requires the media player to support next-track.
    const showingPhoto = available && !asleep && !this.advance;
    const canNext = !!(features & NEXT_TRACK);
    const showNext = showingPhoto && canNext;
    n.card.classList.toggle('has-controls', showingPhoto);
    n.card.classList.toggle('has-next-now', showNext);
    (n.next as HTMLButtonElement).hidden = !showNext;
    (n.next as HTMLButtonElement).disabled = this.busy || this.fetching;
    if (n.random) {
      (n.random as HTMLButtonElement).disabled = this.busy || this.fetching;
      n.random.classList.toggle('loading', this.fetching);
      n.random.parentElement!.hidden = !showingPhoto;
    }
    n.card.classList.toggle('has-random', !!n.random && showingPhoto);
    (n.playlist as HTMLButtonElement).disabled = !showingPhoto || this.busy;
    (n.image as HTMLButtonElement).disabled = !showingPhoto || this.busy;

    // The battery shows only when it is low (below 20%). Otherwise the card gives the space to the photo.
    const battery = numberOf(this.e('sensor', 'battery')?.state);
    const low = Number.isFinite(battery) && battery < 20;
    n.battery.hidden = !low;
    n.card.classList.toggle('has-battery', low);
    n.dot.dataset.level = batteryLevel(battery);
    n.batteryLabel.title = Number.isFinite(battery) ? `Battery ${Math.round(battery)}%` : '';

    for (const { suffix, select } of this.selects) {
      const entity = this.e('select', suffix);
      const options = (entity?.attributes.options as string[] | undefined) ?? [];
      const signature = options.join('|');
      if (select.dataset.signature !== signature) {
        select.dataset.signature = signature;
        select.replaceChildren(...options.map((option) => {
          const item = el('option', '', capitalise(option));
          item.value = option;
          return item;
        }));
      }
      select.value = entity?.state ?? '';
      select.disabled = !live || this.busy || !entity || !options.length;
    }

    // A new ha-icon has to resolve its icon again, so the two buttons are only rebuilt when they change.
    const clearing = this.armed === 'clear';
    if (n.clear.dataset.armed !== String(clearing)) {
      n.clear.dataset.armed = String(clearing);
      n.clear.replaceChildren(icon(clearing ? 'mdi:check' : 'mdi:broom'), el('span', '', clearing ? 'Tap again to clear' : 'Clear screen'));
    }
    n.clear.classList.toggle('confirm', clearing);
    (n.clear as HTMLButtonElement).disabled = !available || this.busy;

    const restarting = this.armed === 'restart';
    if (n.restart.dataset.armed !== String(restarting)) {
      n.restart.dataset.armed = String(restarting);
      n.restart.replaceChildren(icon(restarting ? 'mdi:check' : 'mdi:restart'), el('span', '', restarting ? 'Tap again to restart' : 'Restart canvas'));
    }
    n.restart.classList.toggle('confirm', restarting);
    (n.restart as HTMLButtonElement).disabled = !live || this.busy;
  }
}
