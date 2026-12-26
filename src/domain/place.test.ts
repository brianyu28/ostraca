import { describe, expect, it } from 'vitest';
import { placeFromLink } from './place';

const read = (place: string, rest: Record<string, string> = {}) =>
  placeFromLink(new URLSearchParams({ place, ...rest }).toString());

describe('placeFromLink', () => {
  it('splits a name from its address, with the city the link gives', () => {
    expect(
      read('Casa Viva, Carrer de la Unió, 34, 43001 Tarragona', {
        city: 'Tarragona',
        country: 'ES',
      }),
    ).toEqual({
      name: 'Casa Viva',
      address: 'Carrer de la Unió, 34',
      city: 'Tarragona',
      country: 'Spain',
    });
  });

  it('reads the city from US and Canadian addresses when the link has none', () => {
    expect(placeFromLink('place=Lady+Jaye,+4523+California+Ave+SW,+Seattle,+WA+98116')).toEqual({
      name: 'Lady Jaye',
      address: '4523 California Ave SW',
      city: 'Seattle',
      region: 'WA',
      country: 'United States',
    });
    expect(read('Corner Beach, Panorama Dr, North Vancouver, BC V7G 1L2')).toMatchObject({
      city: 'North Vancouver',
      country: 'Canada',
    });
  });

  it('reads a full Google Maps link', () => {
    const url =
      'https://maps.google.com?q=Lady+Jaye,+4523+California+Ave+SW,+Seattle,+WA+98116&ftid=0x1:0x2';
    const expected = { name: 'Lady Jaye', address: '4523 California Ave SW', city: 'Seattle' };
    expect(placeFromLink(`url=${encodeURIComponent(url)}&city=`)).toMatchObject(expected);
    // Not every app escapes a link inside a link.
    expect(placeFromLink(`url=${url}`)).toMatchObject(expected);
    expect(
      placeFromLink(
        `url=${encodeURIComponent('https://www.google.com/maps/place/Caf%C3%A9+Luna/@1.5,2.5,17z')}`,
      ),
    ).toEqual({ name: 'Café Luna' });
    expect(placeFromLink('url=nonsense')).toEqual({});
  });

  it('finds names that come after the address', () => {
    expect(read('〒602-0877 京都府京都市上京区桝屋町３５９ 台湾食堂 微風台南').name).toBe(
      '台湾食堂 微風台南',
    );
    expect(read('〒810-0022 Fukuoka, Chuo Ward, Yakuin, 2 Chome−13−30 ラーメン仮面55').name).toBe(
      'ラーメン仮面55',
    );
    expect(read('952台東縣蘭嶼鄉朗島69-1號角落Bais咖啡館').name).toBe('角落Bais咖啡館');
  });

  it('keeps the coordinates of a dropped pin, and copes with nothing at all', () => {
    expect(read('19.2652312,-98.9028921')).toEqual({ lat: 19.2652312, lng: -98.9028921 });
    expect(placeFromLink('')).toEqual({});
  });
});
