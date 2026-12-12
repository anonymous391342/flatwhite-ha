import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => { document.body.replaceChildren(); localStorage.clear(); });

const { FlatwhitePetCard } = await import('../src/pet');
if (!customElements.get('flatwhite-pet-card')) customElements.define('flatwhite-pet-card', FlatwhitePetCard);

function setup() {
  // Joey's photo framed off-centre and zoomed in, as saved by the framing tools.
  localStorage.setItem('flatwhite-pet:living_room_joey', JSON.stringify({ fx: '0.3', fy: '0.7', zoom: '160' }));
  const card = document.createElement('flatwhite-pet-card') as any;
  card.setConfig({ prefix: 'living_room_joey', name: 'Joey' });
  document.body.append(card);
  card.hass = {
    states: {
      'device_tracker.living_room_joey': { entity_id: 'device_tracker.living_room_joey', state: 'home', attributes: { friendly_name: 'Joey', latitude: 53.16, longitude: 8.24 } },
      'sensor.living_room_joey_battery_level': { entity_id: 'sensor.living_room_joey_battery_level', state: '80', attributes: {} },
    },
    entities: {}, devices: {}, areas: {}, themes: { darkMode: false }, connection: { connected: true }, callService: async () => {},
  };
  const root = card.shadowRoot as ShadowRoot;
  return { photo: root.querySelector<HTMLImageElement>('.photo')!, avatar: root.querySelector<HTMLImageElement>('.map-avatar-photo')! };
}

describe('Pet map: the cat\'s photo in the corner', () => {
  test('shows the same picture as the photo view', () => {
    const { photo, avatar } = setup();
    expect(avatar).not.toBeNull();
    expect(avatar.dataset.photo).toBeTruthy();
    expect(avatar.dataset.photo).toBe(photo.dataset.photo);
  });

  test('cut out with the same framing, so both show the same crop', () => {
    const { photo, avatar } = setup();
    for (const prop of ['width', 'height', 'left', 'top']) {
      expect(avatar.style.getPropertyValue(prop)).toBe(photo.style.getPropertyValue(prop));
    }
    // 160 % zoom, the chosen point at 30 % across and 70 % down.
    expect(avatar.style.getPropertyValue('width')).toBe('160%');
    expect(avatar.style.getPropertyValue('left')).toBe('-18%');
    expect(avatar.style.getPropertyValue('top')).toBe('-42%');
  });

  test('is decoration only: hidden from screen readers and not draggable', () => {
    const { avatar } = setup();
    expect(avatar.closest('.map-avatar')?.getAttribute('aria-hidden')).toBe('true');
    expect(avatar.alt).toBe('');
    expect(avatar.draggable).toBe(false);
  });
});
