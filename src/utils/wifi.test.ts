import qrcode from 'qrcode-generator';
import { describe, expect, it } from 'vitest';
import { wifiQrDataUrl, wifiQrPayload } from './wifi';

describe('wifiQrPayload', () => {
  it('names the network and its password', () => {
    expect(wifiQrPayload('Standard-WiFi_5G', 'HomeNetwork123')).toBe('WIFI:S:Standard-WiFi_5G;T:WPA;P:HomeNetwork123;;');
  });

  it('escapes the characters that would end a field early', () => {
    expect(wifiQrPayload('My;Net\\1', 'pa:ss,"1"')).toBe('WIFI:S:My\\;Net\\\\1;T:WPA;P:pa\\:ss\\,\\"1\\";;');
  });

  it('says that an open network has no password', () => {
    expect(wifiQrPayload('Open')).toBe('WIFI:S:Open;T:nopass;;');
  });
});

describe('wifiQrDataUrl', () => {
  it('draws a different picture for a different password', () => {
    const picture = wifiQrDataUrl('Home', 'password1');
    expect(picture).toMatch(/^data:image\/gif;base64,/);
    expect(wifiQrDataUrl('Home', 'password2')).not.toBe(picture);
  });

  it('encodes accented letters the way phones read them', () => {
    expect(qrcode.stringToBytes('Kö€')).toEqual([75, 195, 182, 226, 130, 172]);
  });
});
