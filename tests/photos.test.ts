import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { bindFirstPhoto } from '../src/photos';

// A stand-in Image that "finds" every photo at once, swapped in only for this file (other files run Happy DOM).
const RealImage = (globalThis as any).Image;
beforeAll(() => { (globalThis as any).Image = class { onload?: () => void; onerror?: () => void; naturalWidth = 4; naturalHeight = 3; set src(_: string) { setTimeout(() => this.onload?.()); } }; });
afterAll(() => { (globalThis as any).Image = RealImage; });

const fakeImg = () => {
  const attrs = new Map<string, string>();
  return {
    dataset: {} as Record<string, string>, hidden: false,
    style: { removeProperty() {}, setProperty() {}, aspectRatio: '' },
    addEventListener() {}, removeEventListener() {},
    removeAttribute: (n: string) => attrs.delete(n), getAttribute: (n: string) => attrs.get(n) ?? null,
    set src(v: string) { attrs.set('src', v); }, get src() { return attrs.get('src') ?? ''; },
  } as unknown as HTMLImageElement;
};

describe('bindFirstPhoto', () => {
  test('the same list again leaves a shown photo alone (it used to blank it on every update)', async () => {
    const img = fakeImg();
    const urls = ['/local/a.webp', '/local/b.webp'];
    bindFirstPhoto(img, urls);
    await new Promise((r) => setTimeout(r, 20));
    // The photo it settled on is kept in data-photo; the list must not be compared with that.
    expect(img.dataset.photo).toBe('/local/a.webp');
    img.hidden = false;
    bindFirstPhoto(img, [...urls]);
    expect(img.hidden).toBe(false);
    expect(img.dataset.photo).toBe('/local/a.webp');
  });

  test('a different list starts over', async () => {
    const img = fakeImg();
    bindFirstPhoto(img, ['/local/a.webp']);
    img.hidden = false;
    bindFirstPhoto(img, ['/local/c.webp']);
    expect(img.hidden).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
  });
});
